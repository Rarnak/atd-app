using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using ZKAttd.Models;
using ZKAttd.Services;

class Program
{
    // ---- Device settings ----
    const string DeviceIp = "192.168.1.201";
    const int DevicePort = 4370;
    const string CommKey = "123456";                       // empty unless a Comm Key is set on the device
    const string OutputFolder = @"C:\attendance_logs";

    // ---- Upload settings ----
    const string ApiUrl = "http://194.195.119.161:8005/api/v1/";
    static readonly string ApiKey =
        Environment.GetEnvironmentVariable("ZKATTD_API_KEY") ?? "TimAtt2026";   // env var overrides the default

    static readonly string FailedDir = Path.Combine(OutputFolder, "failed_uploads");

    static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };
    static readonly object FileLock = new();
    static readonly SemaphoreSlim UploadGate = new(1, 1);   // one upload at a time
    static readonly HttpClient Http = new() { Timeout = TimeSpan.FromSeconds(30) };

    [STAThread]
    static void Main()
    {
        Directory.CreateDirectory(OutputFolder);
        Directory.CreateDirectory(FailedDir);
        Console.WriteLine($"[Storage] Saving JSON files to {OutputFolder}");

        using var device = new ZkDeviceClient();

        Console.WriteLine($"Connecting to {DeviceIp}:{DevicePort} ...");
        if (!device.Connect(DeviceIp, DevicePort, CommKey))
        {
            Console.WriteLine("Connect failed. Error code: " + device.GetLastError());
            Console.WriteLine("Press Enter to exit.");
            Console.ReadLine();
            return;
        }
        Console.WriteLine("Connected successfully.\n");

        device.PrintDeviceInfo();

        // ---- Users ----
        var users = device.PullAllUsers();
        var nameLookup = users
            .GroupBy(u => u.EnrollNumber)
            .ToDictionary(g => g.Key, g => g.First().Username);

        Console.WriteLine($"\nPulled {users.Count} users:");
        foreach (var u in users)
            Console.WriteLine($"  {u.EnrollNumber} - {u.Username}");

        // ---- Attendance logs ----
        var logs = device.PullNewAttendanceLogs();
        Console.WriteLine($"\nPulled {logs.Count} attendance logs:");
        foreach (var log in logs)
            Console.WriteLine($"  {log.Timestamp:yyyy-MM-dd HH:mm:ss}  {log.EnrollNumber} ({log.Username})  " +
                              $"VerifyMode:{log.VerifyMode}  Status:{log.Status}");

        SaveLogsByDate(logs);

        // ---- Upload today's file, then retry anything queued from earlier failures ----
        string todayFile = FileForDate(DateTime.Today);
        if (File.Exists(todayFile))
            Task.Run(() => UploadSerializedAsync(todayFile)).GetAwaiter().GetResult();
        else
            Console.WriteLine("[Send] No attendance records for today - nothing to send.");

        Task.Run(ProcessPendingUploadsAsync).GetAwaiter().GetResult();

        // ---- Live scans: print + append to that day's JSON file + upload ----
        device.OnLiveAttendance += r =>
        {
            Console.WriteLine($"[LIVE] {r.EnrollNumber} scanned at {r.Timestamp}");
            r.Username = nameLookup.TryGetValue(r.EnrollNumber, out var name) ? name : "(Unknown)";
            AppendLiveRecord(r);

            // Upload in the background so we never block the COM event loop
            string path = FileForDate(r.Timestamp.Date);
            _ = Task.Run(() => UploadSerializedAsync(path));
        };

        Console.CancelKeyPress += (s, e) =>
        {
            e.Cancel = true;
            Application.Exit();
        };

        Console.WriteLine("\nListening for live scans... press Ctrl+C to stop.");
        Application.Run();

        device.Disconnect();
        Console.WriteLine("Stopped.");
    }

    // ---------- Upload ----------

    /// <summary>Runs one upload at a time (serialized), then clears any queued copy on success.</summary>
    static async Task UploadSerializedAsync(string filePath)
    {
        await UploadGate.WaitAsync();
        try
        {
            bool ok = await UploadFileAsync(filePath);
            if (ok)
            {
                // A successful upload supersedes any queued copy of the same day
                string queued = Path.Combine(FailedDir, Path.GetFileName(filePath));
                if (File.Exists(queued)) File.Delete(queued);
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Send] Unexpected error: {ex.Message}");
        }
        finally
        {
            UploadGate.Release();
        }
    }

    /// <summary>
    /// POSTs a JSON file to the API with retries. On total failure the file is
    /// copied into failed_uploads so it can be retried on the next run.
    /// </summary>
    static async Task<bool> UploadFileAsync(string filePath, int maxRetries = 3,
                                            int retryDelayMs = 2000, bool queueOnFail = true)
    {
        if (!File.Exists(filePath))
        {
            Console.WriteLine($"[Send] File not found: {filePath}");
            return false;
        }

        // Read under the same lock the writers use, so we never send a half-written file
        string json;
        lock (FileLock) { json = File.ReadAllText(filePath); }

        for (int attempt = 1; attempt <= maxRetries; attempt++)
        {
            Console.WriteLine($"[Send] Attempt {attempt}/{maxRetries}: {Path.GetFileName(filePath)} -> {ApiUrl}");
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, ApiUrl);
                request.Headers.Add("X-API-Key", ApiKey);
                request.Content = new StringContent(json, Encoding.UTF8, "application/json");

                using var response = await Http.SendAsync(request);
                string body = await response.Content.ReadAsStringAsync();

                Console.WriteLine($"[Send] HTTP {(int)response.StatusCode} {response.StatusCode}");
                if (!string.IsNullOrWhiteSpace(body))
                    Console.WriteLine($"[Send] Response: {body}");

                if (response.IsSuccessStatusCode)
                {
                    Console.WriteLine("[Send] Upload succeeded.");
                    return true;
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[Send] Attempt {attempt} failed: {ex.Message}");
            }

            if (attempt < maxRetries)
                await Task.Delay(retryDelayMs);
        }

        Console.WriteLine("[Send] Upload failed after all retries.");
        if (queueOnFail) SaveToFailedUploads(filePath);
        return false;
    }

    static void SaveToFailedUploads(string filePath)
    {
        try
        {
            Directory.CreateDirectory(FailedDir);
            string dest = Path.Combine(FailedDir, Path.GetFileName(filePath));
            lock (FileLock) { File.Copy(filePath, dest, overwrite: true); }
            Console.WriteLine($"[Queue] Saved to offline queue: {dest}");
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[Queue] Could not queue file: {ex.Message}");
        }
    }

    /// <summary>Retries every file waiting in failed_uploads.</summary>
    static async Task ProcessPendingUploadsAsync()
    {
        if (!Directory.Exists(FailedDir)) return;

        var files = Directory.GetFiles(FailedDir, "*.json");
        if (files.Length == 0) return;

        Console.WriteLine($"[Queue] {files.Length} pending upload(s). Retrying...");

        foreach (var file in files)
        {
            await UploadGate.WaitAsync();
            try
            {
                bool ok = await UploadFileAsync(file, maxRetries: 2, retryDelayMs: 1000, queueOnFail: false);
                if (ok)
                {
                    File.Delete(file);
                    Console.WriteLine($"[Queue] Uploaded and cleared: {Path.GetFileName(file)}");
                }
                else
                {
                    Console.WriteLine($"[Queue] Still failing: {Path.GetFileName(file)} (will retry next run)");
                }
            }
            finally
            {
                UploadGate.Release();
            }
        }
    }

    // ---------- JSON helpers ----------

    class JsonRow
    {
        [JsonPropertyName("id")] public string Id { get; set; } = "";
        [JsonPropertyName("email")] public string Email { get; set; } = "";
        [JsonPropertyName("verifyMode")] public int VerifyMode { get; set; }
        [JsonPropertyName("status")] public string Status { get; set; } = "";
        [JsonPropertyName("time")] public DateTime Time { get; set; }
    }

    static string FileForDate(DateTime date) =>
        Path.Combine(OutputFolder, $"attendance_{date:yyyy-MM-dd}.json");

    // Writes one file per calendar date (overwrites, since the pull contains full history)
    static void SaveLogsByDate(List<AttendanceRecord> logs)
    {
        lock (FileLock)
        {
            foreach (var group in logs.GroupBy(l => l.Timestamp.Date))
            {
                var rows = group.Select(l => new JsonRow
                {
                    Id = l.EnrollNumber,
                    Email = l.Username,
                    VerifyMode = l.VerifyMode,
                    Status = l.Status,
                    Time = l.Timestamp
                }).ToList();

                string path = FileForDate(group.Key);
                File.WriteAllText(path, JsonSerializer.Serialize(rows, JsonOpts));
                Console.WriteLine($"[Saved] {rows.Count} records -> {path}");
            }
        }
    }

    // Adds a single live scan to its day's file, skipping duplicates and recomputing In/Out
    static void AppendLiveRecord(AttendanceRecord r)
    {
        lock (FileLock)
        {
            string path = FileForDate(r.Timestamp.Date);
            var rows = new List<JsonRow>();

            if (File.Exists(path))
            {
                try { rows = JsonSerializer.Deserialize<List<JsonRow>>(File.ReadAllText(path)) ?? new(); }
                catch (Exception ex) { Console.WriteLine($"[Warn] Could not read {path}: {ex.Message}"); }
            }

            if (rows.Any(x => x.Id == r.EnrollNumber && x.Time == r.Timestamp))
                return; // already saved

            rows.Add(new JsonRow
            {
                Id = r.EnrollNumber,
                Email = r.Username,
                VerifyMode = r.VerifyMode,
                Time = r.Timestamp
            });

            // 1st scan of the day = In, 2nd = Out, alternating (per user)
            foreach (var g in rows.GroupBy(x => x.Id))
            {
                int i = 0;
                foreach (var row in g.OrderBy(x => x.Time))
                    row.Status = (i++ % 2 == 0) ? "In" : "Out";
            }

            rows = rows.OrderBy(x => x.Time).ToList();
            File.WriteAllText(path, JsonSerializer.Serialize(rows, JsonOpts));
            Console.WriteLine($"[Saved] Live record added -> {path}");
        }
    }
}
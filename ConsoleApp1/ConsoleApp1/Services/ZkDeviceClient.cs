using Microsoft.VisualBasic.Logging;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using ZKAttd.Models;
using zkemkeeper;

namespace ZKAttd.Services
{
    public class ZkDeviceClient : IDisposable
    {
        private readonly CZKEM _sdk = new CZKEMClass();
        private readonly int _machineNumber = 1;
        private bool _isConnected = false;

        public bool IsConnected => _isConnected;

        public event Action<AttendanceRecord>? OnLiveAttendance;

        public bool Connect(string ip, int port, string commKey = "")
        {
            if (!string.IsNullOrEmpty(commKey))
                _sdk.SetCommPasswordEx(commKey);

            _isConnected = _sdk.Connect_Net(ip, port);

            if (_isConnected)
            {
                _sdk.RegEvent(_machineNumber, 65535);

                _sdk.OnFinger += Sdk_OnFinger;
                _sdk.OnAttTransactionEx += Sdk_OnAttTransactionEx;
            }
                



            return _isConnected;
        }

        public void Disconnect()
        {
            if (_isConnected)
            {
                _sdk.OnFinger -= Sdk_OnFinger;
                _sdk.OnAttTransactionEx -= Sdk_OnAttTransactionEx;

                _sdk.Disconnect();
                _isConnected = false;
            }
        }

        private void Sdk_OnFinger()
        {
            LogEvent("OnFinger - finger placed on sensor");
        }

        private void Sdk_OnAttTransactionEx(string sEnrollNumber, int iIsInValid, int iAttState,
    int iVerifyMethod, int iYear, int iMonth, int iDay, int iHour, int iMinute, int iSecond, int iWorkCode)
        {
            var record = new AttendanceRecord
            {
                EnrollNumber = sEnrollNumber,
                Username = "(live)",
                VerifyMode = iVerifyMethod,
                InOutMode = iAttState,
                Status = "Live",
                Timestamp = new DateTime(iYear, iMonth, iDay, iHour, iMinute, iSecond)
            };

            LogEvent($"OnAttTransactionEx - UserID:{sEnrollNumber} IsInvalid:{iIsInValid} " +
                $"VerifyMethod:{iVerifyMethod} Time:{record.Timestamp}");

            // Do NOT call back into _sdk here (e.g. PullNewAttendanceLogs) - this
            // handler is invoked BY the COM object as part of dispatching this
            // event, and re-entering it can hang/break event delivery for the
            // rest of the session. Just hand the record off; let the caller
            // (Program.cs) decide what to do with it.
            OnLiveAttendance?.Invoke(record);
        }
        public void PrintDeviceInfo()
        {
            RequireConnected();

            string serial = "", firmware = "";
            int y = 0, mo = 0, d = 0, h = 0, mi = 0, s = 0;
            int userCount = 0, logCount = 0;

            _sdk.GetSerialNumber(_machineNumber, out serial);
            _sdk.GetFirmwareVersion(_machineNumber, ref firmware);
            _sdk.GetDeviceTime(_machineNumber, ref y, ref mo, ref d, ref h, ref mi, ref s);
            _sdk.GetDeviceStatus(_machineNumber, 2, ref userCount);  // 2 = user count
            _sdk.GetDeviceStatus(_machineNumber, 6, ref logCount);   // 6 = attendance record count

            Console.WriteLine("---- Device Info ----");
            Console.WriteLine($"Serial:      {serial}");
            Console.WriteLine($"Firmware:    {firmware}");
            Console.WriteLine($"Device time: {y:D4}-{mo:D2}-{d:D2} {h:D2}:{mi:D2}:{s:D2}");
            Console.WriteLine($"Users:       {userCount}");
            Console.WriteLine($"Log records: {logCount}");
            Console.WriteLine("---------------------");
        }

        public int GetLastError()
        {
            int errorCode = 0;
            _sdk.GetLastError(ref errorCode);
            return errorCode;
        }

        /// <summary>
        /// Pulls attendance logs from the device and computes In/Out status
        /// per user, per calendar day (1st scan of the day = In, 2nd = Out,
        /// alternating), since this device does not report in/out state itself.
        /// </summary>
        public List<AttendanceRecord> PullNewAttendanceLogs()
        {
            RequireConnected();

            var results = new List<AttendanceRecord>();
            var userNames = BuildUserNameLookup();

            _sdk.EnableDevice(_machineNumber, false);
            try
            {
                if (_sdk.ReadGeneralLogData(_machineNumber))
                {
                    string sdwEnrollNumber = "";
                    int idwVerifyMode = 0, idwInOutMode = 0;
                    int idwYear = 0, idwMonth = 0, idwDay = 0;
                    int idwHour = 0, idwMinute = 0, idwSecond = 0;
                    int idwWorkCode = 0;

                    while (_sdk.SSR_GetGeneralLogData(_machineNumber,
                        out sdwEnrollNumber, out idwVerifyMode, out idwInOutMode,
                        out idwYear, out idwMonth, out idwDay,
                        out idwHour, out idwMinute, out idwSecond, ref idwWorkCode))
                    {
                        results.Add(new AttendanceRecord
                        {
                            EnrollNumber = sdwEnrollNumber,
                            Username = userNames.ContainsKey(sdwEnrollNumber)
                                ? userNames[sdwEnrollNumber] : "(Unknown)",
                            VerifyMode = idwVerifyMode,
                            InOutMode = idwInOutMode,
                            Status = "Computed", // real value calculated below, after grouping
                            Timestamp = new DateTime(idwYear, idwMonth, idwDay,
                                                      idwHour, idwMinute, idwSecond)
                        });
                    }
                }
                // A false return here usually just means "nothing new since last read" -
                // it isn't necessarily an error, unlike a genuine connection failure.
            }
            finally
            {
                _sdk.EnableDevice(_machineNumber, true);
            }

            var withComputedStatus = results
                .GroupBy(r => new { r.EnrollNumber, Date = r.Timestamp.Date })
                .SelectMany(g => g
                    .OrderBy(r => r.Timestamp)
                    .Select((r, index) =>
                    {
                        r.Status = (index % 2 == 0) ? "In" : "Out";
                        return r;
                    }))
                .OrderBy(r => r.Timestamp)
                .ToList();
            this.createJson(withComputedStatus);
            return withComputedStatus;
        }

        public void createJson(List<AttendanceRecord> logs)
        {

            var attendanceData = logs.Select(log => new
            {
                id = log.EnrollNumber,
                email = log.Username,
                verifyMode = log.VerifyMode,
                status = log.Status,
                time = log.Timestamp
            }).ToList();
            Console.WriteLine("update attendance json file");
            string json = JsonSerializer.Serialize(
                attendanceData,
                new JsonSerializerOptions
                {
                    WriteIndented = true
                }
            );

            var folderPath = @"C:\attendance_logs";
            Directory.CreateDirectory(folderPath);

            var filePath2 = Path.Combine(folderPath, "attendance1.json");

            File.WriteAllText(filePath2, json);
        }

        /// <summary>
        /// Pulls every user currently enrolled on the device.
        /// </summary>
        public List<UserRecord> PullAllUsers()
        {
            RequireConnected();

            var results = new List<UserRecord>();

            _sdk.EnableDevice(_machineNumber, false);
            try
            {
                _sdk.ReadAllUserID(_machineNumber);

                string sEnrollNumber = "", sName = "", sPassword = "";
                int iPrivilege = 0;
                bool bEnabled = false;

                while (_sdk.SSR_GetAllUserInfo(_machineNumber, out sEnrollNumber,
                    out sName, out sPassword, out iPrivilege, out bEnabled))
                {
                    results.Add(new UserRecord
                    {
                        EnrollNumber = sEnrollNumber,
                        Username = sName
                    });
                }
            }
            finally
            {
                _sdk.EnableDevice(_machineNumber, true);
            }

            return results;
        }

        /// <summary>
        /// Instead of querying the device directly for enrolled biometrics
        /// (not reliably supported on this device/firmware - see notes),
        /// this infers which verification methods each user has actually
        /// used, based on their attendance history.
        /// VerifyMode: 1 = Fingerprint, 2 = Card, 15 = Face.
        /// </summary>
        public Dictionary<string, HashSet<int>> GetVerifyModesUsedPerUser()
        {
            RequireConnected();

            var result = new Dictionary<string, HashSet<int>>();

            _sdk.EnableDevice(_machineNumber, false);
            try
            {
                if (_sdk.ReadGeneralLogData(_machineNumber))
                {
                    string sdwEnrollNumber = "";
                    int idwVerifyMode = 0, idwInOutMode = 0;
                    int idwYear = 0, idwMonth = 0, idwDay = 0;
                    int idwHour = 0, idwMinute = 0, idwSecond = 0;
                    int idwWorkCode = 0;

                    while (_sdk.SSR_GetGeneralLogData(_machineNumber,
                        out sdwEnrollNumber, out idwVerifyMode, out idwInOutMode,
                        out idwYear, out idwMonth, out idwDay,
                        out idwHour, out idwMinute, out idwSecond, ref idwWorkCode))
                    {
                        if (!result.ContainsKey(sdwEnrollNumber))
                            result[sdwEnrollNumber] = new HashSet<int>();

                        result[sdwEnrollNumber].Add(idwVerifyMode);
                    }
                }
            }
            finally
            {
                _sdk.EnableDevice(_machineNumber, true);
            }

            return result;
        }

        private Dictionary<string, string> BuildUserNameLookup()
        {
            var userNames = new Dictionary<string, string>();

            _sdk.ReadAllUserID(_machineNumber);

            string sEnrollNumber = "", sName = "", sPassword = "";
            int iPrivilege = 0;
            bool bEnabled = false;

            while (_sdk.SSR_GetAllUserInfo(_machineNumber, out sEnrollNumber,
                out sName, out sPassword, out iPrivilege, out bEnabled))
            {
                if (!userNames.ContainsKey(sEnrollNumber))
                    userNames.Add(sEnrollNumber, sName);
            }

            return userNames;
        }

        private static readonly object _logLock = new object();
        private const string LogFilePath = "device_events.log";

        private void LogEvent(string message)
        {
            string line = $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} - {message}";

            lock (_logLock)
            {
                System.IO.File.AppendAllText(LogFilePath, line + Environment.NewLine);
            }

            Console.WriteLine(line);
        }

        private void RequireConnected()
        {
            if (!_isConnected)
                throw new InvalidOperationException("Device is not connected. Call Connect() first.");
        }

        public void Dispose()
        {
            Disconnect();
        }
    }
}
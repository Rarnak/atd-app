import { app, BrowserWindow, ipcMain } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as http from 'http';
import { fileURLToPath } from 'url';
import { spawn, ChildProcess } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const API_BASE = 'http://localhost:5050';
const isDev = !app.isPackaged;

let backendProcess: ChildProcess | null = null;

function startBackend(): void {
  const exePath = app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'ZKAttd.exe')
    : path.join(__dirname, '../backend/ZKAttd.exe');

  if (!fs.existsSync(exePath)) {
    console.error(`[Backend] Executable not found at: ${exePath}`);
    return;
  }

  backendProcess = spawn(exePath);

  backendProcess.stdout?.on('data', (data: Buffer) => {
    console.log(`[Backend] ${data.toString().trim()}`);
  });

  backendProcess.stderr?.on('data', (data: Buffer) => {
    console.error(`[Backend Error] ${data.toString().trim()}`);
  });

  backendProcess.on('exit', (code) => {
    console.log(`[Backend] Process exited with code ${code}`);
    backendProcess = null;
  });
}

function stopBackend(): void {
  if (backendProcess) {
    backendProcess.kill();
    backendProcess = null;
  }
}

interface AttendanceResult {
  error: string | null;
  data: unknown[];
}

function httpGetJson<T = unknown>(url: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: 5000 }, (res) => {
      const statusCode = res.statusCode ?? 0;

      if (statusCode < 200 || statusCode >= 300) {
        res.resume()
        reject(new Error(`HTTP error: ${statusCode}`))
        return
      }

      let body = '';
      res.on('data', (chunk: Buffer) => (body += chunk));
      res.on('end', () => {
        try {
          resolve(JSON.parse(body) as T);
        } catch (err) {
          reject(err);
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
  });
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1000,
    height: 700,
    webPreferences: {
      preload: path.join(__dirname, 'preload.mjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  if (isDev) {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools();
  } else {
    win.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

// ---- Find the same data folder the C# app uses ----
// The C# app resolves its data folder via ZKATTD_DATA_DIR, then a
// remembered choice in location.txt, then a default app-data folder.
// This mirrors that same order so Electron reads from the right place.
function getDataFolder(): string {
  const envPath = process.env.ZKATTD_DATA_DIR;
  if (envPath && fs.existsSync(envPath)) return envPath;

  const appDataRoot = app.getPath('appData');
  const settingsFile = path.join(appDataRoot, 'ZKAttd', 'location.txt');
  try {
    const saved = fs.readFileSync(settingsFile, 'utf8').replace(/^\uFEFF/, '').trim();
    if (saved && fs.existsSync(saved)) return saved;
  } catch {
    // no location.txt yet, fall through to the default
  }

  return path.join(appDataRoot, 'ZKAttd');
}

// ---- File reading (used by the Load button) ----
function getAttendanceFromFile(dateString: string): AttendanceResult {
  const filePath = path.join(getDataFolder(), `attendance_${dateString}.json`);

  if (!fs.existsSync(filePath)) {
    return { error: null, data: [] };
  }

  try {
    const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return { error: null, data: JSON.parse(content) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: message, data: [] };
  }
}

function getAvailableDatesFromFile(): string[] {
  const folder = getDataFolder();
  if (!fs.existsSync(folder)) return [];

  const files = fs.readdirSync(folder);
  return files
    .filter(f => f.startsWith('attendance_') && f.endsWith('.json'))
    .map(f => f.replace('attendance_', '').replace('.json', ''));
}

// ---- API reading (used by the Pull button, and by the dates list) ----
async function getAttendanceFromApi(dateString: string): Promise<AttendanceResult> {
  const data = await httpGetJson<unknown[]>(`${API_BASE}/api/attendance/${dateString}`);
  return { error: null, data };
}

async function getAvailableDatesFromApi(): Promise<string[]> {
  return await httpGetJson<string[]>(`${API_BASE}/api/attendance/dates`);
}

// ---- Load button: JSON files only, no API attempt ----
ipcMain.handle('get-attendance', async (_event, dateString: string): Promise<AttendanceResult> => {
  return getAttendanceFromFile(dateString);
});

// ---- Calendar dates: merged from both sources, so a date shows as
// clickable whether it came from the device's live history (API/db)
// or an older JSON file that hasn't been migrated into the database ----
ipcMain.handle('get-available-dates', async (): Promise<string[]> => {
  const merged = new Set<string>();
  try {
    (await getAvailableDatesFromApi()).forEach((d) => merged.add(d));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[API unavailable for dates] ${message}`);
  }
  try {
    getAvailableDatesFromFile().forEach((d) => merged.add(d));
  } catch { /* ignore */ }
  return [...merged].sort().reverse();
});

// ---- Pull button: API only, no fallback ----
ipcMain.handle('pull-attendance-api', async (_event, dateString: string): Promise<AttendanceResult> => {
  try {
    const result = await getAttendanceFromApi(dateString);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { error: `Cannot reach API: ${message}`, data: [] };
  }
});

app.whenReady().then(() => {
  startBackend();
  setTimeout(createWindow, 2000); // give the backend a couple seconds to start listening
});

app.on('window-all-closed', () => {
  stopBackend();
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  stopBackend();
});
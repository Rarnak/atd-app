import { BrowserWindow, app, ipcMain } from "electron";
import * as fs from "fs";
import * as path from "path";
import * as http from "http";
import { fileURLToPath } from "url";
import { spawn } from "child_process";
//#region electron/main.ts
var __filename = fileURLToPath(import.meta.url);
var __dirname = path.dirname(__filename);
var API_BASE = "http://localhost:5050";
var isDev = !app.isPackaged;
var backendProcess = null;
function startBackend() {
	const exePath = app.isPackaged ? path.join(process.resourcesPath, "backend", "ZKAttd.exe") : path.join(__dirname, "../backend/ZKAttd.exe");
	if (!fs.existsSync(exePath)) {
		console.error(`[Backend] Executable not found at: ${exePath}`);
		return;
	}
	backendProcess = spawn(exePath);
	backendProcess.stdout?.on("data", (data) => {
		console.log(`[Backend] ${data.toString().trim()}`);
	});
	backendProcess.stderr?.on("data", (data) => {
		console.error(`[Backend Error] ${data.toString().trim()}`);
	});
	backendProcess.on("exit", (code) => {
		console.log(`[Backend] Process exited with code ${code}`);
		backendProcess = null;
	});
}
function stopBackend() {
	if (backendProcess) {
		backendProcess.kill();
		backendProcess = null;
	}
}
function httpGetJson(url) {
	return new Promise((resolve, reject) => {
		const req = http.get(url, { timeout: 5e3 }, (res) => {
			let body = "";
			res.on("data", (chunk) => body += chunk);
			res.on("end", () => {
				try {
					resolve(JSON.parse(body));
				} catch (err) {
					reject(err);
				}
			});
		});
		req.on("error", reject);
		req.on("timeout", () => {
			req.destroy();
			reject(/* @__PURE__ */ new Error("Request timed out"));
		});
	});
}
function createWindow() {
	const win = new BrowserWindow({
		width: 1e3,
		height: 700,
		webPreferences: {
			preload: path.join(__dirname, "preload.mjs"),
			contextIsolation: true,
			nodeIntegration: false
		}
	});
	if (isDev) {
		win.loadURL("http://localhost:5173");
		win.webContents.openDevTools();
	} else win.loadFile(path.join(__dirname, "../dist/index.html"));
}
function getDataFolder() {
	const envPath = process.env.ZKATTD_DATA_DIR;
	if (envPath && fs.existsSync(envPath)) return envPath;
	const appDataRoot = app.getPath("appData");
	const settingsFile = path.join(appDataRoot, "ZKAttd", "location.txt");
	try {
		const saved = fs.readFileSync(settingsFile, "utf8").replace(/^\uFEFF/, "").trim();
		if (saved && fs.existsSync(saved)) return saved;
	} catch {}
	return path.join(appDataRoot, "ZKAttd");
}
function getAttendanceFromFile(dateString) {
	const filePath = path.join(getDataFolder(), `attendance_${dateString}.json`);
	if (!fs.existsSync(filePath)) return {
		error: `No file found for ${dateString}`,
		data: []
	};
	try {
		const content = fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
		return {
			error: null,
			data: JSON.parse(content)
		};
	} catch (err) {
		return {
			error: err instanceof Error ? err.message : String(err),
			data: []
		};
	}
}
function getAvailableDatesFromFile() {
	const folder = getDataFolder();
	if (!fs.existsSync(folder)) return [];
	return fs.readdirSync(folder).filter((f) => f.startsWith("attendance_") && f.endsWith(".json")).map((f) => f.replace("attendance_", "").replace(".json", ""));
}
async function getAttendanceFromApi(dateString) {
	return {
		error: null,
		data: await httpGetJson(`${API_BASE}/api/attendance/${dateString}`)
	};
}
async function getAvailableDatesFromApi() {
	return await httpGetJson(`${API_BASE}/api/attendance/dates`);
}
ipcMain.handle("get-attendance", async (_event, dateString) => {
	return getAttendanceFromFile(dateString);
});
ipcMain.handle("get-available-dates", async () => {
	const merged = /* @__PURE__ */ new Set();
	try {
		(await getAvailableDatesFromApi()).forEach((d) => merged.add(d));
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.warn(`[API unavailable for dates] ${message}`);
	}
	try {
		getAvailableDatesFromFile().forEach((d) => merged.add(d));
	} catch {}
	return [...merged].sort().reverse();
});
ipcMain.handle("pull-attendance-api", async (_event, dateString) => {
	try {
		return await getAttendanceFromApi(dateString);
	} catch (err) {
		return {
			error: `Cannot reach API: ${err instanceof Error ? err.message : String(err)}`,
			data: []
		};
	}
});
app.whenReady().then(() => {
	startBackend();
	setTimeout(createWindow, 2e3);
});
app.on("window-all-closed", () => {
	stopBackend();
	if (process.platform !== "darwin") app.quit();
});
app.on("before-quit", () => {
	stopBackend();
});
//#endregion
export {};

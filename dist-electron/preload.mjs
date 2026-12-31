//#region electron/preload.ts
var { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("electronAPI", {
	getAttendance: (dateString) => ipcRenderer.invoke("get-attendance", dateString),
	getAvailableDates: () => ipcRenderer.invoke("get-available-dates"),
	pullAttendanceApi: (dateString) => ipcRenderer.invoke("pull-attendance-api", dateString)
});
//#endregion

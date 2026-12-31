import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld('electronAPI', {
    getAttendance: (dateString: string) => ipcRenderer.invoke('get-attendance', dateString),
    getAvailableDates: () => ipcRenderer.invoke('get-available-dates'),
    pullAttendanceApi: (dateString: string) => ipcRenderer.invoke('pull-attendance-api', dateString),
});

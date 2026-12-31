export interface AttendanceRecord {
    id: string;
    email: string;
    verifyMode: number;
    status: string;
    time: string;
}

export interface AttendanceResult {
    error: string | null;
    data: AttendanceRecord[];
}

declare global {
    interface Window {
        electronAPI: {
            getAttendance: (dateString: string) => Promise<AttendanceResult>;
            getAvailableDates: () => Promise<string[]>;
            pullAttendanceApi: (dateString: string) => Promise<AttendanceResult>;
        };
    }
}

export {};

import { useState, useEffect, useRef } from "react";
import type { AttendanceRecord } from "./electron.d.ts";

type AttendanceSource = "local" | "api";

interface UserDaySummary {
  id: string;
  email: string;
  inTime: string | null;
  outTime: string | null;
}

const toDateStr = (y: number, m: number, d: number): string =>
  `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;

const getTodayStr = (): string => {
  const today = new Date();
  return toDateStr(today.getFullYear(), today.getMonth(), today.getDate());
};

function App() {
  const [date, setDate] = useState<string>(getTodayStr);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [status, setStatus] = useState<string>("");
  const [availableDates, setAvailableDates] = useState<Set<string>>(new Set());
  const [showCalendar, setShowCalendar] = useState<boolean>(false);
  const [viewMonth, setViewMonth] = useState<Date>(new Date());
  const [isLoading, setIsLoading] = useState(false);
  const [pulledDates, setPulledDates] = useState<Set<string>>(new Set()); // remember the dates pulled
  const [showPullConfirm, setShowPullConfirm] = useState(false); // confirmation pop up
  const calendarRef = useRef<HTMLDivElement>(null);
  const todayStr = getTodayStr();

  useEffect(() => {
    if (!showCalendar) return;
    const fetchAvailableDates = async () => {
      try {
        const dates = await window.electronAPI.getAvailableDates();
        setAvailableDates(new Set(dates));
      } catch (error) {
        console.error("Failed to fetch available dates:", error);
      }
    };
    fetchAvailableDates();
  }, [showCalendar]);

  // close the popup if you click outside it
  useEffect(() => {
    const handleClickOutside = (e: PointerEvent) => {
      if (
        calendarRef.current &&
        !calendarRef.current.contains(e.target as Node)
      ) {
        setShowCalendar(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowCalendar(false);
        setShowPullConfirm(false)
      }
    };
    document.addEventListener("pointerdown", handleClickOutside);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("pointerdown", handleClickOutside);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, []);

  const handlePick = (dateStr: string) => {
    if (isLoading || dateStr > todayStr) return;

    if (dateStr !== date) {
      setDate(dateStr);
      setRecords([]);
      setStatus("");
    }
    setShowCalendar(false);
  };

  const changeMonth = (offset: number) => {
    setViewMonth(
      (prev) => new Date(prev.getFullYear(), prev.getMonth() + offset, 1),
    );
  };

  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const startDow = new Date(year, month, 1).getDay();
  const monthLabel = viewMonth.toLocaleString("default", {
    month: "long",
    year: "numeric",
  });

  const cells: (number | null)[] = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  const fetchAttendance = async (source: AttendanceSource) => {
    if (isLoading) return;

    if (!date) {
      setStatus("Please select a date.");
      return;
    }

    setIsLoading(true);
    setShowCalendar(false);
    setRecords([]);

    setStatus(
      source === "local"
        ? "Loading attendance..."
        : "Pulling attendance from API...",
    );
    try {
      const result =
        source === "local"
          ? await window.electronAPI.getAttendance(date)
          : await window.electronAPI.pullAttendanceApi(date);

      if (result.error) {
        console.error(result.error);

        setStatus(
          source === "local"
            ? "Unable to read the attendance file."
            : "Unable to retrieve attendance from the backend.",
        );
        return;
      }

      if (!Array.isArray(result.data)) {
        throw new Error("Invalid attendance data format.");
      }

      if (result.data.length === 0) {
        setStatus(
          source === "local"
            ? `No local attendance records available for ${date}`
            : `No attendance records returned by the API for ${date}`,
        );
        return;
      }

      const filtered = result.data.filter((r) => String(r.id).length === 6);

      if (filtered.length === 0) {
        setStatus(`No matching employee records for ${date}.`);
        return;
      }

      setRecords(filtered);

      if (source === "api") {
        setPulledDates((prev) => new Set(prev).add(date));
      }

      setStatus(
        `${source === "local" ? "Loaded" : "Pulled"} ${filtered.length} records for ${date}`,
      );
    } catch (error) {
      console.error("Attendance request failed:", error);
      setStatus(
        source === "local"
          ? "Unable to load local attendance."
          : "Unable to retrieve attendance from the backend.",
      );
    } finally {
      setIsLoading(false);
    }
  };
  const loadAttendance = () => {
    void fetchAttendance("local");
  };
  const pullFromApi = () => {
    if (pulledDates.has(date)) {
      setShowPullConfirm(true);
      return;
    }
    void fetchAttendance("api");
  };

  const confirmPullAgain = () => {
    setShowPullConfirm(false);
    void fetchAttendance("api");
  };

  // Group raw In/Out scan records into one summary row per user:
  // earliest "In" scan of the day, latest "Out" scan of the day.
  const userSummaries: UserDaySummary[] = Object.values(
    records.reduce((acc: Record<string, UserDaySummary>, r) => {
      if (!acc[r.id]) {
        acc[r.id] = { id: r.id, email: r.email, inTime: null, outTime: null };
      }

      if (r.status === "In") {
        if (
          !acc[r.id].inTime ||
          new Date(r.time) < new Date(acc[r.id].inTime as string)
        ) {
          acc[r.id].inTime = r.time;
        }
      } else if (r.status === "Out") {
        if (
          !acc[r.id].outTime ||
          new Date(r.time) > new Date(acc[r.id].outTime as string)
        ) {
          acc[r.id].outTime = r.time;
        }
      }

      return acc;
    }, {}),
  );

  const formatTime = (time: string | null): string =>
    time
      ? new Date(time).toLocaleTimeString([], {
          hour: "numeric",
          minute: "2-digit",
        })
      : "-";

  return (
    <div className="min-h-screen bg-gray-50 p-8 font-sans">
      <div className="flex flex-col text-center">
        <h1 className="text-2xl font-semibold text-gray-800 mb-6">
          Attendance Viewer
        </h1>

        <div className="flex items-center gap-3 mb-4">
          <div className="relative" ref={calendarRef}>
            <button
              disabled={isLoading}
              onClick={() => setShowCalendar(!showCalendar)}
              className="border border-gray-300 rounded-md px-3 py-2 text-sm bg-white text-left w-40 flex items-center justify-between disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <span>{date || "Select date"}</span>
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="w-4 h-4 text-gray-400"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth={2}
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                />
              </svg>
            </button>

            {showCalendar && (
              <div className="absolute z-10 mt-1 bg-white border border-gray-200 rounded-lg shadow-lg p-3 w-64">
                <div className="flex items-center justify-between mb-2">
                  <button
                    onClick={() => changeMonth(-1)}
                    className="px-2 text-gray-500 hover:text-gray-800"
                  >
                    ‹
                  </button>
                  <span className="text-sm font-medium">{monthLabel}</span>
                  <button
                    onClick={() => changeMonth(1)}
                    className="px-2 text-gray-500 hover:text-gray-800"
                  >
                    ›
                  </button>
                </div>
                <div className="grid grid-cols-7 gap-1 mb-1">
                  {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
                    <span key={d} className="text-xs text-gray-400 text-center">
                      {d}
                    </span>
                  ))}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {cells.map((d, i) => {
                    if (d === null) return <div key={i} />;
                    const dateStr = toDateStr(year, month, d);
                    const hasData = availableDates.has(dateStr);
                    const isSelected = date === dateStr;
                    const isFuture = dateStr > todayStr;

                    return (
                      <button
                        key={i}
                        onClick={() => handlePick(dateStr)}
                        disabled={isFuture || isLoading}
                        className={`aspect-square rounded-md text-xs
                          ${isSelected ? "bg-blue-600 text-white" : ""}
                          ${!isSelected && !isFuture ? "text-gray-800 hover:bg-blue-100 cursor-pointer" : ""}
                          ${hasData && !isSelected && !isFuture ? "ring-1 ring-inset ring-blue-500" : ""}
                          ${isFuture ? "text-gray-300 cursor-not-allowed" : ""}
                        `}
                      >
                        {d}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          <button
            onClick={loadAttendance}
            disabled={isLoading}
            className="bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium px-4 py-2 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Load
          </button>
          <div className="flex-1" />
          <button
            onClick={pullFromApi}
            disabled={isLoading}
            className="bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium px-4 py-2 rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Pull
          </button>
        </div>

        <p className="text-sm text-gray-600 mb-4">{status}</p>
        {showPullConfirm && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="pull-confirm-title"
              className="bg-white rounded-xl shadow-xl p-6 w-full max-w-sm mx-4"
            >
              <h2
                id="pull-confirm-title"
                className="text-lg font-semibold text-gray-800 mb-2"
              >
                Pull attendance again?
              </h2>

              <p className="text-sm text-gray-600 mb-6">
                Attendance records for{" "}
                <span className="font-semibold text-gray-800">
                  {new Date(`${date}T00:00:00`).toLocaleDateString("en-US", {
                    month: "long",
                    day: "numeric",
                    year: "numeric",
                  })}
                </span>{" "}
                have already been pulled. Do you want to pull them again?
              </p>

              <div className="flex justify-end gap-3">
                <button
                  autoFocus
                  onClick={() => setShowPullConfirm(false)}
                  className="px-4 py-2 text-sm font-medium text-gray-700
                     border border-gray-300 rounded-md
                     hover:bg-gray-100 transition-colors"
                >
                  Cancel
                </button>

                <button
                  onClick={confirmPullAgain}
                  className="px-4 py-2 text-sm font-medium text-white
                     bg-emerald-600 hover:bg-emerald-700
                     rounded-md transition-colors"
                >
                  Pull Again
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-gray-200 shadow-sm">
        <table className="min-w-full text-sm text-left">
          <thead className="bg-gray-100 text-gray-700">
            <tr>
              <th className="px-4 py-2 border-b border-gray-500"> PS ID</th>
              <th className="px-4 py-2 border-b border-gray-500">Name</th>
              <th className="px-4 py-2 border-b border-gray-500">In</th>
              <th className="px-4 py-2 border-b border-gray-500">In Time</th>
              <th className="px-4 py-2 border-b border-gray-500">Out</th>
              <th className="px-4 py-2 border-b border-gray-500">Out Time</th>
            </tr>
          </thead>
          <tbody>
            {userSummaries.map((u, i) => (
              <tr key={i} className="even:bg-gray-100 hover:bg-gray-300">
                <td className="px-4 py-2 border-b border-gray-100">{u.id}</td>
                <td className="px-4 py-2 border-b border-gray-100">
                  {u.email}
                </td>
                <td className="px-4 py-2 border-b border-gray-100">
                  {u.inTime && (
                    <span className="inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700">
                      In
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 border-b border-gray-100">
                  {formatTime(u.inTime)}
                </td>
                <td className="px-4 py-2 border-b border-gray-100">
                  {u.outTime && (
                    <span className="inline-block px-2 py-0.5 rounded-full text-xs font-medium bg-red-100 text-red-700">
                      Out
                    </span>
                  )}
                </td>
                <td className="px-4 py-2 border-b border-gray-100">
                  {formatTime(u.outTime)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default App;

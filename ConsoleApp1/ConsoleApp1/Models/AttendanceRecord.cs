using System;

namespace ZKAttd.Models
{
    public class AttendanceRecord
    {
        public string EnrollNumber { get; set; } = string.Empty;
        public string Username { get; set; } = string.Empty;
        public int VerifyMode { get; set; }
        public int InOutMode { get; set; }   // raw value from the device
        public string Status { get; set; } = string.Empty;   // "In" / "Out" / "Unknown"
        public DateTime Timestamp { get; set; }
    }
}
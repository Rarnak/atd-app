using Microsoft.EntityFrameworkCore;

namespace ZKAttd
{
    public class AttendanceEntity
    {
        public int Id { get; set; }
        public string EnrollNumber { get; set; }
        public string Username { get; set; }
        public int VerifyMode { get; set; }
        public string Status { get; set; }
        public DateTime Time { get; set; }
    }

    public class AttendanceDbContext : DbContext
    {
        private readonly string _dbPath;

        public AttendanceDbContext(string folderPath)
        {
            _dbPath = Path.Combine(folderPath, "attendance.db");
        }

        public DbSet<AttendanceEntity> Attendance { get; set; }

        protected override void OnConfiguring(DbContextOptionsBuilder options)
        {
            options.UseSqlite($"Data Source={_dbPath}");
        }
    }
}
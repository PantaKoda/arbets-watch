using System.Text;

namespace ArbetsWatch.Web.Pipeline;

/// <summary>Where the web server keeps its files, all under one data folder (a volume in the container).</summary>
public sealed record StorageLayout(string DataDirectory)
{
    public string CacheDatabase => Path.Combine(DataDirectory, "arbetswatch.db");

    public string PipelineDatabase => Path.Combine(DataDirectory, PipelineStore.FileName);

    public string LogDirectory => Path.Combine(DataDirectory, "logs");

    /// <summary>Scratch space for an export's database copy; emptied at startup.</summary>
    public string TempDirectory => Path.Combine(DataDirectory, "tmp");

    /// <summary>Present when the owner asked for the ad cache to be deleted and downloaded again at the next start.</summary>
    public string ResetCacheMarker => Path.Combine(DataDirectory, "reset-cache.request");

    /// <summary>A SQLite database's size with its write-ahead log and shared-memory file.</summary>
    public static long DatabaseBytes(string path) =>
        new[] { path, path + "-wal", path + "-shm" }.Sum(FileBytes);

    public static long DirectoryBytes(string path) =>
        Directory.Exists(path) ? Directory.EnumerateFiles(path, "*", SearchOption.AllDirectories).Sum(FileBytes) : 0;

    private static long FileBytes(string path)
    {
        try
        {
            return File.Exists(path) ? new FileInfo(path).Length : 0;
        }
        catch (IOException)
        {
            return 0;
        }
    }

    /// <summary>Deletes the ad cache's files. Only while nothing has it open (at startup, before the cache is opened).</summary>
    public void DeleteCache()
    {
        foreach (var file in new[] { CacheDatabase, CacheDatabase + "-wal", CacheDatabase + "-shm", CacheDatabase + "-journal" })
        {
            File.Delete(file);
        }
    }
}

/// <summary>Free space on the volume holding a folder. Injectable so the low-disk guard can be tested.</summary>
public interface IDiskSpace
{
    long? FreeBytes(string path);
}

public sealed class SystemDiskSpace : IDiskSpace
{
    public long? FreeBytes(string path)
    {
        try
        {
            // On Unix any path works (statvfs on that path); on Windows the drive root is used.
            return new DriveInfo(OperatingSystem.IsWindows() ? Path.GetPathRoot(Path.GetFullPath(path))! : Path.GetFullPath(path)).AvailableFreeSpace;
        }
        catch (Exception ex) when (ex is IOException or ArgumentException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}

/// <summary>
/// A small log file that can't grow without bound: <c>web.log</c> up to <see cref="MaxBytes"/>, then it becomes
/// <c>web.1.log</c> (replacing the previous one). So the logs folder never holds more than twice that. The same level
/// filters as the console apply, so no request URLs are written.
/// </summary>
public sealed class BoundedFileLoggerProvider(string directory, TimeProvider time) : ILoggerProvider
{
    public const long MaxBytes = 2 * 1024 * 1024;

    private readonly Lock _lock = new();

    public string CurrentFile => Path.Combine(directory, "web.log");

    public ILogger CreateLogger(string categoryName) => new FileLogger(this, categoryName);

    public void Dispose()
    {
    }

    /// <summary>Empties the log folder (the storage screen's "Clear logs").</summary>
    public void Clear()
    {
        lock (_lock)
        {
            foreach (var file in Directory.Exists(directory) ? Directory.GetFiles(directory, "web*.log") : [])
            {
                File.Delete(file);
            }
        }
    }

    private void Write(string line)
    {
        lock (_lock)
        {
            try
            {
                Directory.CreateDirectory(directory);
                var file = new FileInfo(CurrentFile);
                if (file.Exists && file.Length > MaxBytes)
                {
                    File.Move(CurrentFile, Path.Combine(directory, "web.1.log"), overwrite: true);
                }

                File.AppendAllText(CurrentFile, $"{time.GetUtcNow():yyyy-MM-dd HH:mm:ss}Z {line}{Environment.NewLine}", Encoding.UTF8);
            }
            catch (IOException)
            {
                // A full disk must not take the server down with it; the console still has the line.
            }
            catch (UnauthorizedAccessException)
            {
            }
        }
    }

    private sealed class FileLogger(BoundedFileLoggerProvider owner, string category) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => logLevel >= LogLevel.Information;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (!IsEnabled(logLevel))
            {
                return;
            }

            var text = formatter(state, exception);
            if (exception is not null)
            {
                // The type and message only: a stack trace can carry paths and arguments.
                text += $" ({exception.GetType().Name}: {exception.Message})";
            }

            owner.Write($"{logLevel.ToString()[..4].ToUpperInvariant()} {category}: {text.ReplaceLineEndings(" ")}");
        }
    }
}

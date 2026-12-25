namespace ServiceTimer;

/// <summary>
/// A small text log for support. Callers pass fixed descriptions and exception
/// types only: never requests, codes, tokens or account names.
/// </summary>
public static class AppLog
{
    private static readonly Lock Gate = new();
    private static string? file;

    public static void Open(string folder, string name)
    {
        lock (Gate)
        {
            Directory.CreateDirectory(folder);
            file = Path.Combine(folder, name);
            try
            {
                if (File.Exists(file) && new FileInfo(file).Length > 1_000_000) File.Move(file, file + ".old", true);
            }
            catch (IOException) { }
        }
    }

    public static void Write(string message)
    {
        lock (Gate)
        {
            if (file == null) return;
            try { File.AppendAllText(file, $"{DateTimeOffset.Now:O}  {message}{Environment.NewLine}"); }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }
    }

    public static void Write(string message, Exception error) => Write($"{message}: {error.GetType().Name} 0x{error.HResult:X8}");

    /// <summary>Adds where it happened. Messages stay out, because they can quote data.</summary>
    public static void WriteCrash(Exception error)
    {
        for (var reason = error; reason != null; reason = reason.InnerException)
        {
            Write("Unexpected error", reason);
#if QA
            Write(reason.Message);
#endif
        }
        Write(error.StackTrace ?? "");
    }
}

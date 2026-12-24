namespace ServiceTimer;

public static class TimeText
{
    /// <summary>Counts down as 05:00 and up as +00:01, with hours only when needed.</summary>
    public static string Clock(double milliseconds)
    {
        var seconds = (long)Math.Ceiling(milliseconds / 1000);
        var n = Math.Abs(seconds);
        var hours = n >= 3600 ? $"{n / 3600}:" : "";
        return $"{(seconds < 0 ? "+" : "")}{hours}{n / 60 % 60:00}:{n % 60:00}";
    }

    public static DateTime Local(double unixMilliseconds) => DateTimeOffset.FromUnixTimeMilliseconds((long)unixMilliseconds).LocalDateTime;
}

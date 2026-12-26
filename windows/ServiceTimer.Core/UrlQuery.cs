namespace ServiceTimer;

internal static class UrlQuery
{
    /// <summary>Keeps repeated names, so that callers can refuse them.</summary>
    public static ILookup<string, string> Parse(string query) => query.TrimStart('?')
        .Split('&', StringSplitOptions.RemoveEmptyEntries)
        .Select(part => part.Split('=', 2))
        .ToLookup(part => Decode(part[0]), part => part.Length > 1 ? Decode(part[1]) : "", StringComparer.Ordinal);

    private static string Decode(string text) => Uri.UnescapeDataString(text.Replace('+', ' '));

    /// <summary>The value of a name that appears exactly once, else null.</summary>
    public static string? Single(this ILookup<string, string> query, string name) => query[name].Count() == 1 ? query[name].First() : null;
}

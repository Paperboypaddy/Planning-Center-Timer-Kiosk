using System.Text.RegularExpressions;

namespace ServiceTimer.Remote;

/// <summary>The address in a kiosk's QR code: servicetimer://pair?address=…&amp;id=…&amp;setupToken=…</summary>
/// <param name="Id">Base64 SHA-256 of the kiosk certificate.</param>
/// <param name="SetupToken">Only before the first administrator exists. Never store or log it.</param>
public sealed partial record PairLink(string Id, IReadOnlyList<Uri> Addresses, string? SetupToken)
{
    public static PairLink Parse(string text)
    {
        text = text.Trim();
        if (text.Length > 2048 || !Uri.TryCreate(text, UriKind.Absolute, out var url) || url.Scheme != "servicetimer" || url.Host != "pair" ||
            url.UserInfo != "" || url.AbsolutePath is not ("" or "/") || url.Fragment != "")
        {
            throw new FormatException("This is not a kiosk pairing link.");
        }
        var query = UrlQuery.Parse(url.Query);
        var id = query.Single("id");
        var token = query.Single("setupToken");
        var addresses = query["address"].ToList();
        if (id == null || !IsFingerprint(id) || addresses.Count is 0 or > 5 ||
            query["setupToken"].Count() > 1 || (token != null && !Token().IsMatch(token)))
        {
            throw new FormatException("This pairing link is damaged. Copy it again.");
        }
        return new PairLink(id, [.. addresses.Select(KioskAddress.Parse).Distinct()], token);
    }

    // The printed form of a link would carry the token into logs.
    public override string ToString() => "PairLink";

    private static bool IsFingerprint(string id)
    {
        var bytes = new byte[33];
        return Convert.TryFromBase64String(id, bytes, out var length) && length == 32;
    }

    [GeneratedRegex("^[A-Za-z0-9_-]{43}\\z")]
    private static partial Regex Token();
}

public static class KioskAddress
{
    /// <summary>Accepts "kiosk.local", "192.168.1.5:8443" or a full https address.</summary>
    public static Uri Parse(string text)
    {
        text = text.Trim();
        if (!text.Contains("://", StringComparison.Ordinal)) text = "https://" + text;
        if (!Uri.TryCreate(text, UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps || url.Host == "" ||
            url.UserInfo != "" || url.AbsolutePath != "/" || url.Query != "" || url.Fragment != "" || url.Port < 1)
        {
            throw new FormatException("Enter a kiosk name or IP address, optionally with a port.");
        }
        return new UriBuilder(Uri.UriSchemeHttps, url.Host, url.Port).Uri;
    }
}

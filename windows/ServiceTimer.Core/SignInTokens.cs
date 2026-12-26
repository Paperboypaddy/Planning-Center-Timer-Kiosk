using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace ServiceTimer;

/// <summary>The one-time values of an OAuth sign-in: 32 bytes as base64url text.</summary>
internal static partial class SignInTokens
{
    [GeneratedRegex("^[A-Za-z0-9_-]{43}\\z")]
    private static partial Regex Token();

    public static bool IsToken(string? text) => text != null && Token().IsMatch(text);

    public static string Random() => Encode(RandomNumberGenerator.GetBytes(32));

    /// <summary>SHA-256 of the text, as PKCE uses it.</summary>
    public static string Challenge(string text) => Encode(SHA256.HashData(Encoding.UTF8.GetBytes(text)));

    /// <summary>The nonce that goes with a PKCE verifier. The kiosk host derives it in the same way.</summary>
    public static string Nonce(string verifier) => Challenge("nonce." + verifier);

    private static string Encode(byte[] bytes) => System.Buffers.Text.Base64Url.EncodeToString(bytes);
}

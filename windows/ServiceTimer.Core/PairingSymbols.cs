using System.Security.Cryptography;
using System.Text;

namespace ServiceTimer;

/// <summary>
/// Five emoji drawn from the kiosk certificate and a random nonce. The kiosk and
/// the controller each work them out, so matching symbols prove that both see
/// the same certificate. Must stay identical to the phone and TV apps.
/// </summary>
public static class PairingSymbols
{
    private const string Alphabet =
        "🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕";

    /// <param name="certificate">The certificate in DER form.</param>
    /// <param name="nonce">Base64 bytes chosen by the kiosk.</param>
    public static string For(byte[] certificate, string nonce)
    {
        var pool = Alphabet.EnumerateRunes().ToList();
        var hash = SHA256.HashData([.. certificate, .. Convert.FromBase64String(nonce)]);
        var symbols = new List<Rune>();
        foreach (var value in hash.Take(5))
        {
            var at = value % pool.Count;
            symbols.Add(pool[at]);
            pool.RemoveAt(at);
        }
        return string.Join(' ', symbols);
    }
}

using System.Security.Cryptography;
using System.Text;

namespace ServiceTimer;

/// <summary>
/// Five emoji drawn from the kiosk certificate and one random number from each side. The kiosk and
/// the controller each work them out, so matching symbols prove that both see
/// the same certificate. Must stay identical to the phone and TV apps.
/// </summary>
public static class PairingSymbols
{
    private const string Alphabet =
        "🍎🍌🍇🍉🍍🍓🍒🥕🍕🍔🍩🍪🎂🍿🍦🥨🐶🐱🐸🐵🐷🐼🐰🦊🐧🐢🦋🐝🐙🐳🐘🦁🚗🚲🚀🚁🚂🚜⛵🏠🎈🎁🎸🎺🎯🎲⚽🏀🌈🌵🌻🌲🌙🔥⭐💎🔑🔔💡⏰👑👟🎩☕";

    /// <summary>The controller's half of a pairing: a random number and the hash sent first.</summary>
    public static (string Nonce, string Commit) Commitment()
    {
        var nonce = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));
        var commit = Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes(nonce))).Replace('+', '-').Replace('/', '_').TrimEnd('=');
        return (nonce, commit);
    }

    /// <summary>Joins the kiosk's number and the controller's into the seed of the symbols.</summary>
    public static string Seed(string kiosk, string controller) =>
        Convert.ToBase64String(SHA256.HashData(Encoding.UTF8.GetBytes($"{kiosk}.{controller}")));

    /// <param name="certificate">The certificate in DER form.</param>
    /// <param name="nonce">Base64 bytes of the pairing seed.</param>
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

using System.Diagnostics;
using System.Text.Json.Nodes;

namespace ServiceTimer.Remote;

/// <summary>Five symbols the person compares with the kiosk screen.</summary>
public sealed class PairPrompt(KioskEndpoint kiosk, string id, string symbols, TimeSpan lifetime)
{
    private readonly long started = Stopwatch.GetTimestamp();
    public KioskEndpoint Kiosk { get; } = kiosk;
    public string Id { get; } = id;
    public string Symbols { get; } = symbols;
    public int SecondsLeft => Math.Max(0, (int)Math.Ceiling((lifetime - Stopwatch.GetElapsedTime(started)).TotalSeconds));
}

public sealed record AuthStatus(bool Authenticated, bool SetupRequired, bool SetupTokenRequired, string? Username, string? Role)
{
    /// <summary>The kiosk accepts Planning Center accounts from its church.</summary>
    public bool PlanningCenter { get; init; }

    public static async Task<AuthStatus> LoadAsync(IKioskConnection kiosk, CancellationToken cancel = default) => From(await kiosk.GetAsync("auth/status", cancel));

    public static AuthStatus From(JsonObject data) => new(data.Flag("authenticated"), data.Flag("setupRequired"), data.Flag("setupTokenRequired"),
        data.Child("account").Text("username"), data.Child("account").Text("role")) { PlanningCenter = data.Flag("planningCenter") };
}

public static class Pairing
{
    public static async Task<PairPrompt> StartAsync(KioskEndpoint kiosk, CancellationToken cancel = default)
    {
        using var connection = new RemoteConnection(kiosk.Id, kiosk.Address);
        var started = Stopwatch.GetTimestamp();
        var own = PairingSymbols.Commitment();
        var data = await connection.PostAsync("pairing/start", new JsonObject { ["commit"] = own.Commit }, cancel);
        var request = data.Text("id");
        var theirs = data.Text("nonce");
        if (request == null || theirs == null) throw new KioskException(502, Strings.InvalidPairing);
        // Sent only now that the kiosk has committed to its own number.
        await connection.PostAsync("pairing/reveal", new JsonObject { ["id"] = request, ["nonce"] = own.Nonce }, cancel);
        var lifetime = TimeSpan.FromMilliseconds(Math.Clamp(data.Number("ttl") ?? 0, 0, 30000)) - Stopwatch.GetElapsedTime(started);
        return new PairPrompt(kiosk, request, PairingSymbols.For(kiosk.Certificate, PairingSymbols.Seed(theirs, own.Nonce)), lifetime);
    }

    public static async Task FinishAsync(PairPrompt prompt, bool confirmed, CancellationToken cancel = default)
    {
        using var connection = new RemoteConnection(prompt.Kiosk.Id, prompt.Kiosk.Address);
        await connection.PostAsync("pairing/finish", new JsonObject { ["id"] = prompt.Id, ["confirm"] = confirmed }, cancel);
    }

    /// <summary>Finds the address in the link that answers with the certificate named by the link.</summary>
    public static async Task<KioskEndpoint> VerifyAsync(PairLink link, CancellationToken cancel = default)
    {
        foreach (var address in link.Addresses)
        {
            try
            {
                var kiosk = await PinnedHttps.InspectAsync(address, address.Host, cancel);
                if (kiosk.Id == link.Id) return kiosk;
            }
            catch (KioskException) { }
        }
        throw new KioskException(400, Strings.VerifyLink);
    }
}

/// <summary>Signs in to a kiosk, or creates its first administrator with the token of a setup link.</summary>
public static class KioskAccounts
{
    public static Task SignInAsync(IKioskConnection kiosk, string username, string password) =>
        kiosk.PostAsync("auth/login", new JsonObject { ["username"] = username.Trim(), ["password"] = password });

    public static Task CreateAdministratorAsync(IKioskConnection kiosk, string username, string password, string? setupToken = null)
    {
        var body = new JsonObject { ["username"] = username.Trim(), ["password"] = password };
        if (setupToken != null) body["setupToken"] = setupToken;
        return kiosk.PostAsync("auth/setup", body);
    }
}

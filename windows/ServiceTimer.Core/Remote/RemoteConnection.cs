using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace ServiceTimer.Remote;

/// <summary>
/// The control API of a paired kiosk. It moves to another known address of the
/// same kiosk when the current one stops answering.
/// </summary>
public sealed partial class RemoteConnection : IKioskConnection, IDisposable
{
    private readonly PinnedHttps https;
    private readonly Func<IEnumerable<Uri>> knownAddresses;

    public string Id { get; }
    public Uri Address { get; private set; }
    public string? Cookie { get; private set; }
    public bool IsLocal => false;

    /// <summary>The address or session changed and should be saved.</summary>
    public event Action? Changed;

    /// <summary>The kiosk no longer accepts this session.</summary>
    public event Action? SignedOut;

    public RemoteConnection(string id, Uri address, string? cookie = null, Func<IEnumerable<Uri>>? knownAddresses = null)
    {
        Id = id;
        Address = address;
        Cookie = cookie;
        https = new PinnedHttps(id);
        this.knownAddresses = knownAddresses ?? (() => []);
    }

    [GeneratedRegex("^[a-z-]+(?:/[A-Za-z0-9-]+)*\\z")]
    private static partial Regex Route();

    public async Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body = null, CancellationToken cancel = default)
    {
        if (!Route().IsMatch(path)) throw new ArgumentException("Invalid route", nameof(path));
        var address = Address;
        try
        {
            var (data, cookie) = await https.SendAsync(address, method, path, body, Cookie, Timeout(path, body), cancel);
            if (cookie != null)
            {
                Cookie = cookie == "" ? null : cookie;
                Changed?.Invoke();
            }
            return data;
        }
        catch (KioskException error) when (error.SignedOut && path is not ("auth/login" or "auth/setup" or "auth/planning-center/start" or "auth/planning-center/finish" or "panel/password"))
        {
            Cookie = null;
            Changed?.Invoke();
            SignedOut?.Invoke();
            throw;
        }
        catch (KioskException error) when (error.Status == 0)
        {
            // The next request, or the next poll, tries the next address.
            var all = knownAddresses().Append(address).Distinct().ToList();
            var next = all[(all.IndexOf(address) + 1) % all.Count];
            if (Address == address && next != address)
            {
                Address = next;
                Changed?.Invoke();
            }
            throw;
        }
    }

    /// <summary>Drops the session on this computer, also when the kiosk cannot be told.</summary>
    public void Forget()
    {
        Cookie = null;
        Changed?.Invoke();
    }

    private static TimeSpan Timeout(string path, JsonObject? body) => TimeSpan.FromSeconds(
        path == "auth/status" ? 4 : path.StartsWith("pco/", StringComparison.Ordinal) || (body != null && !path.StartsWith("pairing/", StringComparison.Ordinal)) ? 30 : 6);

    public void Dispose() => https.Dispose();
}

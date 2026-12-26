using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text.Json.Nodes;

namespace ServiceTimer.Host;

/// <summary>What the network listener may reach. It cannot act as the kiosk's own window.</summary>
public interface INetworkDispatch
{
    /// <param name="request">JSON with method, path, headers, body, query and the socket's peer.</param>
    Task<string> DispatchAsync(string request);
}

/// <summary>The timer went from one state to another. Items for cues are in the snapshots.</summary>
public sealed record TimerChange(DisplaySnapshot? Previous, DisplaySnapshot Current);

/// <summary>The kiosk itself: the shared host, its network listener and the local connection.</summary>
public sealed class HostRuntime : IAsyncDisposable
{
    private readonly KioskIdentity identity;
    private readonly HostPlatform platform;
    private readonly HostEngine engine;
    private readonly KioskListener? listener;
    private readonly Timer refresh;
    private (long Until, JsonArray List) addresses;
    private DisplaySnapshot? latest;

    /// <summary>
    /// Raised once for every change to the timer, whoever made it: another item,
    /// start, pause, hold, cue or service. Handlers run on a pool thread.
    /// ProPresenter cues use the host clock independently of the display.
    /// </summary>
    public event Action<TimerChange>? TimerChanged;

    public IKioskConnection Local { get; }

    /// <summary>0 when no network port could be opened.</summary>
    public int Port => listener?.Port ?? 0;

    private HostRuntime(KioskIdentity identity, HostPlatform platform, HostEngine engine, KioskListener? listener)
    {
        this.identity = identity;
        this.platform = platform;
        this.engine = engine;
        this.listener = listener;
        Local = new LocalConnection(this);
        var every = TimeSpan.FromSeconds(180);
        refresh = new Timer(_ => _ = RefreshAsync(), null, every, every);
    }

    public static Task<HostRuntime> StartAsync(string folder) => StartAsync(folder, null, KioskListener.PreferredPorts);

    /// <summary>For unit tests, which supply their own Planning Center.</summary>
    internal static async Task<HostRuntime> StartAsync(string folder, HttpMessageHandler? network, IReadOnlyList<int> ports,
        HttpMessageHandler? output = null)
    {
        var store = new ProtectedStore(folder);
        Directory.CreateDirectory(folder);
        LegacyImport.Run(store);
        var identity = KioskIdentity.LoadOrCreate(store);
        var platform = new HostPlatform(store, identity.Certificate.RawData, network);
        var engine = await HostEngine.StartAsync(platform, output);
        var listener = await KioskListener.StartAsync(new NetworkDispatch(engine), identity.Certificate, ports);
        return new HostRuntime(identity, platform, engine, listener);
    }

    private sealed class NetworkDispatch(HostEngine engine) : INetworkDispatch
    {
        public Task<string> DispatchAsync(string request) => engine.CallAsync("serviceTimerDispatch", request);
    }

    /// <summary>What the kiosk screen shows now.</summary>
    public Task<DisplaySnapshot> DisplayAsync() => DisplayAsync(FindAddresses);

    internal async Task<DisplaySnapshot> DisplayAsync(Func<int, JsonArray> scan)
    {
        var raw = await engine.CallNowAsync("serviceTimerDisplay", Addresses(scan).ToJsonString());
        var current = DisplaySnapshot.Parse(raw);
        var previous = Interlocked.Exchange(ref latest, current);
        if (TimerChanged is { } changed && !current.SameTimer(previous))
        {
            _ = Task.Run(() =>
            {
                try { changed(new TimerChange(previous, current)); }
                catch (Exception error) { AppLog.Write("A timer output failed", error); }
            });
        }
        return current;
    }

    private async Task RefreshAsync()
    {
        try { await engine.CallAsync("serviceTimerRefresh"); }
        catch (Exception error) { AppLog.Write("Planning Center refresh failed", error); }
    }

    private JsonArray Addresses(Func<int, JsonArray> scan)
    {
        var now = Environment.TickCount64;
        if (now < addresses.Until) return addresses.List;
        // An adapter can disappear while Windows reads its properties. Keep
        // drawing the local timer and retry the scan on the next display poll.
        try { addresses = (now + 5000, scan(Port)); }
        catch (NetworkInformationException) { return []; }
        return addresses.List;
    }

    // Networks with a router come first; virtual adapters rarely have one.
    private static JsonArray FindAddresses(int port)
    {
        if (port == 0) return [];
        var suffix = port == 443 ? "" : ":" + port;
        return new JsonArray(NetworkInterface.GetAllNetworkInterfaces()
            .Where(card => card.OperationalStatus == OperationalStatus.Up && card.NetworkInterfaceType != NetworkInterfaceType.Loopback)
            .Select(card => card.GetIPProperties())
            .OrderByDescending(card => card.GatewayAddresses.Any(gateway => gateway.Address.AddressFamily == AddressFamily.InterNetwork && !gateway.Address.Equals(IPAddress.Any)))
            .SelectMany(card => card.UnicastAddresses)
            .Where(item => item.Address.AddressFamily == AddressFamily.InterNetwork && !item.Address.ToString().StartsWith("169.254.", StringComparison.Ordinal))
            .Select(item => (JsonNode?)$"https://{item.Address}{suffix}").ToArray());
    }

    private sealed class LocalConnection(HostRuntime host) : IKioskConnection
    {
        public bool IsLocal => true;

        public async Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body = null, CancellationToken cancel = default)
        {
            var request = new JsonObject { ["method"] = method.Method, ["path"] = "/api/" + path, ["body"] = body?.DeepClone() };
            var raw = await host.engine.CallAsync("serviceTimerDispatchLocal", request.ToJsonString()).WaitAsync(cancel);
            var response = Json.ParseObject(raw);
            var status = (int)(response.Number("status") ?? 502);
            var result = response.Child("body");
            if (status >= 400 || result == null) throw KioskException.From(status, result);
            return result;
        }
    }

    public async ValueTask DisposeAsync()
    {
        await refresh.DisposeAsync();
        if (listener != null) await listener.DisposeAsync();
        engine.Dispose();
        platform.Dispose();
        identity.Dispose();
    }
}

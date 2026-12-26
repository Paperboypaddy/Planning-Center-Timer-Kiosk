using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Host;

/// <summary>
/// Everything the bundled host may ask of Windows: two protected records, one
/// timer file, randomness, hashing, and requests to Planning Center. Anything
/// else is refused. The Apple TV and Android TV apps have the same bridge.
/// </summary>
internal sealed partial class HostPlatform : IDisposable
{
    public const string TimerFile = "host.timer.json";
    // Includes sleep even on runtimes where Environment.TickCount64 excludes it.
    [System.Runtime.InteropServices.LibraryImport("kernel32.dll")]
    private static partial ulong GetTickCount64();

    private const int MaxResponse = 4_000_000;
    private const string Failed = """{"ok":false}""";

    private readonly ProtectedStore store;
    private readonly byte[] certificate;
    private readonly HttpClient planningCenter;

    /// <param name="network">Replaced by unit tests only.</param>
    public HostPlatform(ProtectedStore store, byte[] certificate, HttpMessageHandler? network = null)
    {
        this.store = store;
        this.certificate = certificate;
        planningCenter = new HttpClient(network ?? new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TimeSpan.FromSeconds(20),
        })
        { Timeout = TimeSpan.FromSeconds(25), MaxResponseContentBufferSize = MaxResponse };
        Directory.CreateDirectory(store.Folder);
    }

    /// <summary>Called by the host as TVNative.call(method, json).</summary>
    public string Call(string method, string raw)
    {
        try
        {
            var value = Run(method, JsonNode.Parse(raw)!.AsObject());
            return new JsonObject { ["ok"] = true, ["value"] = value }.ToJsonString();
        }
        catch (Exception error)
        {
            AppLog.Write("Host operation " + method + " failed", error);
            return Failed;
        }
    }

    private JsonNode? Run(string method, JsonObject args)
    {
        string Argument(string name) => args.Text(name) ?? throw new ArgumentException("Missing argument", name);

        switch (method)
        {
            case "elapsedMs":
                return (long)GetTickCount64();
            case "qaPco":
#if QA
                return AppData.SyntheticPlanningCenter;
#else
                return false;
#endif
            case "read":
                return store.Read(Secret(Argument("name"))) is { } data ? JsonNode.Parse(data) : null;
            case "save":
                store.Save(Secret(Argument("name")), Encoding.UTF8.GetBytes(args["value"]?.ToJsonString() ?? "null"));
                return null;
            case "remove":
                store.Remove(Secret(Argument("name")));
                return null;
            case "exists":
                return File.Exists(TimerPath(Argument("name")));
            case "readText":
                return File.ReadAllText(TimerPath(Argument("name")));
            case "writeText":
                ProtectedStore.WriteAtomically(TimerPath(Argument("name")), Encoding.UTF8.GetBytes(Argument("text")));
                return null;
            case "rename":
                File.Move(TimerPath(Argument("from")), TimerPath(Argument("to")), overwrite: true);
                return null;
            case "randomBytes":
                var count = (int)(args.Number("count") ?? 0);
                if (count is < 1 or > 1024) throw new ArgumentOutOfRangeException(nameof(args));
                return new JsonArray(RandomNumberGenerator.GetBytes(count).Select(value => (JsonNode?)(int)value).ToArray());
            case "randomToken":
                return SignInTokens.Random();
            case "challenge":
                return SignInTokens.Challenge(Argument("text"));
            case "sha256Hex":
                return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Argument("text"))));
            case "equal":
                return CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(Argument("a")), Encoding.UTF8.GetBytes(Argument("b")));
            case "uuid":
                return Guid.NewGuid().ToString();
            case "fingerprint":
                return Convert.ToBase64String(SHA256.HashData(certificate));
            case "fingerprintHex":
                return Convert.ToHexStringLower(SHA256.HashData(certificate));
            case "symbols":
                return PairingSymbols.For(certificate, Argument("nonce"));
            default:
                throw new NotSupportedException();
        }
    }

    private static string Secret(string name) =>
        name is "host.config" or "host.oauth" ? name : throw new ArgumentException("Unknown record");

    private string TimerPath(string name) =>
        name is TimerFile or TimerFile + ".tmp" ? Path.Combine(store.Folder, name) : throw new ArgumentException("Unknown file");

    internal static bool IsPlanningCenter(string? address) =>
        Uri.TryCreate(address, UriKind.Absolute, out var url) && url.Scheme == Uri.UriSchemeHttps &&
        url.Host == "api.planningcenteronline.com" && url.Port == 443 && url.UserInfo == "" && url.Fragment == "";

    /// <summary>Called by the host as TVNative.sendHttp(json, done). Planning Center
    /// can take seconds, and commands and cues must not wait for it.</summary>
    public async Task<string> HttpAsync(string raw)
    {
        try
        {
            var value = await RequestAsync(JsonNode.Parse(raw)!.AsObject()).ConfigureAwait(false);
            return new JsonObject { ["ok"] = true, ["value"] = value }.ToJsonString();
        }
        catch (Exception error)
        {
            AppLog.Write("Planning Center request failed", error);
            return Failed;
        }
    }

    private async Task<JsonObject> RequestAsync(JsonObject args)
    {
        var address = args.Text("url");
        var method = args.Text("method");
        if (!IsPlanningCenter(address) || method is not ("GET" or "POST")) throw new ArgumentException("Request refused");

        using var request = new HttpRequestMessage(new HttpMethod(method), address);
        if (method == "POST") request.Content = new ByteArrayContent(Encoding.UTF8.GetBytes(args.Text("body") ?? ""));
        foreach (var name in args.Child("headers")?.Select(header => header.Key) ?? [])
        {
            var value = args.Child("headers").Text(name) ?? throw new ArgumentException("Invalid header");
            if (name.Equals("Content-Type", StringComparison.OrdinalIgnoreCase))
            {
                if (request.Content != null) request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(value);
            }
            else if (!request.Headers.TryAddWithoutValidation(name, value)) throw new ArgumentException("Invalid header");
        }

        using var response = await planningCenter.SendAsync(request).ConfigureAwait(false);
        var body = await response.Content.ReadAsByteArrayAsync().ConfigureAwait(false);
        return new JsonObject
        {
            ["status"] = (int)response.StatusCode,
            ["body"] = Encoding.UTF8.GetString(body),
            ["headers"] = new JsonObject { ["retry-after"] = response.Headers.TryGetValues("Retry-After", out var wait) ? wait.First() : "" },
        };
    }

    public void Dispose() => planningCenter.Dispose();
}

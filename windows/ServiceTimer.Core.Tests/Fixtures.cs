using System.Net;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;
using ServiceTimer.Host;

// The host listens on fixed loopback ports during sign-in, so tests take turns.
[assembly: CollectionBehavior(DisableTestParallelization = true)]

namespace ServiceTimer.Tests;

/// <summary>A synthetic Planning Center. No test reaches the network.</summary>
internal sealed class FakePlanningCenter : HttpMessageHandler
{
    public List<string> Paths { get; } = [];
    public HttpStatusCode? Fail { get; set; }
    /// <summary>Changes who signs in next.</summary>
    public Action<JsonObject> Person { get; set; } = _ => { };

    /// <summary>An ID token as Planning Center makes it.</summary>
    public static string IdToken(string nonce, Action<JsonObject>? change = null)
    {
        var claims = new JsonObject
        {
            ["iss"] = "https://api.planningcenteronline.com", ["aud"] = PlanningCenterSignIn.ClientId, ["sub"] = "501", ["name"] = "Sam Example",
            ["organization_id"] = 77, ["organization_name"] = "Synthetic church", ["nonce"] = nonce, ["exp"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 3600,
        };
        change?.Invoke(claims);
        return $"{Encode("""{"alg":"RS256"}""")}.{Encode(claims.ToJsonString())}.signature";
    }

    public static string Encode(string text) => System.Buffers.Text.Base64Url.EncodeToString(Encoding.UTF8.GetBytes(text));

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel)
    {
        var path = request.RequestUri!.AbsolutePath;
        Assert.Equal("api.planningcenteronline.com", request.RequestUri.Host);
        lock (Paths) Paths.Add(path);
        if (Fail is { } status) return new HttpResponseMessage(status) { Content = new StringContent("{}") };
        if (path == "/oauth/token")
        {
            var form = await request.Content!.ReadAsStringAsync(cancel);
            Assert.Contains("code=synthetic-code", form);
            Assert.Contains("code_verifier=", form);
            Assert.DoesNotContain("client_secret", form);
            var token = IdToken(SignInTokens.Nonce(UrlQuery.Parse(form).Single("code_verifier")!), Person);
            return Answer(new JsonObject { ["access_token"] = "fixture-access", ["refresh_token"] = "fixture-refresh", ["expires_in"] = 7200, ["id_token"] = token }.ToJsonString());
        }
        if (path != "/oauth/revoke") Assert.Equal("Bearer fixture-access", request.Headers.Authorization?.ToString());
        var start = DateTimeOffset.UtcNow.ToString("O");
        return Answer(path switch
        {
            "/oauth/revoke" => "{}",
            "/services/v2" => """{"data":{"id":"1","attributes":{"name":"Synthetic church"}}}""",
            _ when path.EndsWith("/folders") => """{"data":[]}""",
            _ when path.EndsWith("/service_types") => """{"data":[{"id":"1","attributes":{"name":"Sunday"}}]}""",
            _ when path.EndsWith("/plans") => """{"data":[{"id":"12","attributes":{"title":"Service","short_dates":"Dec 24"}}]}""",
            _ when path.EndsWith("/items") => """{"data":[{"id":"1","attributes":{"title":"Welcome","sequence":1,"length":60}},{"id":"2","attributes":{"title":"Message","sequence":2,"length":300}}]}""",
            _ when path.EndsWith("/plan_times") => """{"data":[{"id":"1","attributes":{"starts_at":"START","time_type":"service"}}]}""".Replace("START", start),
            _ => throw new InvalidOperationException("Unexpected synthetic URL"),
        });
    }

    private static HttpResponseMessage Answer(string json) => new(HttpStatusCode.OK) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
}

internal sealed class TemporaryFolder : IDisposable
{
    public string Path { get; } = Directory.CreateTempSubdirectory("service-timer-").FullName;
    public string this[string name] => System.IO.Path.Combine(Path, name);

    public void Dispose()
    {
        try { Directory.Delete(Path, recursive: true); }
        catch (IOException) { }
    }
}

/// <summary>A complete kiosk with its network listener on a free port.</summary>
internal sealed class TestKiosk : IAsyncDisposable
{
    public const string Password = "synthetic-password";
    public required HostRuntime Host { get; init; }
    public required FakePlanningCenter PlanningCenter { get; init; }
    public Uri Address => new($"https://127.0.0.1:{Host.Port}");

    public static async Task<TestKiosk> StartAsync(string folder)
    {
        var network = new FakePlanningCenter();
        return new TestKiosk { Host = await HostRuntime.StartAsync(folder, network, [0]), PlanningCenter = network };
    }

    /// <summary>Plays the browser: Planning Center sends it to the callback address.</summary>
    public static void Browser(Uri url) => _ = Task.Run(async () =>
    {
        using var client = new HttpClient();
        var state = UrlQuery.Parse(url.Query).Single("state");
        var page = await client.GetStringAsync($"{PlanningCenterSignIn.Callback}?code=synthetic-code&state={state}");
        Assert.Contains(Strings.SignedIn, WebUtility.HtmlDecode(page));
    });

    public async Task SetUpAsync()
    {
        await Remote.KioskAccounts.CreateAdministratorAsync(Host.Local, "owner", Password);
        await PlanningCenterSignIn.RunAsync(Host.Local, Browser, CancellationToken.None);
    }

    public ValueTask DisposeAsync() => Host.DisposeAsync();
}

internal static class Certificates
{
    public static X509Certificate2 Create(DateTimeOffset? until = null)
    {
        using var key = RSA.Create(2048);
        var request = new CertificateRequest("CN=fixture.local", key, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        var end = until ?? DateTimeOffset.UtcNow.AddDays(30);
        using var certificate = request.CreateSelfSigned(end.AddDays(-60), end);
        return X509CertificateLoader.LoadPkcs12(certificate.Export(X509ContentType.Pfx), null, X509KeyStorageFlags.Exportable);
    }
}

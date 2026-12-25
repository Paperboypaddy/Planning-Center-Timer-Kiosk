using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Remote;

/// <summary>A kiosk that proved it holds the key of this certificate.</summary>
public sealed record KioskEndpoint(string Name, Uri Address, byte[] Certificate)
{
    public string Id { get; } = PinnedHttps.Identity(Certificate);
}

/// <summary>
/// HTTPS to one kiosk. Kiosk certificates are self-signed, so instead of a
/// certificate authority the connection demands the exact certificate that was
/// paired. Redirects and proxies are never followed.
/// </summary>
public sealed class PinnedHttps : IDisposable
{
    private const int MaxResponse = 8_000_000;
    private readonly HttpClient client;

    public PinnedHttps(string id)
    {
        client = new HttpClient(new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            ConnectTimeout = TimeSpan.FromSeconds(3),
            PooledConnectionIdleTimeout = TimeSpan.FromSeconds(20),
            SslOptions = new SslClientAuthenticationOptions
            {
                EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                RemoteCertificateValidationCallback = (_, certificate, _, _) => Matches(certificate, id),
            },
        })
        { Timeout = Timeout.InfiniteTimeSpan, MaxResponseContentBufferSize = MaxResponse };
    }

    public static string Identity(byte[] certificate) => Convert.ToBase64String(SHA256.HashData(certificate));

    private static bool IsCurrent(X509Certificate2 certificate) => DateTime.Now >= certificate.NotBefore && DateTime.Now <= certificate.NotAfter;

    private static bool Matches(X509Certificate? certificate, string id) => certificate is X509Certificate2 seen && IsCurrent(seen) &&
        CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(Identity(seen.RawData)), Encoding.ASCII.GetBytes(id));

    /// <summary>
    /// Reads the certificate in a handshake that sends nothing else. It is only a
    /// candidate until the person confirms the pairing symbols.
    /// </summary>
    public static async Task<KioskEndpoint> InspectAsync(Uri address, string name, CancellationToken cancel = default)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(6));
        byte[]? seen = null;
        using var socket = new TcpClient();
        try
        {
            await socket.ConnectAsync(address.IdnHost, address.Port, deadline.Token);
            using var secure = new SslStream(socket.GetStream());
            await secure.AuthenticateAsClientAsync(new SslClientAuthenticationOptions
            {
                TargetHost = address.IdnHost,
                EnabledSslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                RemoteCertificateValidationCallback = (_, certificate, _, _) =>
                {
                    if (certificate is not X509Certificate2 found || !IsCurrent(found)) return false;
                    seen = found.RawData;
                    return true;
                },
            }, deadline.Token);
        }
        catch (Exception error) when (error is SocketException or IOException or AuthenticationException ||
            (error is OperationCanceledException && !cancel.IsCancellationRequested))
        {
            throw new KioskException(0, "Could not verify that kiosk. Check its address and the network.", inner: error);
        }
        return new KioskEndpoint(name, address, seen!);
    }

    /// <returns>The answer and, when the kiosk set one, the new session cookie ("" when it cleared it).</returns>
    public async Task<(JsonObject Body, string? Cookie)> SendAsync(Uri address, HttpMethod method, string path,
        JsonObject? body, string? cookie, TimeSpan timeout, CancellationToken cancel)
    {
        using var request = new HttpRequestMessage(method, new Uri(address, "/api/" + path));
        request.Headers.CacheControl = new() { NoStore = true };
        if (cookie != null) request.Headers.TryAddWithoutValidation("Cookie", cookie);
        if (body != null) request.Content = new StringContent(body.ToJsonString(), Encoding.UTF8, "application/json");

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(timeout);
        try
        {
            using var response = await client.SendAsync(request, deadline.Token);
            var status = (int)response.StatusCode;
            if (status is >= 300 and < 400) throw new KioskException(502, "Unexpected redirect from the kiosk.");
            var data = Json.ParseObject(await response.Content.ReadAsStringAsync(deadline.Token));
            if (status >= 400) throw KioskException.From(status, data);
            return (data ?? throw new KioskException(502, "The kiosk returned an invalid response."), SessionCookie(response));
        }
        catch (Exception error) when (error is HttpRequestException or IOException ||
            (error is OperationCanceledException && !cancel.IsCancellationRequested))
        {
            throw new KioskException(0, error.InnerException is AuthenticationException
                ? "This kiosk has a different certificate now. Remove it and pair again."
                : "The kiosk did not answer. Check the network.", inner: error);
        }
    }

    private static string? SessionCookie(HttpResponseMessage response)
    {
        if (!response.Headers.TryGetValues("Set-Cookie", out var values)) return null;
        const string Name = "kiosk_session=";
        var pair = values.Select(value => value.Split(';')[0].Trim()).LastOrDefault(value => value.StartsWith(Name, StringComparison.Ordinal));
        return pair == Name ? "" : pair;
    }

    public void Dispose() => client.Dispose();
}

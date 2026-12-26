using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using Microsoft.AspNetCore.Server.Kestrel.Https;
using Microsoft.Extensions.DependencyInjection;
using BadHttpRequestException = Microsoft.AspNetCore.Http.BadHttpRequestException;

namespace ServiceTimer.Host;

/// <summary>
/// HTTPS for phones, TVs and remotes. It only passes JSON below /api/ to the
/// host, which decides what each session may do.
/// </summary>
internal sealed class KioskListener : IAsyncDisposable
{
    /// <summary>Phones paired with the older app saved port 443. 0 is any free port.</summary>
    public static readonly IReadOnlyList<int> PreferredPorts = [443, 8443, 0];

    private const int MaxBody = 64 * 1024;
    private const int MaxConnections = 200, MaxPerDevice = 32;
    private static readonly string[] ForwardedHeaders = ["content-type", "cookie", "origin", "authorization", "accept-language"];
    private static readonly string[] ReturnedHeaders = ["Cache-Control", "Set-Cookie", "Retry-After"];

    private readonly WebApplication app;
    public int Port { get; }

    private KioskListener(WebApplication app)
    {
        this.app = app;
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.First();
        Port = BindingAddress.Parse(address).Port;
    }

    /// <summary>Null when no port can be opened. The kiosk screen still works then.</summary>
    public static async Task<KioskListener?> StartAsync(INetworkDispatch host, X509Certificate2 certificate, IReadOnlyList<int> ports)
    {
        foreach (var port in ports)
        {
            var app = Build(host, certificate, port);
            try
            {
                await app.StartAsync();
                var listener = new KioskListener(app);
                AppLog.Write("Listening for controllers on port " + listener.Port);
                return listener;
            }
            catch (Exception error) when (error is IOException or SocketException)
            {
                AppLog.Write($"Port {port} is not available", error);
                await app.DisposeAsync();
            }
        }
        return null;
    }

    private static WebApplication Build(INetworkDispatch host, X509Certificate2 certificate, int port)
    {
        var open = new ConcurrentDictionary<IPAddress, int>();
        // The empty builder ignores environment variables and settings files,
        // so nothing outside this method can add an address or turn TLS off.
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.WebHost.UseKestrelCore().UseKestrelHttpsConfiguration().ConfigureKestrel(options =>
        {
            options.AddServerHeader = false;
            options.Limits.MaxRequestBodySize = MaxBody;
            options.Limits.MaxRequestHeadersTotalSize = 16 * 1024;
            options.Limits.MaxConcurrentConnections = MaxConnections;
            options.Limits.RequestHeadersTimeout = TimeSpan.FromSeconds(10);
            options.ListenAnyIP(port, listen =>
            {
                listen.Protocols = HttpProtocols.Http1;
                // One device must not be able to use every connection.
                listen.Use(next => async connection =>
                {
                    var device = (connection.RemoteEndPoint as IPEndPoint)?.Address ?? IPAddress.None;
                    try
                    {
                        if (open.AddOrUpdate(device, 1, (_, count) => count + 1) <= MaxPerDevice) await next(connection);
                    }
                    finally
                    {
                        // Drop the entry with its last connection.
                        if (open.AddOrUpdate(device, 0, (_, count) => count - 1) == 0) open.TryRemove(KeyValuePair.Create(device, 0));
                    }
                });
                listen.UseHttps(new HttpsConnectionAdapterOptions
                {
                    ServerCertificate = certificate,
                    SslProtocols = SslProtocols.Tls12 | SslProtocols.Tls13,
                    HandshakeTimeout = TimeSpan.FromSeconds(10),
                });
            });
        });
        var app = builder.Build();
        app.Run(context => HandleAsync(context, host));
        return app;
    }

    private static async Task HandleAsync(HttpContext context, INetworkDispatch host)
    {
        try
        {
            var request = await ReadAsync(context.Request);
            var result = Json.ParseObject(await host.DispatchAsync(request.ToJsonString()));
            var headers = result.Child("headers");
            foreach (var name in ReturnedHeaders)
            {
                if (headers.Text(name) is { } value) context.Response.Headers[name] = value;
            }
            await WriteAsync(context, (int)(result.Number("status") ?? 502), result.Child("body") ?? Error("Invalid host response."));
        }
        catch (KioskException error)
        {
            await WriteAsync(context, error.Status, Error(error.Message));
        }
        catch (BadHttpRequestException error)
        {
            await WriteAsync(context, error.StatusCode, Error("Invalid request."));
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            AppLog.Write("A network request failed", error);
            await WriteAsync(context, 502, Error("Could not complete the kiosk request."));
        }
    }

    private static async Task<JsonObject> ReadAsync(HttpRequest request)
    {
        var path = request.Path.Value ?? "";
        if (!path.StartsWith("/api/", StringComparison.Ordinal)) throw new KioskException(404, "Unknown kiosk route.");
        if (request.Method is not ("GET" or "POST" or "DELETE")) throw new KioskException(405, "Method not allowed.");

        var headers = new JsonObject();
        foreach (var name in ForwardedHeaders)
        {
            var values = request.Headers[name];
            if (values.Count > 1) throw new KioskException(400, "Invalid request headers.");
            if (values.Count == 1) headers[name] = values[0];
        }

        JsonObject? body = null;
        using var reader = new StreamReader(request.Body, new UTF8Encoding(false, throwOnInvalidBytes: false));
        var text = await reader.ReadToEndAsync(request.HttpContext.RequestAborted);
        if (text.Length > 0) body = Json.ParseObject(text) ?? throw new KioskException(400, "Invalid JSON.");

        // The address of the socket itself. Forwarding headers are ignored.
        var peer = request.HttpContext.Connection.RemoteIpAddress;
        if (peer?.IsIPv4MappedToIPv6 == true) peer = peer.MapToIPv4();
        return new JsonObject
        {
            ["method"] = request.Method,
            ["path"] = path,
            ["headers"] = headers,
            ["body"] = body,
            ["peer"] = peer?.ToString() ?? "unknown",
            ["query"] = new JsonObject(request.Query.Select(item => KeyValuePair.Create(item.Key, (JsonNode?)(item.Value.FirstOrDefault() ?? "")))),
        };
    }

    private static JsonObject Error(string message) => new() { ["error"] = message };

    private static async Task WriteAsync(HttpContext context, int status, JsonObject body)
    {
        if (context.Response.HasStarted) return;
        var data = Encoding.UTF8.GetBytes(body.ToJsonString());
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/json";
        context.Response.ContentLength = data.Length;
        await context.Response.Body.WriteAsync(data, context.RequestAborted);
    }

    public ValueTask DisposeAsync() => app.DisposeAsync();
}

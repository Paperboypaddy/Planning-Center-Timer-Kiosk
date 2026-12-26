using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Host;

/// <summary>A separate client for the supported ProPresenter actions. No
/// Planning Center headers, caller-provided URLs or response data cross it.</summary>
internal sealed class PresenterOutput(HttpMessageHandler? handler = null) : IDisposable
{
    private readonly HttpClient client = new(handler ?? new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        UseProxy = false,
        ActivityHeadersPropagator = null,
        PooledConnectionLifetime = TimeSpan.Zero,
    }) { Timeout = TimeSpan.FromSeconds(2) };

    private static HttpRequestMessage? Request(string raw)
    {
        var args = Json.ParseObject(raw);
        var address = args.Text("address");
        if (!IPAddress.TryParse(address, out var ip) || ip.ToString() != address ||
            ip.GetAddressBytes() is not ([10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _]) ||
            args?["port"] is not JsonValue value || !value.TryGetValue<int>(out var port) || port is < 1 or > 65535) return null;

        var path = args.Text("path");
        var body = args.Text("body");
        var method = args.Text("method") switch
        {
            "GET" when body == "" && path?.Split('/') is ["", "v1", "macro", var macro, "trigger"] &&
                PresenterCues.ValidId(macro) => HttpMethod.Get,
            "GET" when body == "" && path?.Split('/') is ["", "v1", "timer", var timer, "start" or "stop"] &&
                PresenterCues.ValidId(timer) => HttpMethod.Get,
            "PUT" when path == "/v1/stage/message" && !string.IsNullOrWhiteSpace(body) &&
                !body.Contains('\0') && body.EnumerateRunes().Count() <= 180 => HttpMethod.Put,
            "DELETE" when path == "/v1/stage/message" && body == "" => HttpMethod.Delete,
            _ => null,
        };
        if (method == null) return null;
        var message = new HttpRequestMessage(method, $"http://{ip}:{port}{path}");
        if (method == HttpMethod.Put) message.Content = new StringContent(body!, Encoding.UTF8, "text/plain");
        return message;
    }

    public async Task<bool> SendAsync(string raw)
    {
        using var request = Request(raw);
        if (request == null) return false;
        using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        return response.IsSuccessStatusCode;
    }

    public void Dispose() => client.Dispose();
}

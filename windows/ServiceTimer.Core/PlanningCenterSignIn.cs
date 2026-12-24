using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;

namespace ServiceTimer;

/// <summary>
/// Planning Center sign-in with this computer's default browser. The kiosk
/// starts it and exchanges the code; this app only relays the code from the
/// browser back to the kiosk. Codes and tokens are never logged.
/// </summary>
public static partial class PlanningCenterSignIn
{
    public const string ClientId = "fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079";
    public const string Callback = "http://127.0.0.1:3001/api/pco/oauth/callback";
    private const string DonePath = "/api/pco/oauth/done";

    [GeneratedRegex("^[A-Za-z0-9_-]{43}\\z")]
    private static partial Regex Token();

    /// <summary>Opens the browser and returns when Planning Center is connected.</summary>
    public static Task RunAsync(IKioskConnection kiosk, CancellationToken cancel) => RunAsync(kiosk, OpenBrowser, cancel);

    internal static async Task RunAsync(IKioskConnection kiosk, Action<Uri> openBrowser, CancellationToken cancel)
    {
        var start = await kiosk.PostAsync("pco/oauth/start", null, cancel);
        var (url, state) = Validate(start.Text("url"));

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromMinutes(10));
        var code = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        await using var listener = Listen(state, code, finished);
        try { await listener.StartAsync(deadline.Token); }
        catch (Exception error) when (error is IOException or SocketException)
        {
            throw new KioskException(409, "Another sign-in is open on this computer. Close it and try again.", inner: error);
        }

        string? result;
        try
        {
            openBrowser(url);
            result = await code.Task.WaitAsync(deadline.Token);
            // Let the browser load the closing page before the listener stops.
            await Task.WhenAny(finished.Task, Task.Delay(TimeSpan.FromSeconds(2), CancellationToken.None));
        }
        catch (OperationCanceledException) when (!cancel.IsCancellationRequested)
        {
            throw new KioskException(408, "Sign-in timed out. Try again.");
        }
        if (result == null) throw new KioskException(400, "Planning Center sign-in was not completed. Try again.");
        await kiosk.PostAsync("pco/oauth/finish", new JsonObject { ["code"] = result, ["state"] = state }, cancel);
    }

    /// <summary>
    /// Only the exact Planning Center page this app expects may open, so a
    /// tampered kiosk cannot send the person to another site.
    /// </summary>
    internal static (Uri Url, string State) Validate(string? address)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps ||
            url.Host != "api.planningcenteronline.com" || url.Port != 443 || url.AbsolutePath != "/oauth/authorize" ||
            url.UserInfo != "" || url.Fragment != "")
        {
            throw new KioskException(502, "Invalid Planning Center sign-in URL.");
        }
        var query = UrlQuery.Parse(url.Query);
        var expected = new Dictionary<string, string>
        {
            ["client_id"] = ClientId,
            ["redirect_uri"] = Callback,
            ["response_type"] = "code",
            ["scope"] = "services",
            ["code_challenge_method"] = "S256",
        };
        var state = query.Single("state");
        var challenge = query.Single("code_challenge");
        if (query.Count != expected.Count + 2 || expected.Any(item => query.Single(item.Key) != item.Value) ||
            state == null || !Token().IsMatch(state) || challenge == null || !Token().IsMatch(challenge))
        {
            throw new KioskException(502, "Invalid Planning Center sign-in parameters.");
        }
        return (url, state);
    }

    /// <summary>The code, "" for a refusal in the browser, or null for anything unexpected.</summary>
    internal static string? ReadCallback(string method, string path, string query, string state)
    {
        if (method != "GET" || path != new Uri(Callback).AbsolutePath) return null;
        var values = UrlQuery.Parse(query);
        if (values.Single("state") != state) return null;
        if (values.Single("error") != null) return "";
        return values.Single("code") is { Length: > 0 and <= 2048 } code ? code : null;
    }

    private static WebApplication Listen(string state, TaskCompletionSource<string?> code, TaskCompletionSource finished)
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.WebHost.UseKestrelCore().ConfigureKestrel(options =>
        {
            options.AddServerHeader = false;
            options.Limits.MaxRequestBodySize = 0;
            options.Listen(IPAddress.Loopback, 3001, listen => listen.Protocols = HttpProtocols.Http1);
        });
        var app = builder.Build();
        app.Run(async context =>
        {
            var headers = context.Response.Headers;
            headers.CacheControl = "no-store";
            headers["Referrer-Policy"] = "no-referrer";
            headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'";
            var request = context.Request;
            if (request.Host.Value == "127.0.0.1:3001" && request.Path == DonePath && code.Task.IsCompleted)
            {
                await PageAsync(context, 200, code.Task.Result == null
                    ? ("Sign-in was cancelled", "You can close this tab and try again in Service Timer.")
                    : ("Signed in", "You can close this tab and return to Service Timer."));
                finished.TrySetResult();
                return;
            }
            var result = request.Host.Value == "127.0.0.1:3001"
                ? ReadCallback(request.Method, request.Path.Value ?? "", request.QueryString.Value ?? "", state) : null;
            if (result == null || !code.TrySetResult(result == "" ? null : result))
            {
                await PageAsync(context, 400, ("This sign-in is not valid", "Start again in Service Timer."));
                return;
            }
            // Moves the code out of the address bar and the browser history.
            context.Response.StatusCode = 303;
            headers.Location = DonePath;
        });
        return app;
    }

    private static Task PageAsync(HttpContext context, int status, (string Title, string Text) page)
    {
        context.Response.StatusCode = status;
        context.Response.ContentType = "text/html; charset=utf-8";
        return context.Response.WriteAsync(
            $$"""
            <!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
            <title>{{page.Title}} · Service Timer</title>
            <style>:root{color-scheme:light dark}body{font:16px/1.5 "Segoe UI",system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center}h1{font-size:28px;margin:0}</style>
            <h1>{{page.Title}}</h1><p>{{page.Text}}</p></html>
            """, Encoding.UTF8);
    }

    private static void OpenBrowser(Uri url)
    {
#if QA
        if (AppData.SyntheticPlanningCenter)
        {
            // Test builds with sample plans answer as the browser would.
            var state = UrlQuery.Parse(url.Query).Single("state");
            _ = Task.Run(async () =>
            {
                using var browser = new HttpClient();
                await browser.GetAsync($"{Callback}?code=fixture-code&state={state}");
            });
            return;
        }
#endif
        Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true })?.Dispose();
    }
}

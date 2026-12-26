using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Server.Kestrel.Core;
using ServiceTimer.Remote;

namespace ServiceTimer;

/// <summary>
/// Planning Center sign-in with this computer's default browser. A kiosk starts
/// it and exchanges the code; this app only relays the code from the browser
/// back to the kiosk. Codes and tokens are never logged. The rules are in
/// docs/ACCOUNTS.md.
/// </summary>
public static class PlanningCenterSignIn
{
    public const string ClientId = "fffbf6568b9cac11b5d9dbc3fc725cef7c1fa1ba87768375da62c739728bf079";
    public const string Callback = "http://127.0.0.1:3001/api/pco/oauth/callback";
    /// <summary>Lets a kiosk read plans.</summary>
    internal const string ConnectScope = "openid services";
    /// <summary>Says only who somebody is.</summary>
    internal const string PersonScope = "openid";
    private const string DonePath = "/api/pco/oauth/done";

    /// <summary>Connects a kiosk to Planning Center.</summary>
    public static Task RunAsync(IKioskConnection kiosk, CancellationToken cancel) => RunAsync(kiosk, OpenBrowser, cancel);

    internal static async Task RunAsync(IKioskConnection kiosk, Action<Uri> openBrowser, CancellationToken cancel)
    {
        var start = await kiosk.PostAsync("pco/oauth/start", null, cancel);
        var (url, state) = Validate(start.Text("url"), ConnectScope);
        var code = await AskBrowserAsync(url, state, openBrowser, cancel);
        await kiosk.PostAsync("pco/oauth/finish", new JsonObject { ["code"] = code, ["state"] = state }, cancel);
    }

    /// <summary>Signs a person in to a kiosk of their church.</summary>
    public static Task SignInAsync(RemoteConnection kiosk, CancellationToken cancel) => SignInAsync(kiosk, kiosk.Id, OpenBrowser, cancel);

    /// <param name="id">The certificate id that this app pinned for the kiosk.</param>
    internal static async Task SignInAsync(IKioskConnection kiosk, string id, Action<Uri> openBrowser, CancellationToken cancel)
    {
        var start = await kiosk.PostAsync("auth/planning-center/start", null, cancel);
        var (url, state) = Validate(start.Text("url"), PersonScope);
        // Otherwise a device in between could pass on another kiosk's sign-in
        // and use the code to enter that kiosk.
        if (start.Text("binding") is not { } binding || !SignInTokens.IsToken(binding) || state != SignInTokens.Challenge($"{binding}.{id}"))
        {
            throw new KioskException(502, Strings.WrongKiosk);
        }
        var code = await AskBrowserAsync(url, state, openBrowser, cancel);
        await kiosk.PostAsync("auth/planning-center/finish", new JsonObject { ["code"] = code, ["state"] = state }, cancel);
    }

    /// <summary>Opens the page and waits for the code that Planning Center sends back.</summary>
    internal static async Task<string> AskBrowserAsync(Uri url, string state, Action<Uri> openBrowser, CancellationToken cancel)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromMinutes(10));
        var code = new TaskCompletionSource<string?>(TaskCreationOptions.RunContinuationsAsynchronously);
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

        await using var listener = Listen(state, code, finished);
        try { await listener.StartAsync(deadline.Token); }
        catch (Exception error) when (error is IOException or SocketException)
        {
            throw new KioskException(409, Strings.AnotherSignIn, inner: error);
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
            throw new KioskException(408, Strings.Timeout);
        }
        return result ?? throw new KioskException(400, Strings.SignInIncomplete);
    }

    internal static Uri Address(string scope, string state, string nonce, string challenge) => new(
        "https://api.planningcenteronline.com/oauth/authorize?" + string.Join('&', new Dictionary<string, string>
        {
            ["client_id"] = ClientId,
            ["redirect_uri"] = Callback,
            ["response_type"] = "code",
            ["scope"] = scope,
            ["state"] = state,
            ["nonce"] = nonce,
            ["code_challenge"] = challenge,
            ["code_challenge_method"] = "S256",
        }.Select(item => item.Key + "=" + Uri.EscapeDataString(item.Value))));

    /// <summary>
    /// Only the exact Planning Center page this app expects may open, so a
    /// tampered kiosk cannot send the person to another site.
    /// </summary>
    internal static (Uri Url, string State) Validate(string? address, string scope)
    {
        if (!Uri.TryCreate(address, UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps ||
            url.Host != "api.planningcenteronline.com" || url.Port != 443 || url.AbsolutePath != "/oauth/authorize" ||
            url.UserInfo != "" || url.Fragment != "")
        {
            throw new KioskException(502, Strings.InvalidUrl);
        }
        var query = UrlQuery.Parse(url.Query);
        var expected = new Dictionary<string, string>
        {
            ["client_id"] = ClientId,
            ["redirect_uri"] = Callback,
            ["response_type"] = "code",
            ["scope"] = scope,
            ["code_challenge_method"] = "S256",
        };
        string[] tokens = ["state", "nonce", "code_challenge"];
        if (query.Count != expected.Count + tokens.Length || expected.Any(item => query.Single(item.Key) != item.Value) ||
            !tokens.All(name => SignInTokens.IsToken(query.Single(name))))
        {
            throw new KioskException(502, Strings.InvalidParameters);
        }
        return (url, query.Single("state")!);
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
        // Kestrel callbacks may run on threads with a different UI culture.
        var cancelled = BrowserPage(Strings.Cancelled, Strings.CloseAndRetry);
        var success = BrowserPage(Strings.SignedIn, Strings.CloseAndReturn);
        var invalid = BrowserPage(Strings.InvalidSignIn, Strings.StartAgain);
        app.Run(async context =>
        {
            var headers = context.Response.Headers;
            headers.CacheControl = "no-store";
            headers["Referrer-Policy"] = "no-referrer";
            headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'";
            var request = context.Request;
            if (request.Host.Value == "127.0.0.1:3001" && request.Path == DonePath && code.Task.IsCompleted)
            {
                await PageAsync(context, 200, code.Task.Result == null ? cancelled : success);
                finished.TrySetResult();
                return;
            }
            var result = request.Host.Value == "127.0.0.1:3001"
                ? ReadCallback(request.Method, request.Path.Value ?? "", request.QueryString.Value ?? "", state) : null;
            if (result == null || !code.TrySetResult(result == "" ? null : result))
            {
                await PageAsync(context, 400, invalid);
                return;
            }
            // Moves the code out of the address bar and the browser history.
            context.Response.StatusCode = 303;
            headers.Location = DonePath;
        });
        return app;
    }

    private static Task PageAsync(HttpContext context, int status, string page)
    {
        context.Response.StatusCode = status;
        context.Response.ContentType = "text/html; charset=utf-8";
        return context.Response.WriteAsync(page, Encoding.UTF8);
    }

    private static string BrowserPage(string title, string text) =>
            $$"""
            <!doctype html><html lang="{{Strings.Language}}"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
            <title>{{WebUtility.HtmlEncode(title)}} · Service Timer</title>
            <style>:root{color-scheme:light dark}body{font:16px/1.5 "Segoe UI",system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;text-align:center}h1{font-size:28px;margin:0}</style>
            <h1>{{WebUtility.HtmlEncode(title)}}</h1><p>{{WebUtility.HtmlEncode(text)}}</p></html>
            """;

    internal static void OpenBrowser(Uri url)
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

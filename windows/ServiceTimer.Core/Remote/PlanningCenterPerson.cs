using System.Net;
using System.Text;
using System.Text.Json.Nodes;

namespace ServiceTimer.Remote;

/// <summary>
/// Who uses this app and their church. This is for display and for choosing how
/// to sign in to a kiosk. Every kiosk checks the account for itself.
/// </summary>
public sealed record PlanningCenterPerson(string Id, string Name, string OrganizationId, string? Organization)
{
    private const string Issuer = "https://api.planningcenteronline.com";

    public string Church => Organization ?? "Planning Center";

    /// <summary>Signs in with the default browser. No token is kept.</summary>
    public static Task<PlanningCenterPerson> SignInAsync(CancellationToken cancel) =>
        SignInAsync(Network(), PlanningCenterSignIn.OpenBrowser, cancel);

    internal static async Task<PlanningCenterPerson> SignInAsync(HttpMessageHandler network, Action<Uri> openBrowser, CancellationToken cancel)
    {
        using var https = new HttpClient(network) { Timeout = TimeSpan.FromSeconds(25), MaxResponseContentBufferSize = 64 * 1024 };
        var state = SignInTokens.Random();
        var verifier = SignInTokens.Random();
        var nonce = SignInTokens.Nonce(verifier);
        var url = PlanningCenterSignIn.Address(PlanningCenterSignIn.PersonScope, state, nonce, SignInTokens.Challenge(verifier));
        var code = await PlanningCenterSignIn.AskBrowserAsync(url, state, openBrowser, cancel);

        JsonObject? answer = null;
        try
        {
            answer = await PostAsync(https, "token", new()
            {
                ["client_id"] = PlanningCenterSignIn.ClientId,
                ["grant_type"] = "authorization_code",
                ["redirect_uri"] = PlanningCenterSignIn.Callback,
                ["code"] = code,
                ["code_verifier"] = verifier,
            }, cancel);
            return Read(answer.Text("id_token"), nonce, DateTimeOffset.UtcNow)
                ?? throw new KioskException(502, "Planning Center did not say who signed in. Try again.");
        }
        finally
        {
            // Only the name was needed, so the sign-in must not stay valid.
            if ((answer.Text("refresh_token") ?? answer.Text("access_token")) is { } token) await RevokeAsync(https, token);
        }
    }

    /// <summary>
    /// Null unless the token was made for this app and this sign-in. It comes
    /// straight from Planning Center over HTTPS, so its signature needs no
    /// separate check (OpenID Connect Core 3.1.3.7).
    /// </summary>
    internal static PlanningCenterPerson? Read(string? token, string nonce, DateTimeOffset now)
    {
        if (token == null || token.Length > 8192 || token.Split('.') is not [_, var body, _]) return null;
        JsonObject? claims;
        try { claims = Json.ParseObject(new UTF8Encoding(false, true).GetString(System.Buffers.Text.Base64Url.DecodeFromChars(body))); }
        catch (Exception error) when (error is FormatException or ArgumentException) { return null; }

        if (claims.Text("iss") != Issuer || claims.Text("aud") != PlanningCenterSignIn.ClientId || claims.Text("nonce") != nonce) return null;
        // Ten minutes of slack for a computer whose clock is off, as on the kiosk.
        if (claims.Number("exp") is not { } expires || expires <= now.ToUnixTimeSeconds() - 600) return null;
        if (Identifier(claims, "sub") is not { } id || Identifier(claims, "organization_id") is not { } organization) return null;
        return new PlanningCenterPerson(id, Short(claims.Text("name"), 80) ?? "Planning Center user", organization, Short(claims.Text("organization_name"), 120));
    }

    // Planning Center sends some ids as numbers and others as text.
    private static string? Identifier(JsonObject? claims, string name)
    {
        var text = claims.Text(name) ?? (claims.Number(name) is { } number ? number.ToString(System.Globalization.CultureInfo.InvariantCulture) : null);
        return text is { Length: > 0 and <= 20 } && text.All(char.IsAsciiDigit) ? text : null;
    }

    private static string? Short(string? text, int length) =>
        text?.Trim() is { Length: > 0 } value ? value[..Math.Min(length, value.Length)] : null;

    private static async Task<JsonObject> PostAsync(HttpClient https, string action, Dictionary<string, string> values, CancellationToken cancel)
    {
        try
        {
            using var response = await https.PostAsync(new Uri($"{Issuer}/oauth/{action}"), new FormUrlEncodedContent(values), cancel);
            if (response.StatusCode != HttpStatusCode.OK) throw new KioskException(502, "Planning Center did not accept this sign-in. Try again.");
            return Json.ParseObject(await response.Content.ReadAsStringAsync(cancel)) ?? [];
        }
        catch (Exception error) when (error is HttpRequestException || (error is OperationCanceledException && !cancel.IsCancellationRequested))
        {
            throw new KioskException(0, "Could not reach Planning Center. Check the internet connection and try again.", inner: error);
        }
    }

    private static async Task RevokeAsync(HttpClient https, string token)
    {
        try { await PostAsync(https, "revoke", new() { ["client_id"] = PlanningCenterSignIn.ClientId, ["token"] = token }, CancellationToken.None); }
        catch (KioskException error) { AppLog.Write("A Planning Center sign-in could not be ended early", error); }
    }

    private static HttpMessageHandler Network()
    {
#if QA
        if (AppData.SyntheticPlanningCenter) return new SampleSignInServer();
#endif
        return new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false, ConnectTimeout = TimeSpan.FromSeconds(20) };
    }

#if QA
    /// <summary>Test builds only. Answers like tv-host/qa-pco.js and never uses the network.</summary>
    private sealed class SampleSignInServer : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancel)
        {
            var form = UrlQuery.Parse(await request.Content!.ReadAsStringAsync(cancel));
            var answer = new JsonObject();
            if (form.Single("code") == "fixture-code")
            {
                var claims = new JsonObject
                {
                    ["iss"] = Issuer, ["aud"] = PlanningCenterSignIn.ClientId, ["sub"] = "501", ["name"] = "Sam Example", ["organization_id"] = 77,
                    ["organization_name"] = "Synthetic church", ["nonce"] = SignInTokens.Nonce(form.Single("code_verifier")!),
                    ["exp"] = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 3600,
                };
                answer["access_token"] = "fixture-access";
                answer["id_token"] = "e30." + System.Buffers.Text.Base64Url.EncodeToString(Encoding.UTF8.GetBytes(claims.ToJsonString())) + ".signature";
            }
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(answer.ToJsonString()) };
        }
    }
#endif
}

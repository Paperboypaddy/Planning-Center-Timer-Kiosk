using System.Globalization;
using System.Net;
using ServiceTimer.Remote;

namespace ServiceTimer.Tests;

internal sealed class TestLanguage : IDisposable
{
    private readonly CultureInfo previous = CultureInfo.CurrentUICulture;
    public TestLanguage(string language) => CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo(language);
    public void Dispose() => CultureInfo.CurrentUICulture = previous;
}

public class LocalizationTests
{
    [Theory]
    [InlineData("en-US", "en", "Timer")]
    [InlineData("fr-FR", "en", "Timer")]
    [InlineData("es-ES", "es", "Temporizador")]
    [InlineData("es-MX", "es", "Temporizador")]
    public void Uses_the_UI_language_with_English_fallback(string culture, string language, string title)
    {
        using var locale = new TestLanguage(culture);
        Assert.Equal(language, Strings.Language);
        Assert.Equal(title, Strings.Timer);
    }

    [Fact]
    public void Timer_translates_labels_without_changing_operator_text_or_commands()
    {
        using var locale = new TestLanguage("es-MX");
        var data = Json.ParseObject("""
            {"revision":"v2","index":0,"timingMode":"duration","items":[{"title":"Next"},{"seconds":30}],
             "cue":{"text":"Start"},"lastAction":{"actor":{"username":"This kiosk"},"at":1000},
             "variance":{"varianceMs":60000,"predictedFinishAt":120000}}
            """)!;
        var timer = new TimerState(data);
        Assert.Equal("Next", timer.Title);
        Assert.Equal("Start", timer.Cue);
        Assert.Equal("Elemento sin título", timer.Items[1].Title);
        Assert.Equal("Duración completa", timer.Mode.Label);
        Assert.Equal("duration", timer.Mode.Mode);
        Assert.Equal("En pausa · Tiempo excedido", timer.PhaseFor(-1));
        Assert.StartsWith("01:00 de retraso", timer.VarianceText(0));
        Assert.StartsWith("Último cambio de This kiosk", timer.LastChange);
        data["lastAction"]!["actor"]!["local"] = true;
        Assert.StartsWith("Último cambio de este quiosco", timer.LastChange);
        Assert.Equal("start", timer.Command("start").Text("action"));
        Assert.Equal("Iniciar sesión en {0} & A", Strings.SignInTo("{0} & A"));
    }

    [Fact]
    public void Older_hosts_fall_back_to_the_original_error_and_status_codes_never_change()
    {
        var body = Json.ParseObject("""{"error":"Try again","code":"conflict"}""")!;
        using (new TestLanguage("es-AR"))
        {
            Assert.Equal("Try again", KioskException.From(409, body).Message);
            body["localizedError"] = "Vuelve a intentarlo";
            var error = KioskException.From(409, body);
            Assert.Equal("Vuelve a intentarlo", error.Message);
            Assert.Equal(409, error.Status);
            Assert.Equal("conflict", error.Code);
        }
        using (new TestLanguage("en-GB")) Assert.Equal("Try again", KioskException.From(409, body).Message);
    }

    [Fact]
    public async Task A_remote_sends_only_the_supported_language_to_the_listener()
    {
        using var certificate = Certificates.Create();
        await using var server = await Host.KioskListener.StartAsync(new EchoLanguage(), certificate, [0]);
        var address = new Uri($"https://127.0.0.1:{server!.Port}");
        using var remote = new RemoteConnection(PinnedHttps.Identity(certificate.RawData), address);
        using (new TestLanguage("es-AR")) Assert.Equal("es", (await remote.GetAsync("state")).Text("language"));
        using (new TestLanguage("fr-FR")) Assert.Equal("en", (await remote.GetAsync("state")).Text("language"));
    }

    private sealed class EchoLanguage : Host.INetworkDispatch
    {
        public Task<string> DispatchAsync(string request)
        {
            var language = Json.ParseObject(request).Child("headers").Text("accept-language");
            var body = new System.Text.Json.Nodes.JsonObject { ["language"] = language };
            return Task.FromResult(new System.Text.Json.Nodes.JsonObject { ["status"] = 200, ["body"] = body }.ToJsonString());
        }
    }

    [Fact]
    public async Task The_browser_callback_uses_the_language_of_the_window_that_started_it()
    {
        using var locale = new TestLanguage("es-MX");
        using var browser = new HttpClient();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        Task<string>? page = null;
        var code = await PlanningCenterSignIn.AskBrowserAsync(new Uri("https://example.invalid"), "fixture",
            _ => page = browser.GetStringAsync(PlanningCenterSignIn.Callback + "?code=abc&state=fixture", timeout.Token), timeout.Token);
        Assert.Equal("abc", code);
        var html = WebUtility.HtmlDecode(await page!);
        Assert.Contains("<html lang=\"es\">", html);
        Assert.Contains("<h1>Sesión iniciada</h1>", html);
        Assert.DoesNotContain("abc", html);
    }
}

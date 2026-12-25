namespace ServiceTimer.Tests;

public class SignInTests
{
    private const string State = "sssssssssssssssssssssssssssssssssssssssssss";
    private const string Challenge = "ccccccccccccccccccccccccccccccccccccccccccc";
    private const string Nonce = "nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn";
    private static readonly string Good = "https://api.planningcenteronline.com/oauth/authorize?client_id=" + PlanningCenterSignIn.ClientId +
        "&redirect_uri=" + Uri.EscapeDataString(PlanningCenterSignIn.Callback) + "&response_type=code&scope=openid%20services&state=" + State +
        "&nonce=" + Nonce + "&code_challenge=" + Challenge + "&code_challenge_method=S256";

    [Fact]
    public void The_expected_address_is_accepted()
    {
        Assert.Equal(State, PlanningCenterSignIn.Validate(Good, "openid services").State);
        Assert.Equal(State, PlanningCenterSignIn.Validate(PlanningCenterSignIn.Address("openid", State, Nonce, Challenge).AbsoluteUri, "openid").State);
    }

    [Fact]
    public void Each_sign_in_accepts_only_its_own_scope()
    {
        var person = Good.Replace("openid%20services", "openid");
        Assert.Equal(State, PlanningCenterSignIn.Validate(person, "openid").State);
        Assert.Throws<KioskException>(() => PlanningCenterSignIn.Validate(person, "openid services"));
        Assert.Throws<KioskException>(() => PlanningCenterSignIn.Validate(Good, "openid"));
    }

    public static TheoryData<string> BadAddresses => new(
        Good.Replace("https:", "http:"),
        Good.Replace("api.planningcenteronline.com", "example.com"),
        Good.Replace("api.planningcenteronline.com", "api.planningcenteronline.com:8443"),
        Good.Replace("https://", "https://user@"),
        Good.Replace("/oauth/authorize", "/oauth/other"),
        Good.Replace("client_id=f", "client_id=a"),
        Good.Replace("127.0.0.1", "127.0.0.2"),
        Good.Replace("scope=openid%20services", "scope=services"),
        Good.Replace("scope=openid%20services", "scope=openid%20services%20people"),
        Good.Replace("&nonce=" + Nonce, ""),
        Good.Replace(Nonce, "short"),
        Good.Replace("=S256", "=plain"),
        Good.Replace("response_type=code", "response_type=token"),
        Good.Replace(State, "short"),
        Good + "&state=" + State,
        Good + "&extra=1",
        Good + "#x",
        "");

    [Theory]
    [MemberData(nameof(BadAddresses))]
    public void Any_difference_is_refused(string address) =>
        Assert.Equal(502, Assert.Throws<KioskException>(() => PlanningCenterSignIn.Validate(address, "openid services")).Status);

    [Theory]
    [InlineData("GET", "?code=abc&state=" + State, "abc")]
    [InlineData("GET", "?error=access_denied&state=" + State, "")]
    [InlineData("GET", "?code=abc&state=" + Challenge, null)]
    [InlineData("GET", "?code=abc", null)]
    [InlineData("GET", "?code=abc&code=def&state=" + State, null)]
    [InlineData("GET", "?code=&state=" + State, null)]
    [InlineData("GET", "?code=abc&state=" + State + "&state=" + State, null)]
    [InlineData("POST", "?code=abc&state=" + State, null)]
    public void Only_the_matching_callback_is_read(string method, string query, string? expected) =>
        Assert.Equal(expected, PlanningCenterSignIn.ReadCallback(method, "/api/pco/oauth/callback", query, State));

    [Fact]
    public async Task A_wrong_state_leaves_the_sign_in_waiting_and_a_refusal_ends_it()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        await Remote.KioskAccounts.CreateAdministratorAsync(kiosk.Host.Local, "owner", TestKiosk.Password);
        var answered = new TaskCompletionSource<System.Net.HttpStatusCode>();
        var error = await Assert.ThrowsAsync<KioskException>(() => PlanningCenterSignIn.RunAsync(kiosk.Host.Local, url => _ = Task.Run(async () =>
        {
            using var browser = new HttpClient();
            answered.SetResult((await browser.GetAsync(PlanningCenterSignIn.Callback + "?code=synthetic-code&state=" + State)).StatusCode);
            var state = UrlQuery.Parse(url.Query).Single("state");
            await browser.GetAsync(PlanningCenterSignIn.Callback + "?error=access_denied&state=" + state);
        }), CancellationToken.None));
        Assert.Equal(System.Net.HttpStatusCode.BadRequest, await answered.Task);
        Assert.Equal(400, error.Status);
        Assert.DoesNotContain("/oauth/token", kiosk.PlanningCenter.Paths);
        Assert.False((await Plans.StatusAsync(kiosk.Host.Local)).Connected);
    }

    [Fact]
    public async Task Cancelling_frees_the_callback_port()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        await Remote.KioskAccounts.CreateAdministratorAsync(kiosk.Host.Local, "owner", TestKiosk.Password);
        using var cancel = new CancellationTokenSource();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => PlanningCenterSignIn.RunAsync(kiosk.Host.Local, _ => cancel.Cancel(), cancel.Token));
        await PlanningCenterSignIn.RunAsync(kiosk.Host.Local, TestKiosk.Browser, CancellationToken.None);
        Assert.True((await Plans.StatusAsync(kiosk.Host.Local)).Connected);
    }
}

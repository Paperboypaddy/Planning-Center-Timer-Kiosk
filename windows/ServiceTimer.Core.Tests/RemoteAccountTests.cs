using System.Text.Json.Nodes;
using ServiceTimer.Remote;

namespace ServiceTimer.Tests;

public class RemoteAccountTests
{
    private const string Nonce = "nnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnnn";
    private static readonly PlanningCenterPerson Sam = new("501", "Sam Example", "77", "Synthetic church");

    [Fact]
    public async Task The_app_learns_who_signed_in_and_ends_the_sign_in()
    {
        using var network = new FakePlanningCenter();
        Uri? opened = null;
        var person = await PlanningCenterPerson.SignInAsync(network, url => { opened = url; TestKiosk.Browser(url); }, CancellationToken.None);
        Assert.Equal(Sam, person);
        Assert.Equal(["/oauth/token", "/oauth/revoke"], network.Paths);
        PlanningCenterSignIn.Validate(opened!.AbsoluteUri, "openid");
    }

    [Fact]
    public async Task An_answer_for_another_sign_in_is_refused_and_still_ended()
    {
        using var network = new FakePlanningCenter { Person = claims => claims["nonce"] = Nonce };
        var error = await Assert.ThrowsAsync<KioskException>(() => PlanningCenterPerson.SignInAsync(network, TestKiosk.Browser, CancellationToken.None));
        Assert.Equal(502, error.Status);
        Assert.Equal("/oauth/revoke", network.Paths.Last());
    }

    public static TheoryData<string, string?> BadClaims => new()
    {
        { "iss", "\"https://example.com\"" }, { "aud", "\"another-app\"" }, { "aud", "[\"another-app\"]" }, { "nonce", "\"other\"" }, { "nonce", null },
        { "exp", "1" }, { "exp", null }, { "exp", "\"soon\"" }, { "sub", null }, { "sub", "\"\"" }, { "sub", "\"5a\"" }, { "sub", "{}" }, { "sub", "1.5" },
        { "organization_id", null }, { "organization_id", "\"\"" }, { "organization_id", "-7" }, { "organization_id", "\"123456789012345678901\"" },
    };

    [Theory]
    [MemberData(nameof(BadClaims))]
    public void A_token_with_a_wrong_claim_is_refused(string name, string? value) => Assert.Null(PlanningCenterPerson.Read(
        FakePlanningCenter.IdToken(Nonce, claims => claims[name] = value == null ? null : JsonNode.Parse(value)), Nonce, DateTimeOffset.UtcNow));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("a.b")]
    [InlineData("a.!!.c")]
    [InlineData("a.bm90IGpzb24.c")]
    public void Text_that_is_no_token_is_refused(string? token) => Assert.Null(PlanningCenterPerson.Read(token, Nonce, DateTimeOffset.UtcNow));

    [Fact]
    public void A_good_token_gives_the_name_and_the_church()
    {
        Assert.Equal(Sam, PlanningCenterPerson.Read(FakePlanningCenter.IdToken(Nonce), Nonce, DateTimeOffset.UtcNow));
        var other = PlanningCenterPerson.Read(FakePlanningCenter.IdToken(Nonce, claims =>
        {
            claims["sub"] = 9;
            claims["name"] = " Zoë 東京 ";
            claims["organization_id"] = "12";
            claims.Remove("organization_name");
        }), Nonce, DateTimeOffset.UtcNow);
        Assert.Equal(new PlanningCenterPerson("9", "Zoë 東京", "12", null), other);
        // A little clock difference is normal; an hour is not.
        Assert.NotNull(PlanningCenterPerson.Read(FakePlanningCenter.IdToken(Nonce), Nonce, DateTimeOffset.UtcNow.AddMinutes(65)));
        Assert.Null(PlanningCenterPerson.Read(FakePlanningCenter.IdToken(Nonce), Nonce, DateTimeOffset.UtcNow.AddMinutes(75)));
    }

    [Fact]
    public async Task People_of_the_same_church_sign_in_to_a_kiosk()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        var endpoint = await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk");
        using var remote = new RemoteConnection(endpoint.Id, kiosk.Address);
        Task SignIn() => PlanningCenterSignIn.SignInAsync(remote, remote.Id, TestKiosk.Browser, CancellationToken.None);

        await KioskAccounts.CreateAdministratorAsync(kiosk.Host.Local, "owner", TestKiosk.Password);
        Assert.False((await AuthStatus.LoadAsync(remote)).PlanningCenter);
        Assert.Equal("not_connected", (await Assert.ThrowsAsync<KioskException>(SignIn)).Code);

        await PlanningCenterSignIn.RunAsync(kiosk.Host.Local, TestKiosk.Browser, CancellationToken.None);
        Assert.True((await AuthStatus.LoadAsync(remote)).PlanningCenter);
        await SignIn();
        var connected = await AuthStatus.LoadAsync(remote);
        Assert.Equal((true, "Sam Example", "admin"), (connected.Authenticated, connected.Username, connected.Role));

        kiosk.PlanningCenter.Person = claims => { claims["sub"] = "502"; claims["name"] = "Alex Example"; };
        await SignIn();
        var other = await AuthStatus.LoadAsync(remote);
        Assert.Equal(("Alex Example", "operator"), (other.Username, other.Role));

        remote.Forget();
        kiosk.PlanningCenter.Person = claims => claims["organization_id"] = 88;
        var error = await Assert.ThrowsAsync<KioskException>(SignIn);
        Assert.Equal((403, "other_church"), (error.Status, error.Code));
        Assert.False((await AuthStatus.LoadAsync(remote)).Authenticated);
    }

    [Fact]
    public async Task A_sign_in_passed_on_from_another_kiosk_never_opens_the_browser()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        await kiosk.SetUpAsync();
        using var remote = new RemoteConnection((await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk")).Id, kiosk.Address);
        using var other = Certificates.Create();
        var opened = false;
        var error = await Assert.ThrowsAsync<KioskException>(() => PlanningCenterSignIn.SignInAsync(
            remote, PinnedHttps.Identity(other.RawData), _ => opened = true, CancellationToken.None));
        Assert.Equal(Strings.WrongKiosk, error.Message);
        Assert.False(opened);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("short")]
    public async Task A_sign_in_without_a_binding_is_refused(string? binding)
    {
        var kiosk = new FixedAnswer(new JsonObject
        {
            ["url"] = PlanningCenterSignIn.Address("openid", SignInTokens.Challenge(binding + ".id"), Nonce, Nonce).AbsoluteUri,
            ["binding"] = binding,
        });
        await Assert.ThrowsAsync<KioskException>(() => PlanningCenterSignIn.SignInAsync(kiosk, "id", _ => Assert.Fail("The browser opened."), CancellationToken.None));
    }

    [Fact]
    public void The_first_choice_is_remembered_until_it_is_changed()
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        var account = new RemoteAccount(store);
        Assert.False(account.Chosen);

        account.UseLocalOnly();
        Assert.Equal((true, null), (new RemoteAccount(store).Chosen, new RemoteAccount(store).Person));

        account.Use(Sam);
        Assert.Equal((true, Sam), (new RemoteAccount(store).Chosen, new RemoteAccount(store).Person));
        Assert.DoesNotContain("Sam", File.ReadAllText(folder["remote.account.dat"]));

        account.Clear();
        Assert.False(new RemoteAccount(store).Chosen);
        // An unreadable file asks again instead of failing.
        File.WriteAllText(folder["remote.account.dat"], "damaged");
        Assert.False(new RemoteAccount(store).Chosen);
    }

    [Fact]
    public void Planning_center_is_offered_only_when_both_sides_use_it()
    {
        using var folder = new TemporaryFolder();
        var account = new RemoteAccount(new ProtectedStore(folder.Path));
        account.UseLocalOnly();
        Assert.Equal(SignInWay.KioskAccount, account.WayFor(offered: true, SignInWay.PlanningCenter));

        account.Use(Sam);
        Assert.Equal(SignInWay.KioskAccount, account.WayFor(offered: false, SignInWay.PlanningCenter));
        Assert.Equal(SignInWay.PlanningCenter, account.WayFor(offered: true, null));
        Assert.Equal(SignInWay.PlanningCenter, account.WayFor(offered: true, SignInWay.PlanningCenter));
        Assert.Equal(SignInWay.KioskAccount, account.WayFor(offered: true, SignInWay.KioskAccount));
    }

    [Fact]
    public void Signing_out_of_the_app_ends_only_planning_center_sessions()
    {
        using var folder = new TemporaryFolder();
        var saved = new SavedKiosks(new ProtectedStore(folder.Path));
        var address = new Uri("https://127.0.0.1/");
        string Id(byte fill) => Convert.ToBase64String(Enumerable.Repeat(fill, 32).ToArray());
        saved.Save(new SavedKiosk(Id(1), "Hall", address, "kiosk_session=one") { Way = SignInWay.PlanningCenter });
        saved.Save(new SavedKiosk(Id(2), "Chapel", address, "kiosk_session=two") { Way = SignInWay.KioskAccount });

        Assert.Equal("kiosk_session=one", Assert.Single(saved.ForgetPlanningCenter()).Cookie);
        var again = new SavedKiosks(new ProtectedStore(folder.Path));
        Assert.Equal((null, null), (again.Find(Id(1))!.Cookie, again.Find(Id(1))!.Way));
        Assert.Equal("kiosk_session=two", again.Find(Id(2))!.Cookie);
    }

    private sealed class FixedAnswer(JsonObject answer) : IKioskConnection
    {
        public bool IsLocal => false;
        public Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body = null, CancellationToken cancel = default) => Task.FromResult(answer);
    }
}

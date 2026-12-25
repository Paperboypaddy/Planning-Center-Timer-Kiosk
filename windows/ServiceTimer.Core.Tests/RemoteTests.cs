using System.Net;
using System.Text.Json.Nodes;
using ServiceTimer.Remote;

namespace ServiceTimer.Tests;

public class RemoteTests
{
    [Fact]
    public async Task Pairing_shows_the_same_symbols_and_then_signs_in()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        await kiosk.SetUpAsync();
        var endpoint = await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk");

        var prompt = await Pairing.StartAsync(endpoint);
        // The kiosk refuses until its own screen has shown the symbols.
        Assert.Equal(409, (await Assert.ThrowsAsync<KioskException>(() => Pairing.FinishAsync(prompt, true))).Status);
        await Task.Delay(TimeSpan.FromSeconds(4.2));
        prompt = await Pairing.StartAsync(endpoint);
        Assert.Equal((await kiosk.Host.DisplayAsync()).Symbols, prompt.Symbols);
        Assert.InRange(prompt.SecondsLeft, 20, 30);
        await Pairing.FinishAsync(prompt, true);

        var saves = 0;
        using var remote = new RemoteConnection(endpoint.Id, kiosk.Address);
        remote.Changed += () => saves++;
        await Assert.ThrowsAsync<KioskException>(() => KioskAccounts.SignInAsync(remote, "owner", "wrong-password"));
        Assert.Null(remote.Cookie);
        await KioskAccounts.SignInAsync(remote, "owner", TestKiosk.Password);
        Assert.StartsWith("kiosk_session=", remote.Cookie);
        Assert.Equal("admin", (await AuthStatus.LoadAsync(remote)).Role);
        Assert.Equal(1, saves);

        var signedOut = false;
        using var stale = new RemoteConnection(endpoint.Id, kiosk.Address, "kiosk_session=stale");
        stale.SignedOut += () => signedOut = true;
        await Assert.ThrowsAsync<KioskException>(() => stale.GetAsync("timer"));
        Assert.True(signedOut);
        Assert.Null(stale.Cookie);
    }

    [Fact]
    public async Task A_remote_signs_in_to_planning_center_for_its_kiosk()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        await KioskAccounts.CreateAdministratorAsync(kiosk.Host.Local, "owner", TestKiosk.Password);
        var endpoint = await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk");
        using var remote = new RemoteConnection(endpoint.Id, kiosk.Address);
        await KioskAccounts.SignInAsync(remote, "owner", TestKiosk.Password);
        await PlanningCenterSignIn.RunAsync(remote, TestKiosk.Browser, CancellationToken.None);
        Assert.Equal("Synthetic church", (await Plans.StatusAsync(remote)).Organization);
    }

    [Fact]
    public async Task A_setup_link_creates_the_first_administrator()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        var endpoint = await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk");
        // The kiosk screen's own link lists LAN addresses. This one names loopback.
        var shown = (await kiosk.Host.DisplayAsync()).Locator;
        if (shown == null) return; // This machine has no network at all.
        var link = PairLink.Parse(shown);
        Assert.Equal(endpoint.Id, link.Id);
        Assert.NotNull(link.SetupToken);
        var verified = await Pairing.VerifyAsync(link with { Addresses = [new Uri("https://127.0.0.1:1"), kiosk.Address] });
        using var remote = new RemoteConnection(verified.Id, verified.Address);
        await KioskAccounts.CreateAdministratorAsync(remote, "owner", TestKiosk.Password, link.SetupToken);
        Assert.True((await AuthStatus.LoadAsync(remote)).Authenticated);
        Assert.DoesNotContain(link.SetupToken!, link.ToString());
        await Assert.ThrowsAsync<KioskException>(() => Pairing.VerifyAsync(link with { Id = Convert.ToBase64String(new byte[32]), Addresses = [kiosk.Address] }));
    }

    [Fact]
    public async Task A_wrong_certificate_gets_no_request()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        await kiosk.SetUpAsync();
        using var other = Certificates.Create();
        using var remote = new RemoteConnection(PinnedHttps.Identity(other.RawData), kiosk.Address, "kiosk_session=secret");
        var error = await Assert.ThrowsAsync<KioskException>(() => remote.GetAsync("timer"));
        Assert.Equal(0, error.Status);
        Assert.Contains("different certificate", error.Message);
        // The session was kept: only the real kiosk may end it.
        Assert.Equal("kiosk_session=secret", remote.Cookie);
    }

    [Fact]
    public async Task An_expired_certificate_is_refused_even_when_pinned()
    {
        using var expired = Certificates.Create(DateTimeOffset.UtcNow.AddDays(-1));
        await using var server = await Host.KioskListener.StartAsync(new Echo(), expired, [0]);
        var address = new Uri($"https://127.0.0.1:{server!.Port}");
        await Assert.ThrowsAsync<KioskException>(() => PinnedHttps.InspectAsync(address, "Old"));
        using var remote = new RemoteConnection(PinnedHttps.Identity(expired.RawData), address);
        await Assert.ThrowsAsync<KioskException>(() => remote.GetAsync("state"));
    }

    [Fact]
    public async Task Redirects_are_not_followed_and_a_silent_address_is_replaced()
    {
        using var certificate = Certificates.Create();
        await using var server = await Host.KioskListener.StartAsync(new Echo(), certificate, [0]);
        var good = new Uri($"https://127.0.0.1:{server!.Port}/");
        using var remote = new RemoteConnection(PinnedHttps.Identity(certificate.RawData), new Uri("https://127.0.0.1:1/"), null, () => [good]);
        Assert.Equal(0, (await Assert.ThrowsAsync<KioskException>(() => remote.GetAsync("state"))).Status);
        Assert.Equal(good, remote.Address);
        Assert.Equal("/api/state", (await remote.GetAsync("state")).Text("path"));
        Assert.Equal(502, (await Assert.ThrowsAsync<KioskException>(() => remote.GetAsync("redirect"))).Status);
        await Assert.ThrowsAsync<ArgumentException>(() => remote.GetAsync("../state"));
        await Assert.ThrowsAsync<ArgumentException>(() => remote.GetAsync("state\n"));
    }

    private sealed class Echo : Host.INetworkDispatch
    {
        public Task<string> DispatchAsync(string request)
        {
            var path = Json.ParseObject(request).Text("path");
            return Task.FromResult(new JsonObject { ["status"] = path == "/api/redirect" ? 302 : 200, ["body"] = new JsonObject { ["path"] = path } }.ToJsonString());
        }
    }

    [Fact]
    public void Saved_kiosks_are_encrypted_and_reload()
    {
        using var folder = new TemporaryFolder();
        var store = new ProtectedStore(folder.Path);
        var kiosk = new SavedKiosk("id", "Main hall", new Uri("https://192.0.2.4/"), "kiosk_session=secret");
        var saved = new SavedKiosks(store);
        saved.Save(kiosk);
        saved.Save(kiosk with { Name = "Hall" });
        Assert.Equal("Hall", Assert.Single(new SavedKiosks(store).Items).Name);
        Assert.DoesNotContain("secret", System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(folder["remote.kiosks.dat"])));
        File.WriteAllBytes(folder["remote.kiosks.dat"], [1, 2, 3]);
        Assert.True(new SavedKiosks(store).ReadFailed);
    }

    [Theory]
    [InlineData("kiosk.local", "https://kiosk.local/")]
    [InlineData(" 192.0.2.4:8443 ", "https://192.0.2.4:8443/")]
    [InlineData("https://[2001:db8::1]:8443", "https://[2001:db8::1]:8443/")]
    public void Addresses_are_normalized(string text, string expected) => Assert.Equal(expected, KioskAddress.Parse(text).ToString());

    [Theory]
    [InlineData("")]
    [InlineData("http://kiosk.local")]
    [InlineData("https://user@kiosk.local")]
    [InlineData("https://kiosk.local/path")]
    [InlineData("https://kiosk.local/?x=1")]
    public void Other_addresses_are_refused(string text) => Assert.Throws<FormatException>(() => KioskAddress.Parse(text));

    [Theory]
    [InlineData("https://pair?address=https%3A%2F%2F192.0.2.4&id=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3D")]
    [InlineData("servicetimer://pair?address=https%3A%2F%2F192.0.2.4&id=short")]
    [InlineData("servicetimer://pair?id=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3D")]
    [InlineData("servicetimer://pair?address=http%3A%2F%2F192.0.2.4&id=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3D")]
    [InlineData("servicetimer://pair?address=https%3A%2F%2F192.0.2.4&id=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3D&setupToken=short")]
    public void Damaged_links_are_refused(string text) => Assert.Throws<FormatException>(() => PairLink.Parse(text));

    [Fact]
    public void A_link_carries_addresses_and_identity()
    {
        var link = PairLink.Parse("servicetimer://pair?address=https%3A%2F%2F192.0.2.4%3A8443&address=https%3A%2F%2F192.0.2.5&id=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA%3D");
        Assert.Equal(["https://192.0.2.4:8443/", "https://192.0.2.5/"], link.Addresses.Select(address => address.ToString()));
        Assert.Null(link.SetupToken);
    }
}

using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using ServiceTimer.Host;
using ServiceTimer.Remote;

namespace ServiceTimer.Tests;

public class HostTests
{
    [Fact]
    public async Task First_run_on_this_computer_ends_with_a_running_timer()
    {
        using var folder = new TemporaryFolder();
        var changes = new List<TimerChange>();
        string revision;
        await using (var kiosk = await TestKiosk.StartAsync(folder.Path))
        {
            var local = kiosk.Host.Local;
            kiosk.Host.TimerChanged += change => { lock (changes) changes.Add(change); };
            var display = await kiosk.Host.DisplayAsync();
            Assert.Equal("setup", display.View.Screen);
            Assert.True(display.SetupRequired);

            await kiosk.SetUpAsync();
            Assert.True((await Plans.StatusAsync(local)).Connected);
            display = await kiosk.Host.DisplayAsync();
            Assert.Equal("ready", display.View.Screen);
            Assert.Equal("Synthetic church · Connected", display.View.Detail);

            var plan = Assert.Single(await Plans.UpcomingAsync(local));
            Assert.Equal("Sunday · Service", plan.Name);
            await Plans.LoadAsync(local, plan);
            var timer = new TimerState(await local.GetAsync("timer"));
            Assert.Equal(["Welcome", "Message"], timer.Items.Select(item => item.Title));
            Assert.False(timer.Running);
            Assert.StartsWith("Last change: This kiosk", timer.LastChange);

            timer = new TimerState(await local.PostAsync("timer", timer.Command("start")));
            Assert.True(timer.Running);
            display = await kiosk.Host.DisplayAsync();
            Assert.Equal("Welcome", display.View.Title);
            Assert.Equal("Next · Message", display.View.Next);
            Assert.NotNull(display.Deadline);

            timer = new TimerState(await local.PostAsync("timer", timer.Command("jump", new JsonObject { ["index"] = 1 })));
            await local.PostAsync("timer", timer.Command("hold"));
            display = await kiosk.Host.DisplayAsync();
            Assert.Equal(Tone.Danger, display.Frame().Tone);
            Assert.Contains("Emergency hold", display.View.Message);
            revision = new TimerState(await local.GetAsync("timer")).Revision;
        }

        // Everything survives a restart, and the tokens are not readable on disk.
        await using (var kiosk = await TestKiosk.StartAsync(folder.Path))
        {
            var timer = new TimerState(await kiosk.Host.Local.GetAsync("timer"));
            Assert.True(timer.Held);
            Assert.Equal(revision, timer.Revision);
            Assert.True((await Plans.StatusAsync(kiosk.Host.Local)).Connected);
        }
        foreach (var file in Directory.GetFiles(folder.Path))
        {
            var text = Encoding.UTF8.GetString(File.ReadAllBytes(file));
            Assert.DoesNotContain("fixture-refresh", text);
            Assert.DoesNotContain("passwordHash", text);
        }
        lock (changes)
        {
            Assert.Contains(changes, change => change.Current.Title == "Welcome" && change.Current.Deadline != null);
            Assert.Contains(changes, change => change.Current.Hold && change.Previous?.Hold == false);
        }
    }

    [Fact]
    public async Task The_network_cannot_reach_the_local_window_api()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        var endpoint = await PinnedHttps.InspectAsync(kiosk.Address, "Kiosk");
        using var remote = new RemoteConnection(endpoint.Id, kiosk.Address);

        // Without the code on the kiosk screen nobody on the network can claim it.
        Assert.True((await AuthStatus.LoadAsync(remote)).SetupTokenRequired);
        var claim = new JsonObject { ["username"] = "x", ["password"] = TestKiosk.Password, ["local"] = true, ["peer"] = "local" };
        Assert.Equal(403, (await Assert.ThrowsAsync<KioskException>(() => remote.PostAsync("auth/setup", claim))).Status);
        Assert.False((await AuthStatus.LoadAsync(kiosk.Host.Local)).SetupTokenRequired);

        await kiosk.SetUpAsync();
        foreach (var path in new[] { "state", "timer", "operators", "displays", "pco/status" })
        {
            Assert.Equal(401, (await Assert.ThrowsAsync<KioskException>(() => remote.GetAsync(path))).Status);
        }

        using var client = Unpinned();
        foreach (var path in new[] { "/", "/serviceTimerDispatchLocal", "/index.html", "/API/state", "/api/../serviceTimerDispatchLocal" })
        {
            Assert.Equal(HttpStatusCode.NotFound, (await client.GetAsync(new Uri(kiosk.Address, path))).StatusCode);
        }
        using var forged = new HttpRequestMessage(HttpMethod.Get, new Uri(kiosk.Address, "/api/state?local=true"));
        forged.Headers.Add("X-Forwarded-For", "127.0.0.1");
        forged.Headers.Add("local", "true");
        Assert.Equal(HttpStatusCode.Unauthorized, (await client.SendAsync(forged)).StatusCode);
    }

    [Fact]
    public async Task The_listener_refuses_other_methods_large_bodies_and_plain_http()
    {
        using var folder = new TemporaryFolder();
        await using var kiosk = await TestKiosk.StartAsync(folder.Path);
        using var client = Unpinned();
        var login = new Uri(kiosk.Address, "/api/auth/login");
        Assert.Equal(HttpStatusCode.MethodNotAllowed, (await client.PutAsync(login, Text("{}"))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync(login, Text("[1]"))).StatusCode);
        Assert.Equal(HttpStatusCode.UnsupportedMediaType, (await client.PostAsync(login, new StringContent("{}", Encoding.UTF8, "text/plain"))).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge,
            (await client.PostAsync(login, Text("{\"a\":\"" + new string('x', 70_000) + "\"}"))).StatusCode);
        await Assert.ThrowsAnyAsync<HttpRequestException>(() => client.GetAsync($"http://127.0.0.1:{kiosk.Host.Port}/api/state"));
    }

    [Fact]
    public async Task A_taken_port_falls_back_to_a_free_one()
    {
        using var folder = new TemporaryFolder();
        var blocker = new System.Net.Sockets.TcpListener(IPAddress.IPv6Any, 0) { ExclusiveAddressUse = true };
        blocker.Server.DualMode = true;
        blocker.Start();
        var taken = ((IPEndPoint)blocker.LocalEndpoint).Port;
        await using var host = await HostRuntime.StartAsync(folder.Path, new FakePlanningCenter(), [taken, 0]);
        Assert.NotEqual(0, host.Port);
        Assert.NotEqual(taken, host.Port);
        blocker.Stop();
    }

    [Fact]
    public void The_bridge_refuses_everything_outside_its_list()
    {
        using var folder = new TemporaryFolder();
        using var platform = new HostPlatform(new ProtectedStore(folder.Path), [1, 2, 3], new FakePlanningCenter());
        bool Works(string method, JsonObject args) => Json.ParseObject(platform.Call(method, args.ToJsonString())).Flag("ok");

        Assert.True(Works("save", new() { ["name"] = "host.config", ["value"] = new JsonObject { ["a"] = 1 } }));
        Assert.False(Works("read", new() { ["name"] = "host.identity" }));
        Assert.False(Works("writeText", new() { ["name"] = "..\\host.timer.json", ["text"] = "x" }));
        Assert.False(Works("readText", new() { ["name"] = "config.json" }));
        Assert.False(Works("shell", []));
        Assert.False(Works("randomBytes", new() { ["count"] = 2000 }));
        Assert.Contains("\"value\":false", platform.Call("qaPco", "{}"));

        foreach (var url in new[] { "http://api.planningcenteronline.com/", "https://example.com/", "https://api.planningcenteronline.com.example.com/",
            "https://user@api.planningcenteronline.com/", "https://api.planningcenteronline.com:8443/", "https://api.planningcenteronline.com/#x", "file:///c:/x" })
        {
            Assert.False(Works("http", new() { ["url"] = url, ["method"] = "GET", ["headers"] = new JsonObject() }), url);
        }
        Assert.False(Works("http", new() { ["url"] = "https://api.planningcenteronline.com/services/v2", ["method"] = "DELETE" }));
    }

    internal static HttpClient Unpinned() => new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        ServerCertificateCustomValidationCallback = HttpClientHandler.DangerousAcceptAnyServerCertificateValidator,
    });
    private static StringContent Text(string json) => new(json, Encoding.UTF8, "application/json");
}

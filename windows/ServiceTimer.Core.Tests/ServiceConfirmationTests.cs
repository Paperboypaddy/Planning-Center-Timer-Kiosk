using System.Text.Json.Nodes;

namespace ServiceTimer.Tests;

public class ServiceConfirmationTests
{
    private sealed class Kiosk : IKioskConnection
    {
        public string? Revision { get; set; }
        public bool IsLocal => true;
        public Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body, CancellationToken cancel)
        {
            Assert.Equal("state", path);
            return Task.FromResult(new JsonObject { ["activeServiceId"] = "s", ["timerRevision"] = Revision });
        }
    }

    [Fact]
    public async Task Changing_the_timer_without_changing_service_invalidates_an_open_dialog()
    {
        var kiosk = new Kiosk { Revision = "first" };
        var before = await KioskState.LoadAsync(kiosk);
        var command = before.ServiceCommand(new SavedService("s", "Sunday", "11"));
        Assert.True(before.SameAs(await KioskState.LoadAsync(kiosk)));
        kiosk.Revision = "next";
        var after = await KioskState.LoadAsync(kiosk);
        Assert.False(before.SameAs(after));
        Assert.Equal("first", command.Text("revision"));
        Assert.Equal("s", command.Text("id"));
        Assert.Equal("next", after.ServiceCommand().Text("revision"));
        Assert.False(after.ServiceCommand().ContainsKey("id"));
    }

    [Fact]
    public async Task Older_kiosks_keep_their_original_clear_and_remove_requests()
    {
        var state = await KioskState.LoadAsync(new Kiosk());
        Assert.Empty(state.ServiceCommand());
        Assert.Single(state.ServiceCommand(new SavedService("s", "Sunday", "11")));
    }
}

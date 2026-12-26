using System.Text.Json.Nodes;

namespace ServiceTimer.Tests;

public class PlanSelectionTests
{
    private static readonly UpcomingPlan Plan = new("42", "Sunday", "Morning", "Feb 7", false);

    // Simulate a second operator acting on the kiosk while the Windows setup
    // dialog waits for its import. No Windows listener or credentials needed.
    private sealed class Kiosk : IKioskConnection
    {
        public bool IsLocal => true;
        public bool Saved, Missing, ChangedDuringImport;
        public int Imports;
        public JsonObject? Loaded;
        public string Revision = "initial";

        public Task<JsonObject> SendAsync(HttpMethod method, string path, JsonObject? body, CancellationToken cancel)
        {
            JsonObject result = new();
            switch (method.Method, path)
            {
                case ("GET", "timer"):
                    result["revision"] = Revision;
                    result["index"] = 3;
                    break;
                case ("GET", "state"):
                    result["services"] = JsonNode.Parse(Saved
                        ? """[{"id":"other","serviceId":"24"},{"id":"local","serviceId":"42"}]"""
                        : """[{"id":"other","serviceId":"24"}]""");
                    break;
                case ("POST", "pco/import"):
                    Imports++;
                    Assert.Equal("""{"planIds":["42"]}""", body!.ToJsonString());
                    Saved = !Missing;
                    if (ChangedDuringImport) Revision = "another-operator";
                    break;
                case ("POST", "timer"):
                    if (body.Text("revision") != Revision) throw new KioskException(409, "Timer changed.");
                    Loaded = body;
                    break;
                default:
                    throw new InvalidOperationException(path);
            }
            return Task.FromResult(result);
        }
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Loads_the_local_service_id_and_imports_only_if_needed(bool saved)
    {
        var kiosk = new Kiosk { Saved = saved };
        await Plans.LoadAsync(kiosk, Plan);
        Assert.Equal(saved ? 0 : 1, kiosk.Imports);
        Assert.Equal("local", kiosk.Loaded.Text("id"));
        Assert.Equal("load", kiosk.Loaded.Text("action"));
        Assert.Equal("initial", kiosk.Loaded.Text("revision"));
        Assert.Equal(3, kiosk.Loaded.Number("indexAtClick"));
    }

    [Fact]
    public async Task A_removed_plan_cannot_load_an_unrelated_service()
    {
        var kiosk = new Kiosk { Missing = true };
        var error = await Assert.ThrowsAsync<KioskException>(() => Plans.LoadAsync(kiosk, Plan));
        Assert.Equal(404, error.Status);
        Assert.Null(kiosk.Loaded);
    }

    [Fact]
    public async Task A_slow_import_cannot_replace_another_operators_new_timer()
    {
        var kiosk = new Kiosk { ChangedDuringImport = true };
        var error = await Assert.ThrowsAsync<KioskException>(() => Plans.LoadAsync(kiosk, Plan));
        Assert.Equal(409, error.Status);
        Assert.Null(kiosk.Loaded);
        Assert.True(kiosk.Saved);

        await Plans.LoadAsync(kiosk, Plan);
        Assert.Equal(1, kiosk.Imports);
        Assert.Equal("another-operator", kiosk.Loaded.Text("revision"));
    }
}

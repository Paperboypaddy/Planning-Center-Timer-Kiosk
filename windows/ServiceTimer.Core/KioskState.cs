using System.Text.Json.Nodes;

namespace ServiceTimer;

public sealed record SavedService(string Id, string Name, string PlanId);
public sealed record UpcomingPlan(string Id, string Group, string Title, string When, bool Added)
{
    public string Name => string.Join(" · ", new[] { Group, Title }.Where(text => text != ""));
}
public sealed record PlanningCenterStatus(bool Connected, string? Organization, bool LegacyKey);

/// <summary>GET /api/state and pco/status, which every control page shares.</summary>
public sealed record KioskState(IReadOnlyList<SavedService> Services, string? ActiveServiceId, bool AdminConfigured,
    bool NativeHost, bool PlanningCenterSignIn, bool Demo)
{
    public static readonly KioskState Empty = new([], null, false, true, true, false);
    public bool SupportsCues { get; init; }
    public string? TimerRevision { get; init; }

    public static async Task<KioskState> LoadAsync(IKioskConnection kiosk, CancellationToken cancel = default)
    {
        var data = await kiosk.GetAsync("state", cancel);
        var able = data.Child("capabilities");
        return new KioskState(
            [.. data.List("services").Select(item => new SavedService(item.Text("id") ?? "", item.Text("name") ?? "", item.Text("serviceId") ?? ""))],
            data.Text("activeServiceId"), data.Flag("adminConfigured"),
            able.Number("nativeHost") == 1, able.Number("pcoOAuth") == 1, able.Number("demoHost") == 1)
            { SupportsCues = able.Number("cues") == 1, TimerRevision = data.Text("timerRevision") };
    }

    // Built from the state on screen before opening a confirmation dialog.
    // Older kiosks omit the revision.
    public JsonObject ServiceCommand(SavedService? remove = null)
    {
        var body = new JsonObject();
        if (remove != null) body["id"] = remove.Id;
        if (TimerRevision != null) body["revision"] = TimerRevision;
        return body;
    }

    public bool SameAs(KioskState other) => 
        Services.SequenceEqual(other.Services) && (this with { Services = other.Services }) == other;
}

/// <summary>Planning Center requests shared by the setup dialogs and the control pages.</summary>
public static class Plans
{
    public static async Task<PlanningCenterStatus> StatusAsync(IKioskConnection kiosk, CancellationToken cancel = default)
    {
        var status = await kiosk.GetAsync("pco/status", cancel);
        return new PlanningCenterStatus(status.Flag("connected"), status.Text("organization"), status.Flag("legacyKey"));
    }

    public static async Task<IReadOnlyList<UpcomingPlan>> UpcomingAsync(IKioskConnection kiosk, CancellationToken cancel = default)
    {
        var data = await kiosk.GetAsync("pco/plans", cancel);
        return [.. from section in data.List("groups")
                   from type in section.List("serviceTypes")
                   from plan in type.List("plans")
                   select new UpcomingPlan(plan.Text("id") ?? "", type.Text("name") ?? plan.Text("serviceTypeName") ?? "",
                       plan.Text("title") ?? "", plan.Text("shortDates") ?? plan.Text("sortDate") ?? "", plan.Flag("existing"))];
    }

    /// <returns>How many were added.</returns>
    public static async Task<int> ImportAsync(IKioskConnection kiosk, IEnumerable<string> ids)
    {
        var body = new JsonObject { ["planIds"] = new JsonArray(ids.Select(id => (JsonNode?)id).ToArray()) };
        return (await kiosk.PostAsync("pco/import", body)).List("created").Count;
    }

    /// <summary>Saves the plan when it is new, and shows it on every screen.</summary>
    public static async Task LoadAsync(IKioskConnection kiosk, UpcomingPlan plan)
    {
        SavedService? Find(KioskState state) => state.Services.FirstOrDefault(service => service.PlanId == plan.Id);
        // Keep the revision from the selection, even if importing takes long
        // enough for another operator to start or change the service.
        var timer = new TimerState(await kiosk.GetAsync("timer"));
        var service = Find(await KioskState.LoadAsync(kiosk));
        if (service == null)
        {
            await ImportAsync(kiosk, [plan.Id]);
            service = Find(await KioskState.LoadAsync(kiosk)) ?? throw new KioskException(404, Strings.PlanUnavailable);
        }
        await kiosk.PostAsync("timer", timer.Command("load", new JsonObject { ["id"] = service.Id }));
    }
}

using System.Text.Json.Nodes;

namespace ServiceTimer;

/// <summary>Cue changes and deliveries do not change the playback revision.</summary>
public sealed record CueStatus(string Revision, bool Configured, bool Enabled, string Next, string Problems)
{
    public static CueStatus? FromTimer(JsonObject timer)
    {
        if (timer.Child("capabilities").Number("cues") != 1 || timer.Child("automation") is not { } data ||
            data.Text("revision") is not { Length: > 0 } revision) return null;
        string Describe(JsonObject entry)
        {
            var cue = entry.Child("cue");
            var title = timer.List("items").FirstOrDefault(item => item.Text("id") == cue.Text("itemId")).Text("title");
            var time = entry.Number("at") is double at ? $"{TimeText.Local(at):T} · " : "";
            return time + (title == null ? "" : title + " · ") + PresenterCues.ActionLabel(cue);
        }
        var next = data.Child("next") is { } upcoming ? Describe(upcoming) : "";
        var problems = data.List("recent").Where(entry => entry.Text("status") is "failed" or "missed")
            .Select(entry => (entry.Text("status") == "failed" ? Strings.FailedCue : Strings.MissedCue) + " · " + Describe(entry));
        return new(revision, data.Flag("configured"), data.Flag("enabled"), next, string.Join("\n", problems));
    }

    public JsonObject Toggle() => new() { ["revision"] = Revision, ["enabled"] = !Enabled };
}

/// <summary>Edits use the revision and service shown when the form opened.</summary>
public sealed class PresenterCues(JsonObject data)
{
    public string Revision { get; } = data.Text("revision") ?? throw new KioskException(502, Strings.MissingCueSettings);
    public string? ServiceId { get; } = data.Text("serviceId");
    public string? Address { get; } = data.Child("connection").Text("address");
    public int Port { get; } = (int)(data.Child("connection").Number("port") ?? 0);
    public IReadOnlyList<JsonObject> Items { get; } = data.List("items");
    public IReadOnlyList<JsonObject> Rules { get; } = data.List("cues");

    public static string ActionLabel(JsonObject? cue) => cue.Text("action") switch
    {
        "macro" => Strings.MacroName(cue.Text("value")),
        "timerStart" => Strings.StartTimer(cue.Text("value")),
        "timerStop" => Strings.StopTimer(cue.Text("value")),
        "stage" => Strings.StageMessage + " · " + cue.Text("value"),
        "clear" => Strings.ClearStage,
        _ => Strings.UnknownAction,
    };

    public static bool ValidId(string id) => id.Length is >= 1 and <= 80 &&
        id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    public JsonObject Connection(string? address, int port = 0) => new()
    {
        ["revision"] = Revision,
        ["connection"] = address == null ? null : new JsonObject { ["address"] = address.Trim(), ["port"] = port },
    };

    public JsonObject Test(string id) => new() { ["serviceId"] = ServiceId, ["revision"] = Revision, ["id"] = id };

    // Settings and timer arrive separately. Only test against the same run,
    // and only when the administrator could operate this timer.
    public bool CanTest(TimerState timer) => Address != null && ServiceId != null && ServiceId == timer.ServiceId &&
        timer.Automation?.Revision == Revision && timer.Rules(readOnly: false).Play;

    // Preserve unknown and unmatched cues, including their order. The kiosk
    // assigns the ID when adding a cue, and keeps it across subsequent edits.
    public JsonObject Change(string? id, JsonObject? replacement)
    {
        var list = new JsonArray();
        foreach (var rule in Rules)
        {
            if (id == null || rule.Text("id") != id) list.Add(rule.DeepClone());
            else if (replacement != null)
            {
                var edited = replacement.DeepClone();
                edited["id"] = id;
                list.Add(edited);
            }
        }
        if (id == null && replacement != null) list.Add(replacement.DeepClone());
        return new JsonObject { ["serviceId"] = ServiceId, ["revision"] = Revision, ["cues"] = list };
    }
}

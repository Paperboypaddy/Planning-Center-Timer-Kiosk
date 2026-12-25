using System.Diagnostics;
using System.Text.Json.Nodes;

namespace ServiceTimer;

public sealed record TimerItem(string Title, int Seconds, bool PreService, DateTime? StartsAt);

/// <param name="Value">What to send: the action, and its mode or start time.</param>
public sealed record CountdownMode(string Label, string Action, string? Mode, string? TimeId);

/// <summary>
/// One answer of GET /api/timer, with the rules of the control page: what each
/// button does and when it may be used. The other apps have the same rules.
/// </summary>
public sealed class TimerState
{
    private readonly JsonObject data;
    private readonly long received = Stopwatch.GetTimestamp();

    public TimerState(JsonObject data)
    {
        this.data = data;
        Revision = data.Text("revision") ?? "";
        ServiceId = data.Text("id");
        ServiceName = data.Text("name") ?? "";
        Loaded = data["items"] is JsonArray;
        Index = (int)(data.Number("index") ?? -1);
        Held = data.Child("hold") != null;
        Running = data.Number("deadline") != null;
        CanUndo = data.Flag("canUndo");
        Anchored = data.Text("timingMode") == "schedule";
        Cue = data.Child("cue").Text("text") ?? "";
        Warning = (int)(data.Number("warning") ?? 60);
        ShowNext = data["showNext"] == null || data.Flag("showNext");

        var starts = data["starts"] as JsonArray;
        Items = [.. data.List("items").Select((item, at) => new TimerItem(
            item.Text("title") ?? "Untitled item", (int)(item.Number("seconds") ?? 0), item.Flag("pre"),
            starts != null && at < starts.Count && starts[at] is JsonValue start ? TimeText.Local(start.GetValue<double>()) : null))];
        Modes = [.. ListModes()];
        Mode = Modes.FirstOrDefault(IsCurrent) ?? Modes[0];
    }

    public string Revision { get; }
    public string? ServiceId { get; }
    public string ServiceName { get; }
    public bool Loaded { get; }
    public int Index { get; }
    public IReadOnlyList<TimerItem> Items { get; }
    public bool Held { get; }
    public bool Running { get; }
    public bool CanUndo { get; }
    /// <summary>Items end at their planned time, so the countdown cannot be edited.</summary>
    public bool Anchored { get; }
    public string Cue { get; }
    public int Warning { get; }
    public bool ShowNext { get; }
    public IReadOnlyList<CountdownMode> Modes { get; }
    public CountdownMode Mode { get; }

    public string Title => !Loaded ? "" : Index >= 0 && Index < Items.Count ? Items[Index].Title
        : Items.FirstOrDefault()?.PreService == true ? "Pre-service starts in" : "Service starts in";

    private double Age => Stopwatch.GetElapsedTime(received).TotalMilliseconds;

    public double Left() => Left(Age);
    public double Left(double age) => Running ? data.Number("deadline")!.Value - (data.Number("now") ?? 0) - age : data.Number("remaining") ?? 0;

    public Tone ToneFor(double left) => !Loaded ? Tone.Normal : Held || left < 0 ? Tone.Danger : left <= Warning * 1000 ? Tone.Warning : Tone.Normal;

    public string PhaseFor(double left) => !Loaded ? "" : Held ? "Emergency hold · stand by"
        : string.Join(" · ", new[] { Running ? "" : "Paused", left < 0 ? "Overtime" : "" }.Where(text => text != ""));

    public string VarianceText() => VarianceText(Age);
    public string VarianceText(double age)
    {
        if (data.Child("variance") is not { } variance) return "How the time for each item is worked out.";
        // While paused, every second that passes makes the service end later.
        var drift = Running ? 0 : age;
        var off = (variance.Number("varianceMs") ?? 0) + drift;
        var finish = TimeText.Local((variance.Number("predictedFinishAt") ?? 0) + drift);
        return $"{TimeText.Clock(Math.Abs(off))} {(off > 0 ? "behind" : "ahead")} · finishes about {finish:t}";
    }

    public string LastChange => data.Child("lastAction") is { } last && last.Child("actor").Text("username") is { } who
        ? $"Last change: {who}, {TimeText.Local(last.Number("at") ?? 0):T}" : "";

    /// <summary>
    /// A command for POST /api/timer. The revision makes the kiosk refuse it when
    /// someone else changed the timer first.
    /// </summary>
    public JsonObject Command(string action, JsonObject? arguments = null)
    {
        var command = arguments ?? [];
        command["action"] = action;
        command["revision"] = Revision;
        command["indexAtClick"] = Index;
        return command;
    }

    public TimerRules Rules(bool readOnly) => new(this, readOnly);

    private IEnumerable<CountdownMode> ListModes()
    {
        yield return new("Full item length", "timingMode", "duration", null);
        if (!data.Flag("canSchedule")) yield break;
        foreach (var time in data.List("times"))
        {
            var id = time.Text("id");
            var when = DateTimeOffset.TryParse(time.Text("startsAt"), System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out var start) ? $"{start.LocalDateTime:ddd} {start.LocalDateTime:t}" : "";
            yield return new("End items on time · " + when, "timingMode", "schedule", id);
            yield return new("Follow the clock · " + when, "schedule", null, id);
        }
    }

    private bool IsCurrent(CountdownMode mode) => data.Text("schedule") is { } followed
        ? mode.Action == "schedule" && mode.TimeId == followed
        : Anchored ? mode.Mode == "schedule" && mode.TimeId == data.Text("planTimeId") : mode.Mode == "duration";
}

/// <summary>Which controls may be used. A hold locks playback; a viewer only watches.</summary>
public sealed class TimerRules(TimerState timer, bool readOnly)
{
    private bool Locked => timer.Held || readOnly;
    private bool Ready => timer.Loaded && !Locked;

    public bool Load => !Locked;
    public bool Play => Ready;
    public bool Back => Ready && timer.Index > 0;
    public bool Next => Ready && timer.Index < timer.Items.Count - 1;
    public bool Reset => Ready && timer.Index >= 0;
    public bool Adjust => Ready && !timer.Anchored;
    public bool Mode => Ready;
    public bool Jump => Ready;
    public bool Hold => timer.Loaded && !readOnly;
    public bool Cue => timer.Loaded && !readOnly;
    public bool Display => timer.Loaded && !readOnly;
    public bool Undo => timer.Loaded && timer.CanUndo && !readOnly;
}

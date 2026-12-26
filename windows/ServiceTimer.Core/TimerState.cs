using System.Diagnostics;
using System.Text.Json.Nodes;

namespace ServiceTimer;

public sealed record TimerItem(string Title, int Seconds, bool PreService, DateTime? StartsAt);

/// <summary>Ownership is checked by the kiosk for this session, even when
/// two remotes are signed in under the same name.</summary>
public sealed record TimerControl(string Revision, bool Enabled, string? Holder, bool Mine)
{
    public string Status => !Enabled ? Strings.SharedControl : Mine ? Strings.InControl
        : Holder == null ? Strings.NoController : Strings.ControllerName(Holder);

    public string? Handoff(bool readOnly, bool admin)
    {
        if (!Enabled || readOnly) return null;
        if (Mine) return "release";
        if (Holder == null) return "take";
        return admin ? "release" : null;
    }

    public JsonObject Command(string action) => new() { ["action"] = action, ["revision"] = Revision };
}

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
        Automation = CueStatus.FromTimer(data);
        if (data.Child("control") is { } control && control.Text("revision") is { Length: > 0 } revision)
            Control = new TimerControl(revision, control.Flag("enabled"), control.Text("holder"), control.Flag("mine"));
        Warning = (int)(data.Number("warning") ?? 60);
        ShowNext = data["showNext"] == null || data.Flag("showNext");

        var starts = data["starts"] as JsonArray;
        Items = [.. data.List("items").Select((item, at) => new TimerItem(
            item.Text("title") ?? Strings.Untitled, (int)(item.Number("seconds") ?? 0), item.Flag("pre"),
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
    public CueStatus? Automation { get; }
    public TimerControl? Control { get; }
    public int Warning { get; }
    public bool ShowNext { get; }
    public IReadOnlyList<CountdownMode> Modes { get; }
    public CountdownMode Mode { get; }

    public string Title => !Loaded ? "" : Index >= 0 && Index < Items.Count ? Items[Index].Title
        : Items.FirstOrDefault()?.PreService == true ? Strings.PreServiceStarts : Strings.ServiceStarts;

    private double Age => Stopwatch.GetElapsedTime(received).TotalMilliseconds;

    public double Left() => Left(Age);
    public double Left(double age) => Running ? data.Number("deadline")!.Value - (data.Number("now") ?? 0) - age : data.Number("remaining") ?? 0;

    public Tone ToneFor(double left) => !Loaded ? Tone.Normal : Held || left < 0 ? Tone.Danger : left <= Warning * 1000 ? Tone.Warning : Tone.Normal;

    public string PhaseFor(double left) => !Loaded ? "" : Held ? Strings.Held
        : string.Join(" · ", new[] { Running ? "" : Strings.Paused, left < 0 ? Strings.Overtime : "" }.Where(text => text != ""));

    public string VarianceText() => VarianceText(Age);
    public string VarianceText(double age)
    {
        if (data.Child("variance") is not { } variance) return Strings.TimingHelp;
        // Only a paused full-length estimate slides with the clock. A
        // published deadline or recorded service finish stays fixed.
        var recorded = variance["estimated"]?.GetValueKind() == System.Text.Json.JsonValueKind.False;
        var drift = Running || Anchored || recorded ? 0 : age;
        var off = (variance.Number("varianceMs") ?? 0) + drift;
        var finish = TimeText.Local((variance.Number("predictedFinishAt") ?? 0) + drift);
        if (off == 0) return Strings.OnSchedule(finish);
        var duration = TimeText.Clock(Math.Abs(off));
        return off > 0 ? Strings.Behind(duration, finish) : Strings.Ahead(duration, finish);
    }

    public string LastChange => data.Child("lastAction") is { } last && last.Child("actor").Text("username") is { } who
        ? Strings.LastChange(last.Child("actor").Flag("local") ? Strings.ThisKiosk : who, TimeText.Local(last.Number("at") ?? 0)) : "";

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
        yield return new(Strings.FullLength, "timingMode", "duration", null);
        if (!data.Flag("canSchedule")) yield break;
        foreach (var time in data.List("times"))
        {
            var id = time.Text("id");
            if (string.IsNullOrEmpty(id) || !DateTimeOffset.TryParse(time.Text("startsAt"), System.Globalization.CultureInfo.InvariantCulture,
                System.Globalization.DateTimeStyles.None, out var start)) continue;
            var when = ServiceTime(start, TimeZoneInfo.Local);
            yield return new(Strings.EndOnTime(when), "timingMode", "schedule", id);
            yield return new(Strings.FollowClock(when), "schedule", null, id);
        }
    }

    internal static string ServiceTime(DateTimeOffset start, TimeZoneInfo zone)
    {
        var local = TimeZoneInfo.ConvertTime(start, zone);
        return $"{local:ddd MMM d} {local:t} UTC{local:zzz}";
    }

    private bool IsCurrent(CountdownMode mode) => data.Text("schedule") is { } followed
        ? mode.Action == "schedule" && mode.TimeId == followed
        : Anchored ? mode.Mode == "schedule" && mode.TimeId == data.Text("planTimeId") : mode.Mode == "duration";
}

/// <summary>Which controls may be used. A hold locks playback; a viewer only watches.</summary>
public sealed class TimerRules(TimerState timer, bool readOnly)
{
    private bool InControl => !readOnly && timer.Control is not { Enabled: true, Mine: false };
    private bool Locked => timer.Held || !InControl;
    private bool Ready => timer.Loaded && !Locked;

    public bool Load => !Locked;
    public bool Play => Ready;
    public bool Back => Ready && timer.Index > 0;
    public bool Next => Ready && timer.Index < timer.Items.Count - 1;
    public bool Reset => Ready && timer.Index >= 0;
    public bool Adjust => Ready && !timer.Anchored;
    public bool Mode => Ready;
    public bool Jump => Ready;
    // Any operator can stop the show. Resuming needs control.
    public bool Hold => timer.Loaded && !readOnly && (!timer.Held || InControl);
    public bool Cue => timer.Loaded && InControl;
    public bool StopCues => timer.Loaded && !readOnly && timer.Automation?.Enabled == true;
    public bool SwitchCues => StopCues || (timer.Loaded && InControl && timer.Automation?.Configured == true);
    public bool Display => timer.Loaded && InControl;
    public bool Undo => timer.Loaded && timer.CanUndo && InControl;
}

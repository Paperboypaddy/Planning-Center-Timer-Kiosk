using System.Diagnostics;
using System.Text.Json;

namespace ServiceTimer;

public enum Tone { Normal, Warning, Danger }

/// <summary>The words and layout chosen by server/display-view.js.</summary>
public sealed record DisplayView
{
    /// <summary>setup, signin, ready or timer.</summary>
    public string Screen { get; init; } = "ready";
    public string Eyebrow { get; init; } = "";
    public string Title { get; init; } = "";
    public string Message { get; init; } = "";
    public string Detail { get; init; } = "";
    public string Cue { get; init; } = "";
    public string Next { get; init; } = "";
    public string Overtime { get; init; } = "";
    /// <summary>large, small or null.</summary>
    public string? Qr { get; init; }
}

/// <summary>The state of the kiosk screen. The countdown moves by itself between snapshots.</summary>
public sealed record DisplaySnapshot
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web);

    public double Now { get; init; }
    public bool Active { get; init; }
    public string? Name { get; init; }
    public string? Title { get; init; }
    public string? Next { get; init; }
    /// <summary>When the item ends, or null while paused.</summary>
    public double? Deadline { get; init; }
    public double Remaining { get; init; }
    public double Warning { get; init; } = 60;
    public bool Hold { get; init; }
    public string? Cue { get; init; }
    public bool SetupRequired { get; init; }
    public bool PcoConnected { get; init; }
    public string? Locator { get; init; }
    public string? Symbols { get; init; }
    public double SymbolsTtl { get; init; }
    public DisplayView View { get; init; } = new();

    private long received = Stopwatch.GetTimestamp();

    public static DisplaySnapshot Parse(string json) =>
        JsonSerializer.Deserialize<DisplaySnapshot>(json, Options) ?? throw new JsonException("Empty display snapshot");

    public TimeSpan Age => Stopwatch.GetElapsedTime(received);

    public DisplayFrame Frame() => Frame(Age.TotalMilliseconds);

    /// <summary>What to draw this long after the snapshot was taken.</summary>
    public DisplayFrame Frame(double age)
    {
        var timing = View.Screen == "timer";
        var left = !timing ? 0 : Deadline is { } deadline ? deadline - Now - age : Remaining;
        var over = timing && left < 0;
        return new DisplayFrame(
            timing ? TimeText.Clock(left) : View.Screen == "ready" ? "--:--" : null,
            Hold || over ? Tone.Danger : timing && left <= Warning * 1000 ? Tone.Warning : Tone.Normal,
            over && View.Overtime != "" ? View.Overtime : View.Message,
            Symbols is { Length: > 0 } && SymbolsTtl > age ? Symbols : null,
            age > 2500 ? Strings.LocalUpdateDelayed((long)(age / 1000)) : View.Detail);
    }

    /// <summary>Compares only what an operator changes, not the passing of time.</summary>
    public bool SameTimer(DisplaySnapshot? other) => other != null &&
        (Active, Name, Title, Next, Deadline, Hold, Cue) == (other.Active, other.Name, other.Title, other.Next, other.Deadline, other.Hold, other.Cue) &&
        (Deadline != null || Remaining == other.Remaining);
}

/// <param name="Clock">The countdown, or null on screens without one.</param>
/// <param name="Symbols">Emoji to compare while a phone or remote is pairing.</param>
public sealed record DisplayFrame(string? Clock, Tone Tone, string Message, string? Symbols, string Detail);

using System.Text.Json.Nodes;

namespace ServiceTimer.Controls;

/// <summary>The live timer behind the timer page, the compact view and the kiosk menu.</summary>
public sealed class TimerSession(IKioskConnection kiosk)
{
    private TaskCompletionSource? playback;
    private long requested, applied;

    public TimerState? Timer { get; private set; }
    public bool SwitchingCues { get; private set; }
    public event Action? Changed;

    public async Task RefreshAsync()
    {
        if (playback != null) return;
        var asked = ++requested;
        var answer = new TimerState(await kiosk.GetAsync("timer"));
        // A slow poll can still update the clock while a newer one is pending,
        // but must never replace a later answer or a command.
        if (asked <= applied) return;
        applied = asked;
        Apply(answer);
    }

    /// <summary>
    /// Sends one command at a time. It carries the revision on screen, so the
    /// kiosk refuses it when somebody else was faster.
    /// </summary>
    public async Task SendAsync(string action, JsonObject? arguments = null, TimerState? confirmed = null)
    {
        if (playback != null || (confirmed ?? Timer) is not { } timer) return;
        var pending = playback = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        applied = ++requested;
        try { Apply(new TimerState(await kiosk.PostAsync("timer", timer.Command(action, arguments)))); }
        catch (KioskException error) when (error.Status == 409)
        {
            // Keep commands blocked until the operator can see what changed.
            Apply(new TimerState(await kiosk.GetAsync("timer")));
            throw;
        }
        finally
        {
            playback = null;
            pending.SetResult();
        }
    }

    public Task ToggleAsync() => SendAsync(Timer?.Running == true ? "pause" : "start");

    public Task ChangeControlAsync(TimerControl control, string action) =>
        PostAndRefreshAsync("timer/control", control.Command(action));

    // Control and cue changes are independent of the playback revision. Send
    // them immediately, then refresh after any older playback reply has landed.
    private async Task PostAndRefreshAsync(string path, JsonObject body)
    {
        try { await kiosk.PostAsync(path, body); }
        catch (KioskException error) when (error.Status == 409)
        {
            await RefreshAfterPlaybackAsync();
            throw;
        }
        await RefreshAfterPlaybackAsync();
    }

    private async Task RefreshAfterPlaybackAsync()
    {
        while (playback is { } command) await command.Task;
        await RefreshAsync();
    }

    // Both window sizes share this request. Keep playback and emergency
    // controls responsive while waiting for the kiosk's next snapshot.
    public async Task SwitchCuesAsync()
    {
        if (SwitchingCues || Timer?.Automation is not { } cues) return;
        SwitchingCues = true;
        try
        {
            Changed?.Invoke();
            await PostAndRefreshAsync("cues/enabled", cues.Toggle());
        }
        finally
        {
            SwitchingCues = false;
            Changed?.Invoke();
        }
    }

    public Task MoveAsync(int step) => JumpAsync((Timer?.Index ?? 0) + step);
    public Task JumpAsync(int index) => SendAsync("jump", new JsonObject { ["index"] = index });

    /// <summary>Runs the action of a keyboard shortcut.</summary>
    public Task ShortcutAsync(string action) => action switch
    {
        "back" => MoveAsync(-1),
        "next" => MoveAsync(1),
        _ => SendAsync(action),
    };

    private void Apply(TimerState timer)
    {
        Timer = timer;
        Changed?.Invoke();
    }
}

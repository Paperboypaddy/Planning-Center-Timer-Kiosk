using System.Text.Json.Nodes;

namespace ServiceTimer.Controls;

/// <summary>The live timer behind the timer page, the compact view and the kiosk menu.</summary>
public sealed class TimerSession(IKioskConnection kiosk)
{
    private bool busy;
    private int generation;

    public TimerState? Timer { get; private set; }
    public event Action? Changed;

    public async Task RefreshAsync()
    {
        if (busy) return;
        var asked = generation;
        var answer = new TimerState(await kiosk.GetAsync("timer"));
        // A command that finished meanwhile already brought a newer state.
        if (asked == generation && !busy) Apply(answer);
    }

    /// <summary>
    /// Sends one command at a time. It carries the revision on screen, so the
    /// kiosk refuses it when somebody else was faster.
    /// </summary>
    public async Task SendAsync(string action, JsonObject? arguments = null)
    {
        if (busy || Timer is not { } timer) return;
        busy = true;
        try { Apply(new TimerState(await kiosk.PostAsync("timer", timer.Command(action, arguments)))); }
        catch (KioskException error) when (error.Status == 409)
        {
            // Show what changed before the person tries again.
            busy = false;
            await RefreshAsync();
            throw;
        }
        finally { busy = false; }
    }

    public Task ToggleAsync() => SendAsync(Timer?.Running == true ? "pause" : "start");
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
        generation++;
        Timer = timer;
        Changed?.Invoke();
    }
}

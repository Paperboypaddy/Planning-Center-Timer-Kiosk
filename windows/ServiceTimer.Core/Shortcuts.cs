namespace ServiceTimer;

public enum ShortcutKey { Space, Left, Right }

/// <summary>What has the keyboard when a key goes down.</summary>
public enum KeyboardFocus
{
    /// <summary>Nothing that uses these keys, or a button that was clicked with the mouse.</summary>
    Free,
    /// <summary>A button reached with Tab. Space presses it.</summary>
    Button,
    /// <summary>A text box, list, slider or drop-down, which needs its keys.</summary>
    Input,
}

public static class Shortcuts
{
    /// <summary>The timer action for a key, or null when the key belongs to the focused control.</summary>
    public static string? Action(ShortcutKey key, KeyboardFocus focus, TimerState timer, bool readOnly)
    {
        if (focus == KeyboardFocus.Input || (focus == KeyboardFocus.Button && key == ShortcutKey.Space)) return null;
        var rules = timer.Rules(readOnly);
        return key switch
        {
            ShortcutKey.Space when rules.Play => timer.Running ? "pause" : "start",
            ShortcutKey.Left when rules.Back => "back",
            ShortcutKey.Right when rules.Next => "next",
            _ => null,
        };
    }
}

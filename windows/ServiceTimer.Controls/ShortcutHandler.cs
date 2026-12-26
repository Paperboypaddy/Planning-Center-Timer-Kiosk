using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using Windows.System;

namespace ServiceTimer.Controls;

/// <summary>Space starts and pauses; the arrows move between items.</summary>
public sealed class ShortcutHandler(ControlSession session, TimerSession timer)
{
    public void Handle(KeyRoutedEventArgs args, XamlRoot root)
    {
        ShortcutKey? key = args.Key switch
        {
            VirtualKey.Space => ShortcutKey.Space,
            VirtualKey.Left => ShortcutKey.Left,
            VirtualKey.Right => ShortcutKey.Right,
            _ => null,
        };
        if (key == null || timer.Timer is not { } state) return;
        if (Shortcuts.Action(key.Value, Focus(root), state, session.ReadOnly) is not { } action) return;
        args.Handled = true;
        // Holding a key must not skip through the service.
        if (!args.KeyStatus.WasKeyDown) session.Attempt(() => timer.ShortcutAsync(action));
    }

    private static KeyboardFocus Focus(XamlRoot root)
    {
        for (var item = FocusManager.GetFocusedElement(root) as DependencyObject; item != null; item = VisualTreeHelper.GetParent(item))
        {
            switch (item)
            {
                case TextBox or PasswordBox or RichEditBox or NumberBox or ComboBox or ToggleSwitch or Slider:
                    return KeyboardFocus.Input;
                case ListViewItem or NavigationViewItem:
                    return ((Control)item).FocusState == FocusState.Keyboard ? KeyboardFocus.Input : KeyboardFocus.Free;
                case ButtonBase button:
                    return button.FocusState == FocusState.Keyboard ? KeyboardFocus.Button : KeyboardFocus.Free;
            }
        }
        return KeyboardFocus.Free;
    }
}

using Microsoft.UI.Xaml;
using ServiceTimer.Controls;
using ServiceTimer.Host;
using ServiceTimer.Remote;

namespace ServiceTimer.Kiosk;

/// <summary>The control pages on the kiosk itself. It needs no account.</summary>
public sealed partial class SettingsWindow : Window
{
    public SettingsWindow(HostRuntime host)
    {
        InitializeComponent();
        Bar.Title = Strings.KioskSettings;
        this.Prepare(Bar, 1160, 820);
        var session = new ControlSession(host.Local, new AuthStatus(true, false, false, null, "admin")) { PairingLink = () => PairingLinkAsync(host) };
        var shell = new ControlShell(session, this.BringToFront);
        Pages.Content = shell;
        Bar.PaneToggleRequested += (_, _) => shell.TogglePane();
        Closed += (_, _) => shell.Close();
        shell.Loaded += (_, _) => session.Attempt(async () =>
        {
            // Without an administrator nobody else could use this kiosk.
            if ((await AuthStatus.LoadAsync(host.Local)).SetupRequired) await SetupDialog.ShowAsync(Root, host.Local, this.BringToFront);
        });
    }

    private static async Task<string?> PairingLinkAsync(HostRuntime host)
    {
        if ((await host.DisplayAsync()).Locator is { } link) return link;
        // While a service runs, the link exists only when the screens show it.
        await host.Local.PostAsync("pairing/showqr");
        return (await host.DisplayAsync()).Locator;
    }
}

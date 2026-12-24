using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using ServiceTimer.Controls;
using ServiceTimer.Remote;
using Windows.Graphics;

namespace ServiceTimer.RemoteApp;

/// <summary>Moves between the list of kiosks, signing in, and the controls of one kiosk.</summary>
public sealed partial class MainWindow : Window
{
    private readonly SavedKiosks saved = new(new ProtectedStore(AppData.Remote));
    private readonly KioskFinder finder = new();
    private RemoteConnection? connection;
    private ControlSession? session;
    private ControlShell? shell;

    public MainWindow()
    {
        InitializeComponent();
        this.Prepare(Bar, "Service Timer Remote", 1160, 820);
        Bar.PaneToggleRequested += (_, _) => shell?.TogglePane();
        CompactButton.Click += (_, _) => ShowCompact(CompactButton.IsChecked == true);
        Closed += (_, _) =>
        {
            Disconnect();
            finder.Dispose();
        };
        ShowKiosks(openLast: true);
    }

    private void Disconnect()
    {
        if (CompactButton.IsChecked == true) ShowCompact(false);
        shell?.Close();
        shell = null;
        session = null;
        connection?.Dispose();
        connection = null;
        Bar.Subtitle = "";
        Bar.IsPaneToggleButtonVisible = false;
        CompactButton.Visibility = Visibility.Collapsed;
    }

    private void ShowKiosks(bool openLast = false)
    {
        Disconnect();
        var page = new KiosksPage(saved, finder, OpenAsync);
        Pages.Content = page;
        if (openLast && saved.Items.FirstOrDefault() is { Cookie: not null } last) page.Open(last);
    }

    /// <summary>Shows the kiosk's controls, or asks for an account first.</summary>
    /// <param name="setupToken">From a pairing link, when the kiosk has no administrator yet.</param>
    private async Task OpenAsync(SavedKiosk kiosk, string? setupToken = null)
    {
        Disconnect();
        var link = new RemoteConnection(kiosk.Id, kiosk.Address, kiosk.Cookie, () => finder.Addresses(kiosk.Id).Append(kiosk.Address));
        connection = link;
        link.Changed += () => saved.Save(kiosk with { Address = link.Address, Cookie = link.Cookie });
        link.SignedOut += () => { if (connection == link && shell != null) ShowSignIn(kiosk, link, null, "Your session ended. Sign in again."); };
        var account = await AuthStatus.LoadAsync(link);
        if (connection != link) return;
        if (account.Authenticated) ShowControls(kiosk, link, account);
        else if (account.SetupRequired && setupToken == null)
        {
            throw new KioskException(403, "This kiosk has no administrator yet. Finish setup on the kiosk, or paste the pairing link it shows.");
        }
        else ShowSignIn(kiosk, link, setupToken, "");
    }

    private void ShowSignIn(SavedKiosk kiosk, RemoteConnection link, string? setupToken, string message)
    {
        if (CompactButton.IsChecked == true) ShowCompact(false);
        shell?.Close();
        shell = null;
        CompactButton.Visibility = Visibility.Collapsed;
        Bar.IsPaneToggleButtonVisible = false;
        Bar.Subtitle = kiosk.Name;
        Pages.Content = new SignInPage(kiosk.Name, link, setupToken != null, message, async (username, password) =>
        {
            if (setupToken != null) await KioskAccounts.CreateAdministratorAsync(link, username, password, setupToken);
            else await KioskAccounts.SignInAsync(link, username, password);
            if (connection != link) return;
            ShowControls(kiosk, link, await AuthStatus.LoadAsync(link));
            if (setupToken != null) await SetupDialog.ShowAsync(Root, link, this.BringToFront);
        }, () => ShowKiosks());
    }

    private void ShowControls(SavedKiosk kiosk, RemoteConnection link, AuthStatus account)
    {
        session = new ControlSession(link, account);
        shell = new ControlShell(session, this.BringToFront);
        shell.AddFooter("Switch kiosk", "\uE8AB", () => ShowKiosks());
        shell.AddFooter("Sign out " + account.Username, "\uF3B1", SignOut);
        Pages.Content = shell;
        Bar.Subtitle = kiosk.Name;
        Bar.IsPaneToggleButtonVisible = true;
        CompactButton.Visibility = Visibility.Visible;
    }

    private async void SignOut()
    {
        if (connection is not { } link) return;
        try { await link.PostAsync("auth/logout"); }
        catch (KioskException error) { AppLog.Write("Could not sign out on the kiosk", error); }
        link.Forget();
        if (connection == link) ShowKiosks();
    }

    private void ShowCompact(bool compact)
    {
        CompactButton.IsChecked = compact;
        if (compact && shell != null && session != null)
        {
            var scale = Root.XamlRoot.RasterizationScale;
            var presenter = CompactOverlayPresenter.Create();
            presenter.InitialSize = CompactOverlaySize.Medium;
            AppWindow.SetPresenter(presenter);
            AppWindow.Resize(new SizeInt32((int)(400 * scale), (int)(260 * scale)));
            Bar.IsPaneToggleButtonVisible = false;
            Pages.Content = new CompactTimer(session, shell.Timer);
            return;
        }
        AppWindow.SetPresenter(AppWindowPresenterKind.Overlapped);
        if (shell == null) return;
        Bar.IsPaneToggleButtonVisible = true;
        Pages.Content = shell;
    }
}

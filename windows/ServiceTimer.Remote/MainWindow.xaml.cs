using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using ServiceTimer.Controls;
using ServiceTimer.Remote;
using Windows.Graphics;

namespace ServiceTimer.RemoteApp;

/// <summary>Moves between the list of kiosks, signing in, and the controls of one kiosk.</summary>
public sealed partial class MainWindow : Window
{
    private static readonly ProtectedStore Store = new(AppData.Remote);
    private readonly RemoteAccount account = new(Store);
    private readonly SavedKiosks saved = new(Store);
    private readonly KioskFinder finder = new();
    private RemoteConnection? connection;
    private ControlSession? session;
    private ControlShell? shell;
    private bool compact;
    private RectInt32 fullArea;

    public MainWindow()
    {
        InitializeComponent();
        this.Prepare(Bar, 1160, 820);
        Bar.PaneToggleRequested += (_, _) => shell?.TogglePane();
        CompactButton.Click += (_, _) => ShowCompact(true);
        Closed += (_, _) =>
        {
            Disconnect();
            finder.Dispose();
        };
        if (account.Chosen) ShowKiosks(openLast: true);
        else ShowWelcome();
    }

    private void ShowWelcome()
    {
        Disconnect();
        Pages.Content = new WelcomePage(account, () =>
        {
            this.BringToFront();
            ShowKiosks();
        });
    }

    /// <summary>Signs out of Planning Center on this computer and on the kiosks, then asks again.</summary>
    private void ChangeAccount()
    {
        foreach (var kiosk in saved.ForgetPlanningCenter().Where(item => item.Cookie != null)) _ = EndSessionAsync(kiosk);
        account.Clear();
        ShowWelcome();
    }

    private static async Task EndSessionAsync(SavedKiosk kiosk)
    {
        using var link = new RemoteConnection(kiosk.Id, kiosk.Address, kiosk.Cookie);
        try { await link.PostAsync("auth/logout"); }
        catch (KioskException error) { AppLog.Write("Could not sign out on a kiosk", error); }
    }

    private void Disconnect()
    {
        if (compact) ShowCompact(false);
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
        var page = new KiosksPage(account, saved, finder, OpenAsync, ChangeAccount);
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
        link.Changed += () => saved.Save((saved.Find(kiosk.Id) ?? kiosk) with { Address = link.Address, Cookie = link.Cookie });
        link.SignedOut += () => { if (connection == link && shell != null) ShowSignIn(kiosk, link, true, null, "Your session ended. Sign in again."); };
        var status = await AuthStatus.LoadAsync(link);
        if (connection != link) return;
        if (status.Authenticated) ShowControls(kiosk, link, status);
        else if (status.SetupRequired && setupToken == null)
        {
            throw new KioskException(403, "This kiosk has no administrator yet. Finish setup on the kiosk, or paste the pairing link it shows.");
        }
        else
        {
            var refused = account.Person != null && !status.PlanningCenter && setupToken == null;
            ShowSignIn(kiosk, link, status.PlanningCenter, setupToken, refused ? "This kiosk is not connected to Planning Center yet. Use a kiosk account." : "");
        }
    }

    /// <param name="offered">The kiosk accepts Planning Center accounts. If that has changed, it says so.</param>
    private void ShowSignIn(SavedKiosk kiosk, RemoteConnection link, bool offered, string? setupToken, string message)
    {
        if (compact) ShowCompact(false);
        shell?.Close();
        shell = null;
        CompactButton.Visibility = Visibility.Collapsed;
        Bar.IsPaneToggleButtonVisible = false;
        Bar.Subtitle = kiosk.Name;
        Pages.Content = new SignInPage(new SignInRequest(kiosk.Name, link.Address, offered ? account.Person : null)
        {
            Way = account.WayFor(offered, saved.Find(kiosk.Id)?.Way),
            Setup = setupToken != null,
            Message = message,
            WithKioskAccount = async (username, password) =>
            {
                if (setupToken != null) await KioskAccounts.CreateAdministratorAsync(link, username, password, setupToken);
                else await KioskAccounts.SignInAsync(link, username, password);
                await SignedInAsync(kiosk, link, SignInWay.KioskAccount);
                if (setupToken != null && connection == link) await SetupDialog.ShowAsync(Root, link, this.BringToFront);
            },
            WithPlanningCenter = async cancel =>
            {
                await PlanningCenterSignIn.SignInAsync(link, cancel);
                this.BringToFront();
                await SignedInAsync(kiosk, link, SignInWay.PlanningCenter);
            },
            Back = () => ShowKiosks(),
        });
    }

    private async Task SignedInAsync(SavedKiosk kiosk, RemoteConnection link, SignInWay way)
    {
        if (saved.Find(kiosk.Id) is { } item) saved.Save(item with { Way = way });
        var status = await AuthStatus.LoadAsync(link);
        if (connection == link) ShowControls(kiosk, link, status);
    }

    private void ShowControls(SavedKiosk kiosk, RemoteConnection link, AuthStatus status)
    {
        session = new ControlSession(link, status);
        shell = new ControlShell(session, this.BringToFront);
        shell.AddFooter("Switch kiosk", "\uE8AB", () => ShowKiosks());
        shell.AddFooter("Sign out " + status.Username, "\uF3B1", SignOut);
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

    private void ShowCompact(bool wanted)
    {
        compact = wanted && shell != null && session != null;
        // Windows puts its own close button there in a compact window.
        CompactButton.Visibility = compact ? Visibility.Collapsed : Visibility.Visible;
        if (compact)
        {
            var scale = Root.XamlRoot.RasterizationScale;
            fullArea = new RectInt32(AppWindow.Position.X, AppWindow.Position.Y, AppWindow.Size.Width, AppWindow.Size.Height);
            var presenter = CompactOverlayPresenter.Create();
            presenter.InitialSize = CompactOverlaySize.Medium;
            AppWindow.SetPresenter(presenter);
            AppWindow.Resize(new SizeInt32((int)(400 * scale), (int)(260 * scale)));
            Bar.IsPaneToggleButtonVisible = false;
            Pages.Content = new CompactTimer(session!, shell!.Timer, () => ShowCompact(false));
            return;
        }
        AppWindow.SetPresenter(AppWindowPresenterKind.Overlapped);
        AppWindow.MoveAndResize(fullArea);
        if (shell == null) return;
        Bar.IsPaneToggleButtonVisible = true;
        Pages.Content = shell;
    }
}

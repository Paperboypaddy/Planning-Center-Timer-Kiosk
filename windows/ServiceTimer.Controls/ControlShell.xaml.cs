using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;

namespace ServiceTimer.Controls;

/// <summary>
/// Navigation and the control pages for one kiosk. Both apps show it in their
/// window, so they look and behave the same.
/// </summary>
public sealed partial class ControlShell : UserControl
{
    private static readonly TimeSpan StateEvery = TimeSpan.FromSeconds(5);
    private readonly ControlSession session;
    private readonly Action returned;
    private readonly DispatcherTimer poll = new() { Interval = TimeSpan.FromMilliseconds(250) };
    private readonly DispatcherTimer hideMessage = new();
    private readonly ShortcutHandler shortcuts;
    private IControlPage? page;
    private bool polling;
    private int failures;
    private long nextState, nextPage;

    public TimerSession Timer { get; }

    /// <param name="returned">Brings the window back after a browser sign-in.</param>
    public ControlShell(ControlSession session, Action returned)
    {
        this.session = session;
        this.returned = returned;
        Timer = new TimerSession(session.Kiosk);
        InitializeComponent();
        shortcuts = new ShortcutHandler(session, Timer);
        ServicesItem.Visibility = PlanningCenterItem.Visibility = DevicesItem.Visibility = AccountsItem.Visibility = Ui.Visible(session.IsAdministrator);

        session.StateChanged += () =>
        {
            PresenterItem.Visibility = Ui.Visible(session.IsAdministrator && session.State.SupportsCues);
            if (PresenterItem.Visibility == Visibility.Collapsed && page is PresenterPage) Navigation.SelectedItem = TimerItem;
            page?.Update();
        };
        PresenterItem.Visibility = Ui.Visible(session.IsAdministrator && session.State.SupportsCues);
        session.Notified += Notify;
        hideMessage.Tick += (_, _) => { hideMessage.Stop(); MessageBar.IsOpen = false; };
        poll.Tick += async (_, _) => await PollAsync();
        PreviewKeyDown += (_, args) => { if (page is TimerPage) shortcuts.Handle(args, XamlRoot); };
        Loaded += (_, _) => { nextState = nextPage = 0; poll.Start(); };
        Unloaded += (_, _) => poll.Stop();
        Navigation.SelectedItem = TimerItem;
    }

    /// <summary>Items below the pages, such as signing out.</summary>
    public void AddFooter(string text, string glyph, Action action)
    {
        var item = new NavigationViewItem { Content = text, Icon = new FontIcon { Glyph = glyph }, SelectsOnInvoked = false };
        item.Tapped += (_, _) => action();
        item.KeyDown += (_, args) =>
        {
            if (args.Key is not (Windows.System.VirtualKey.Enter or Windows.System.VirtualKey.Space)) return;
            args.Handled = true;
            action();
        };
        Navigation.FooterMenuItems.Add(item);
    }

    public void TogglePane() => Navigation.IsPaneOpen = !Navigation.IsPaneOpen;

    /// <summary>Stops the page's work before the shell is discarded.</summary>
    public void Close()
    {
        poll.Stop();
        page?.Closed();
    }

    private void OnSelected(NavigationView sender, NavigationViewSelectionChangedEventArgs args)
    {
        if (args.SelectedItem is not NavigationViewItem { Tag: string tag }) return;
        page?.Closed();
        page = tag switch
        {
            "services" => new ServicesPage(session),
            "presenter" => new PresenterPage(session),
            "planning-center" => new PlanningCenterPage(session, returned),
            "devices" => new DevicesPage(session),
            "accounts" => new AccountsPage(session),
            _ => new TimerPage(session, Timer),
        };
        PageHost.Content = page;
        page.Update();
        nextPage = 0;
    }

    private async Task PollAsync()
    {
        var now = Environment.TickCount64;
        if (polling || page is not { } current || (now < nextState && now < nextPage)) return;
        polling = true;
        try
        {
            if (now >= nextState)
            {
                nextState = now + (long)StateEvery.TotalMilliseconds;
                await session.RefreshStateAsync();
            }
            if (now >= nextPage)
            {
                nextPage = now + (long)current.Every.TotalMilliseconds;
                await current.RefreshAsync();
            }
            failures = 0;
            ConnectionBar.IsOpen = false;
        }
        catch (Exception reason)
        {
            var error = KioskException.Explain(reason);
            // One lost answer is normal on Wi-Fi.
            if (++failures >= 2)
            {
                ConnectionBar.Title = error.Status == 0 ? Strings.Reconnecting : Strings.KioskProblem;
                ConnectionBar.Message = error.Message;
                ConnectionBar.IsOpen = true;
            }
            nextState = nextPage = Environment.TickCount64 + Math.Min(8000, 750L << Math.Min(failures, 4));
        }
        finally { polling = false; }
    }

    private void Notify(string text, bool error)
    {
        MessageBar.Severity = error ? InfoBarSeverity.Error : InfoBarSeverity.Success;
        MessageBar.Message = text;
        MessageBar.IsOpen = true;
        hideMessage.Interval = TimeSpan.FromSeconds(error ? 8 : 4);
        hideMessage.Stop();
        hideMessage.Start();
    }
}

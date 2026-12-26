using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml.Media;
using ServiceTimer.Controls;
using ServiceTimer.Host;
using Windows.Foundation;
using Windows.System;

namespace ServiceTimer.Kiosk;

/// <summary>The full-screen timer. A small menu appears when someone uses the mouse or presses Esc.</summary>
public sealed partial class KioskWindow : Window
{
    private static readonly TimeSpan MenuStays = TimeSpan.FromSeconds(6);
    private readonly DispatcherTimer poll = new() { Interval = TimeSpan.FromMilliseconds(750) };
    private readonly DispatcherTimer tick = new() { Interval = TimeSpan.FromMilliseconds(100) };
    private readonly DispatcherTimer hideMenu = new() { Interval = MenuStays };
    private readonly Action openSettings;
    private readonly bool windowed;
    private HostRuntime? host;
    private TimerSession? timer;
    private DisplaySnapshot? snapshot;
    private Point pointer;
    private bool active, polling, dialog;
    private string? failure;
    private string drawnMenu = "";

    public KioskWindow(bool windowed, Action openSettings)
    {
        this.windowed = windowed;
        this.openSettings = openSettings;
        InitializeComponent();
        Root.Background = Screen.Backdrop;
        AppWindow.SetIcon(AppWindows.Icon);
        if (windowed) AppWindow.Resize(new Windows.Graphics.SizeInt32(1280, 760));
        AppWindow.Closing += (_, args) =>
        {
            // Closing the window leaves the kiosk running for phones and displays.
            args.Cancel = true;
            Hide();
        };
        Screen.Draw(new DisplaySnapshot { View = new DisplayView { Screen = "start", Eyebrow = "Service Timer", Title = Strings.Starting } });

        Activated += (_, args) => active = args.WindowActivationState != WindowActivationState.Deactivated;
        poll.Tick += async (_, _) => await PollAsync();
        tick.Tick += (_, _) => { if (snapshot != null) Screen.Draw(snapshot); };
        hideMenu.Tick += (_, _) => CloseMenu();
        SetupButton.Click += (_, _) => Attempt(SetUpAsync);
        Root.PointerMoved += (_, args) => OnPointer(args.GetCurrentPoint(Root).Position);
        Root.PointerPressed += (_, _) => OpenMenu();
        Root.KeyDown += OnKey;
    }

    public bool IsShown => AppWindow.IsVisible;

    public void Start(HostRuntime runtime)
    {
        host = runtime;
        timer = new TimerSession(runtime.Local);
        timer.Changed += DrawMenu;
        poll.Start();
        tick.Start();
        _ = PollAsync();
    }

    public void Fail(string message)
    {
        failure = message;
        Screen.Draw(new DisplaySnapshot { View = new DisplayView { Screen = "error", Eyebrow = "Service Timer", Title = Strings.ErrorHeading, Message = message } });
    }

    public void Show()
    {
        if (!windowed && AppWindow.Presenter.Kind != AppWindowPresenterKind.FullScreen) AppWindow.SetPresenter(AppWindowPresenterKind.FullScreen);
        this.BringToFront();
        Native.SetThreadExecutionState(Native.ES_CONTINUOUS | Native.ES_SYSTEM_REQUIRED | Native.ES_DISPLAY_REQUIRED);
        if (!windowed) Screen.ShowCursor(false);
        Root.Focus(FocusState.Programmatic);
    }

    // Esc only arrives while something in the window has the focus. Taking it
    // also brings the window forward, so not while the settings are in use.
    private void TakeKeys()
    {
        if (active) Root.Focus(FocusState.Programmatic);
    }

    public void Hide()
    {
        CloseMenu();
        Screen.ShowCursor(true);
        AppWindow.Hide();
        // The display may sleep now, but the computer still serves the other screens.
        Native.SetThreadExecutionState(Native.ES_CONTINUOUS | Native.ES_SYSTEM_REQUIRED);
    }

    private async Task PollAsync()
    {
        if (polling || host == null) return;
        polling = true;
        try
        {
            snapshot = await host.DisplayAsync();
            var offer = snapshot.View.Screen is "setup" or "signin";
            SetupButton.Visibility = offer && !dialog ? Visibility.Visible : Visibility.Collapsed;
            // Keeps the wide button off the text at the bottom of the screen.
            Screen.Margin = new Thickness(0, 0, 0, offer ? 72 : 0);
            Screen.Draw(snapshot);
            if (Menu.Visibility == Visibility.Visible) await timer!.RefreshAsync();
        }
        catch (Exception error) { AppLog.Write("The kiosk screen could not update", error); }
        finally { polling = false; }
    }

    // --- Menu ---

    private void OnPointer(Point at)
    {
        // Windows also sends a move when something changes under a resting mouse.
        var moved = Math.Abs(at.X - pointer.X) + Math.Abs(at.Y - pointer.Y) > 2;
        var first = pointer == default;
        pointer = at;
        if (moved && !first && active) OpenMenu();
    }

    private void OnKey(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key != VirtualKey.Escape)
        {
            if (Menu.Visibility == Visibility.Visible) KeepMenu();
            return;
        }
        args.Handled = true;
        if (Menu.Visibility == Visibility.Visible) CloseMenu();
        else OpenMenu(focus: true);
    }

    private async void OpenMenu(bool focus = false)
    {
        Screen.ShowCursor(true);
        KeepMenu();
        if (dialog || Menu.Visibility == Visibility.Visible) return;
        Menu.Visibility = Visibility.Visible;
        DrawMenu();
        if (focus) (MenuItems.Children.FirstOrDefault() as Control)?.Focus(FocusState.Keyboard);
        if (timer == null) return;
        try { await timer.RefreshAsync(); }
        catch (Exception error) { AppLog.Write("The timer could not be read", error); }
    }

    private void KeepMenu()
    {
        hideMenu.Stop();
        hideMenu.Start();
    }

    private void CloseMenu()
    {
        hideMenu.Stop();
        Menu.Visibility = Visibility.Collapsed;
        if (!dialog) TakeKeys();
        if (!windowed && !dialog && IsShown) Screen.ShowCursor(false);
    }

    private void DrawMenu()
    {
        if (Menu.Visibility != Visibility.Visible) return;
        // New buttons only when something changed, or a click could hit one that is being replaced.
        var state = timer?.Timer;
        var key = $"{failure},{host != null},{snapshot?.SetupRequired},{snapshot?.PcoConnected},{state?.Loaded},{state?.Held},{state?.Running},{state?.Rules(false).Next},{state?.Control?.Revision}";
        if (key == drawnMenu) return;
        drawnMenu = key;
        var focused = (FocusManager.GetFocusedElement(Root.XamlRoot) as FrameworkElement)?.Tag as string;
        MenuItems.Children.Clear();
        if (failure == null && host != null && snapshot is { } now)
        {
            if (timer != null && state is { Loaded: true })
            {
                var rules = state.Rules(false);
                if (state.Held) Add(Strings.ReleaseHold, "\uE72E", () => timer.SendAsync("releaseHold"), rules.Hold, stay: true);
                else
                {
                    Add(state.Running ? Strings.Pause : Strings.Start, state.Running ? "\uE769" : "\uE768", timer.ToggleAsync, rules.Play, stay: true);
                    Add(Strings.NextItem, "\uE893", () => timer.MoveAsync(1), rules.Next, stay: true);
                    Add(Strings.EmergencyHold, "\uE7BA", () => timer.SendAsync("hold"), stay: true);
                }
                MenuItems.Children.Add(new MenuFlyoutSeparator());
            }
            if (now.SetupRequired || !now.PcoConnected) Add(Strings.SignInHere, "\uE77B", SetUpAsync);
            else Add(Strings.ChooseService, "\uE787", SetUpAsync, state?.Rules(false).Load == true);
            if (!now.SetupRequired) Add(Strings.ShowPhoneQr, "\uED14", () => host.Local.PostAsync("pairing/showqr"));
            Add(Strings.AllSettings, "\uE713", () => { openSettings(); return Task.CompletedTask; });
        }
        Add(Strings.CloseScreen, "\uE711", () => { Hide(); return Task.CompletedTask; });
        if (focused != null) (MenuItems.Children.OfType<Button>().FirstOrDefault(item => item.Tag as string == focused))?.Focus(FocusState.Keyboard);
    }

    /// <param name="stay">Keeps the menu open, for controls that are used repeatedly.</param>
    private void Add(string text, string glyph, Func<Task> action, bool enabled = true, bool stay = false)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        row.Children.Add(new FontIcon { Glyph = glyph, FontSize = 16 });
        row.Children.Add(new TextBlock { Text = text });
        var button = new Button
        {
            Content = row, Tag = text, IsEnabled = enabled, MinHeight = 40,
            HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Left,
            Background = new SolidColorBrush(Microsoft.UI.Colors.Transparent), BorderThickness = new Thickness(0),
        };
        AutomationProperties.SetName(button, text);
        button.Click += (_, _) =>
        {
            if (stay) OpenMenu();
            else CloseMenu();
            Attempt(action);
        };
        MenuItems.Children.Add(button);
    }

    // --- Actions ---

    private Task SetUpAsync() => WithDialog(() => SetupDialog.ShowAsync(Root, host!.Local, this.BringToFront));

    private async Task WithDialog(Func<Task> show)
    {
        dialog = true;
        CloseMenu();
        Screen.ShowCursor(true);
        SetupButton.Visibility = Visibility.Collapsed;
        try { await show(); }
        finally
        {
            dialog = false;
            if (!windowed && IsShown) Screen.ShowCursor(false);
            TakeKeys();
            await PollAsync();
        }
    }

    private async void Attempt(Func<Task> action)
    {
        try
        {
            await action();
            await PollAsync();
        }
        catch (Exception error)
        {
            await WithDialog(() => Dialogs.ShowAsync(new ContentDialog { Title = Strings.ErrorHeading, Content = KioskException.Explain(error).Message, CloseButtonText = Strings.Close }, Root));
        }
    }
}

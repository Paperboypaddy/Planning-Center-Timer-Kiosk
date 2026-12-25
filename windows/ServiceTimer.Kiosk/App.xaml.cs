using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using ServiceTimer.Controls;
using ServiceTimer.Host;

namespace ServiceTimer.Kiosk;

/// <summary>
/// The kiosk keeps running in the notification area when its screen is closed,
/// because phones and displays depend on it.
/// </summary>
public sealed partial class App : Application
{
    private readonly DispatcherQueue ui = DispatcherQueue.GetForCurrentThread();
    private SingleInstance? instance;
    private HostRuntime? host;
    private KioskAnnouncement? announcement;
    private TrayIcon? tray;
    private KioskWindow? kiosk;
    private SettingsWindow? settings;

    public App()
    {
        AppLog.Open(AppData.Kiosk, "service-timer.log");
        AppDomain.CurrentDomain.UnhandledException += (_, args) => AppLog.WriteCrash((Exception)args.ExceptionObject);
        UnhandledException += (_, args) => AppLog.WriteCrash(args.Exception);
        InitializeComponent();
        DispatcherShutdownMode = DispatcherShutdownMode.OnExplicitShutdown;
    }

    protected override async void OnLaunched(LaunchActivatedEventArgs args)
    {
        instance = new SingleInstance("ServiceTimer.Kiosk");
        if (!instance.IsFirst)
        {
            Exit();
            return;
        }
        // Opened after the click is handled, or the kiosk window takes the focus back and covers it.
        kiosk = new KioskWindow(windowed: Environment.GetCommandLineArgs().Contains("--windowed"),
            () => ui.TryEnqueue(DispatcherQueuePriority.Low, OpenSettings));
        kiosk.Show();
        instance.OnShow(() => ui.TryEnqueue(kiosk.Show));
        tray = new TrayIcon("Service Timer", AppWindows.Icon, ShowTrayMenu, kiosk.Show);

        try { host = await Task.Run(() => HostRuntime.StartAsync(AppData.Kiosk)); }
        catch (Exception error)
        {
            AppLog.Write("The kiosk could not start", error);
            kiosk.Fail("Service Timer could not start. Restart this computer, or install the app again. Details are in the log.");
            return;
        }
        if (host.Port != 0) announcement = new KioskAnnouncement(host.Port);
        kiosk.Start(host);
    }

    private void OpenSettings()
    {
        if (host == null) return;
        if (settings == null)
        {
            settings = new SettingsWindow(host);
            settings.Closed += (_, _) => settings = null;
        }
        settings.BringToFront();
    }

    private void ShowTrayMenu()
    {
        var shown = kiosk!.IsShown;
        tray!.Menu(
            (shown ? "Hide kiosk screen" : "Show kiosk screen", true, shown ? kiosk.Hide : kiosk.Show),
            ("Settings", host != null, OpenSettings),
            ("", false, () => { }),
            ("Quit", true, Quit));
    }

    private async void Quit()
    {
        tray?.Dispose();
        settings?.Close();
        kiosk?.Hide();
        announcement?.Dispose();
        if (host != null) await host.DisposeAsync();
        instance?.Dispose();
        Exit();
    }
}

using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml;
using ServiceTimer.Controls;

namespace ServiceTimer.RemoteApp;

public sealed partial class App : Application
{
    private SingleInstance? instance;
    private MainWindow? window;

    public App()
    {
        AppLog.Open(AppData.Remote, "service-timer.log");
        AppDomain.CurrentDomain.UnhandledException += (_, args) => AppLog.WriteCrash((Exception)args.ExceptionObject);
        UnhandledException += (_, args) => AppLog.WriteCrash(args.Exception);
        InitializeComponent();
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        instance = new SingleInstance("ServiceTimer.Remote");
        if (!instance.IsFirst)
        {
            Exit();
            return;
        }
        var ui = DispatcherQueue.GetForCurrentThread();
        window = new MainWindow();
        window.Activate();
        instance.OnShow(() => ui.TryEnqueue(window.BringToFront));
    }
}

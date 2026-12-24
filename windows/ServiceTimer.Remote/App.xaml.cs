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
        InitializeComponent();
        UnhandledException += (_, args) => AppLog.Write("Unexpected error", args.Exception);
    }

    protected override void OnLaunched(LaunchActivatedEventArgs args)
    {
        instance = new SingleInstance("ServiceTimer.Remote");
        if (!instance.IsFirst)
        {
            Exit();
            return;
        }
        AppLog.Open(AppData.Remote, "service-timer.log");
        var ui = DispatcherQueue.GetForCurrentThread();
        window = new MainWindow();
        window.Activate();
        instance.OnShow(() => ui.TryEnqueue(window.BringToFront));
    }
}

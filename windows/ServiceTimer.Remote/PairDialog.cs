using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using ServiceTimer.Controls;
using ServiceTimer.Remote;

namespace ServiceTimer.RemoteApp;

/// <summary>
/// The person compares five symbols with the kiosk screen. They come from the
/// kiosk's certificate, so equal symbols mean nobody sits in between.
/// </summary>
internal sealed partial class PairDialog : ContentDialog
{
    private readonly KioskEndpoint kiosk;
    private readonly TextBlock symbols = new() { FontFamily = new FontFamily("Segoe UI Emoji"), FontSize = 44, HorizontalAlignment = HorizontalAlignment.Center };
    private readonly TextBlock time = new() { HorizontalAlignment = HorizontalAlignment.Center, Opacity = .8 };
    private readonly InfoBar error = new() { Severity = InfoBarSeverity.Error, IsClosable = false };
    private readonly DispatcherTimer clock = new() { Interval = TimeSpan.FromMilliseconds(250) };
    private PairPrompt? prompt;
    private bool paired;
    private bool busy;

    private PairDialog(KioskEndpoint kiosk)
    {
        this.kiosk = kiosk;
        Title = "Compare five symbols";
        PrimaryButtonText = "They match";
        CloseButtonText = "Cancel";
        DefaultButton = ContentDialogButton.Primary;
        AutomationProperties.SetAutomationId(symbols, "PairSymbols");
        var panel = new StackPanel { Spacing = 16, Width = 400 };
        panel.Children.Add(new TextBlock { Text = "Look at the kiosk screen. Continue only if it shows the same symbols in the same order.", TextWrapping = TextWrapping.Wrap });
        panel.Children.Add(symbols);
        panel.Children.Add(time);
        panel.Children.Add(error);
        Content = panel;
        clock.Tick += (_, _) => Tick();
        Loaded += (_, _) => { clock.Start(); _ = StartAsync(); };
        Closing += OnClosing;
        PrimaryButtonClick += OnPrimary;
    }

    /// <returns>True when the person confirmed and the kiosk agreed.</returns>
    public static async Task<bool> ConfirmAsync(FrameworkElement owner, KioskEndpoint kiosk)
    {
        var dialog = new PairDialog(kiosk);
        await Dialogs.ShowAsync(dialog, owner);
        return dialog.paired;
    }

    private async Task StartAsync()
    {
        busy = true;
        error.IsOpen = false;
        prompt = null;
        symbols.Text = "";
        time.Text = "Asking the kiosk…";
        PrimaryButtonText = "They match";
        try
        {
            prompt = await Pairing.StartAsync(kiosk);
            symbols.Text = prompt.Symbols;
            Tick();
        }
        catch (Exception reason)
        {
            time.Text = "";
            Fail(KioskException.Explain(reason).Message);
        }
        busy = false;
    }

    private void Fail(string message)
    {
        prompt = null;
        PrimaryButtonText = "Try again";
        error.Message = message;
        error.IsOpen = true;
    }

    private void Tick()
    {
        if (prompt == null) return;
        time.Text = $"{prompt.SecondsLeft} seconds left";
        if (prompt.SecondsLeft > 0) return;
        symbols.Text = time.Text = "";
        Fail("The symbols expired.");
    }

    private async void OnPrimary(ContentDialog sender, ContentDialogButtonClickEventArgs args)
    {
        // Not by disabling the button: that would move the focus to Cancel.
        if (busy)
        {
            args.Cancel = true;
            return;
        }
        if (prompt is not { } current)
        {
            args.Cancel = true;
            await StartAsync();
            return;
        }
        var deferral = args.GetDeferral();
        busy = true;
        try
        {
            await Pairing.FinishAsync(current, true);
            paired = true;
        }
        catch (Exception error)
        {
            var reason = KioskException.Explain(error);
            args.Cancel = true;
            // The kiosk answers 409 until its own screen has shown the symbols.
            this.error.Message = reason.Status == 409 ? "The kiosk screen has not shown the symbols yet. Wait a moment and try again." : reason.Message;
            this.error.IsOpen = true;
        }
        finally
        {
            busy = false;
            deferral.Complete();
        }
    }

    private void OnClosing(ContentDialog sender, ContentDialogClosingEventArgs args)
    {
        if (args.Cancel) return;
        clock.Stop();
        if (!paired && prompt is { } open) _ = DeclineAsync(open);
    }

    // Takes the symbols off the kiosk screen at once instead of after 30 seconds.
    private static async Task DeclineAsync(PairPrompt prompt)
    {
        try { await Pairing.FinishAsync(prompt, false); }
        catch (KioskException) { }
    }
}

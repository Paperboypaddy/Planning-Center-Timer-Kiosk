using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using ServiceTimer.Remote;

namespace ServiceTimer.Controls;

/// <summary>
/// "Sign in on this computer": create the administrator, connect Planning
/// Center in the default browser, then choose a service. It starts at the first
/// step that is still missing.
/// </summary>
public sealed partial class SetupDialog : ContentDialog
{
    private readonly IKioskConnection kiosk;
    private readonly StackPanel panel = new() { Spacing = 12, Width = 440 };
    private readonly InfoBar error = new() { Severity = InfoBarSeverity.Error, IsClosable = false };
    private readonly Action returned;
    private Func<Task>? primary;
    private CancellationTokenSource signingIn = new();
    private bool busy;

    /// <param name="returned">Brings the window back after the browser has finished.</param>
    private SetupDialog(IKioskConnection kiosk, Action returned)
    {
        this.kiosk = kiosk;
        this.returned = returned;
        Content = panel;
        DefaultButton = ContentDialogButton.Primary;
        PrimaryButtonClick += (_, args) =>
        {
            args.Cancel = true;
            if (primary != null) Run(primary);
        };
        Closed += (_, _) => signingIn.Cancel();
    }

    public static async Task ShowAsync(FrameworkElement owner, IKioskConnection kiosk, Action returned)
    {
        var dialog = new SetupDialog(kiosk, returned);
        if ((await AuthStatus.LoadAsync(kiosk)).SetupRequired) dialog.CreateAdministrator();
        else if (!(await Plans.StatusAsync(kiosk)).Connected) dialog.PlanningCenter();
        else dialog.Run(dialog.ChooseServiceAsync);
        await Dialogs.ShowAsync(dialog, owner);
    }

    private void Step(string title, string text, string? button, Func<Task>? action, string close, params UIElement[] content)
    {
        Title = title;
        error.IsOpen = false;
        panel.Children.Clear();
        if (text != "") panel.Children.Add(new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap });
        foreach (var item in content) panel.Children.Add(item);
        panel.Children.Add(error);
        PrimaryButtonText = button ?? "";
        CloseButtonText = close;
        primary = action;
    }

    private async void Run(Func<Task> step)
    {
        // Disabling the button instead would move the focus to Cancel.
        if (busy) return;
        busy = true;
        error.IsOpen = false;
        try { await step(); }
        catch (OperationCanceledException) { }
        catch (Exception reason)
        {
            error.Message = KioskException.Explain(reason).Message;
            error.IsOpen = true;
        }
        finally { busy = false; }
    }

    private void CreateAdministrator()
    {
        var username = Dialogs.Text("Username");
        var password = Dialogs.Password("Password");
        var confirm = Dialogs.Password("Confirm password");
        Step("Create the kiosk administrator", "Phones use this account to control the timer. It is separate from Planning Center.",
            "Continue", async () =>
            {
                if (password.Password != confirm.Password) throw new KioskException(400, "The passwords do not match.");
                await KioskAccounts.CreateAdministratorAsync(kiosk, username.Text, password.Password);
                PlanningCenter();
            }, "Cancel", username, password, confirm);
    }

    private void PlanningCenter() =>
        Step("Connect Planning Center", "Service Timer reads your upcoming plans. Your Planning Center password is never shared with the kiosk.",
            "Sign in with Planning Center", SignInAsync, "Not now");

    private async Task SignInAsync()
    {
        signingIn = new CancellationTokenSource();
        Step("Finish in your browser", "Sign in to Planning Center and allow access. This window continues by itself.",
            null, null, "Cancel", new ProgressBar { IsIndeterminate = true });
        try { await PlanningCenterSignIn.RunAsync(kiosk, signingIn.Token); }
        catch
        {
            PlanningCenter();
            throw;
        }
        returned();
        await ChooseServiceAsync();
    }

    private async Task ChooseServiceAsync()
    {
        Step("Choose a service", "Loading upcoming plans…", null, null, "Close", new ProgressBar { IsIndeterminate = true });
        IReadOnlyList<UpcomingPlan> plans;
        try { plans = await Plans.UpcomingAsync(kiosk); }
        catch
        {
            Step("Choose a service", "", "Try again", ChooseServiceAsync, "Close");
            throw;
        }
        var list = new ListView { SelectionMode = ListViewSelectionMode.None, IsItemClickEnabled = true, MaxHeight = 360 };
        AutomationProperties.SetName(list, "Upcoming plans");
        foreach (var plan in plans)
        {
            var row = new StackPanel { Padding = new Thickness(0, 8, 0, 8) };
            row.Children.Add(new TextBlock { Text = plan.Name, TextWrapping = TextWrapping.Wrap });
            row.Children.Add(new TextBlock { Text = plan.When, Style = Ui.Resource<Style>("CaptionTextBlockStyle"), Opacity = .8 });
            AutomationProperties.SetName(row, plan.Name);
            row.Tag = plan;
            list.Items.Add(row);
        }
        list.ItemClick += (_, args) => Run(async () =>
        {
            list.IsEnabled = false;
            try
            {
                await Plans.LoadAsync(kiosk, (UpcomingPlan)((FrameworkElement)args.ClickedItem).Tag);
                Hide();
            }
            finally { list.IsEnabled = true; }
        });
        Step("Choose a service", plans.Count == 0 ? "There are no upcoming plans in Planning Center." : "", null, null, "Close", list);
    }
}

using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public sealed partial class PlanningCenterPage : CardPage
{
    private readonly StackPanel content = Group();
    private readonly Action returned;
    private CancellationTokenSource? signingIn;

    /// <param name="returned">Brings the window back after the browser has finished.</param>
    public PlanningCenterPage(ControlSession session, Action returned)
        : base(session, "Planning Center", Strings.PlanningCenterAccount)
    {
        this.returned = returned;
        Body.Children.Add(content);
    }

    public override void Closed() => signingIn?.Cancel();

    public override void Update()
    {
        var status = Session.PlanningCenter;
        if (signingIn != null)
        {
            content.Show(Ui.Card(Strings.FinishInBrowser, Strings.BrowserPage,
                new ProgressRing { IsActive = true, Width = 20, Height = 20 },
                Ui.Button(Strings.Cancel, Strings.CancelSignIn, (_, _) => signingIn?.Cancel())));
            return;
        }
        if (status.Connected)
        {
            content.Show(Action(status.Organization ?? "Planning Center", Strings.Connected, Strings.Disconnect, DisconnectAsync));
            return;
        }
        content.Children.Clear();
        if (status.LegacyKey) content.Children.Add(Ui.Card(Strings.LegacyKey, Strings.ReplaceKey));
        content.Children.Add(Action(Strings.OnComputer, Strings.OpensBrowser, Strings.SignInPlanningCenter, SignInAsync, accent: true));
        content.Children.Add(Action(Strings.OnPhone, Strings.ScanPhone, Strings.ShowCode, ShowCodeAsync));
    }

    private async Task SignInAsync()
    {
        signingIn = new CancellationTokenSource();
        Update();
        try
        {
            await PlanningCenterSignIn.RunAsync(Session.Kiosk, signingIn.Token);
            returned();
            Session.Notify(Strings.PlanningCenterConnected);
        }
        finally
        {
            signingIn = null;
            await Session.RefreshStateAsync();
            Update();
        }
    }

    private async Task DisconnectAsync()
    {
        if (await Dialogs.ConfirmAsync(this, Strings.DisconnectConfirm, Strings.DisconnectDescription, Strings.Disconnect,
            () => Session.Kiosk.PostAsync("pco/oauth/disconnect"))) await Session.RefreshStateAsync();
    }
}

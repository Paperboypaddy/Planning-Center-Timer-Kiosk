using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public sealed partial class PlanningCenterPage : CardPage
{
    private readonly StackPanel content = Group();
    private readonly Action returned;
    private CancellationTokenSource? signingIn;

    /// <param name="returned">Brings the window back after the browser has finished.</param>
    public PlanningCenterPage(ControlSession session, Action returned)
        : base(session, "Planning Center", "Sign in with your own account. The kiosk never sees your password.")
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
            content.Show(Ui.Card("Finish in your browser", "Sign in to Planning Center and allow access. This page continues by itself.",
                new ProgressRing { IsActive = true, Width = 20, Height = 20 },
                Ui.Button("Cancel", "sign-in", (_, _) => signingIn?.Cancel())));
            return;
        }
        if (status.Connected)
        {
            content.Show(Action(status.Organization ?? "Planning Center", "Connected. The kiosk renews this sign-in by itself.", "Disconnect", DisconnectAsync));
            return;
        }
        content.Children.Clear();
        if (status.LegacyKey) content.Children.Add(Ui.Card("Using an older API key", "Sign in once to replace it. The key is then removed."));
        content.Children.Add(Action("On this computer", "Opens Planning Center in your browser.", "Sign in with Planning Center", SignInAsync, accent: true));
        content.Children.Add(Action("On your phone", "Open Service Timer, scan the code on the kiosk screen and sign in there.", "Show code on screens", ShowCodeAsync));
    }

    private async Task SignInAsync()
    {
        signingIn = new CancellationTokenSource();
        Update();
        try
        {
            await PlanningCenterSignIn.RunAsync(Session.Kiosk, signingIn.Token);
            returned();
            Session.Notify("Planning Center connected.");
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
        if (await Dialogs.ConfirmAsync(this, "Disconnect Planning Center?", "Saved services stay, but no new plans load until someone signs in again. People who use their Planning Center account here are signed out.", "Disconnect",
            () => Session.Kiosk.PostAsync("pco/oauth/disconnect"))) await Session.RefreshStateAsync();
    }
}

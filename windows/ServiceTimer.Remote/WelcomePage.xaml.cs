using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using ServiceTimer.Remote;

namespace ServiceTimer.RemoteApp;

/// <summary>Asks once how this person signs in: with Planning Center, or with the accounts of each kiosk.</summary>
public sealed partial class WelcomePage : UserControl
{
    private readonly RemoteAccount account;
    private readonly Action chosen;
    private CancellationTokenSource? signingIn;

    /// <param name="chosen">Runs after the choice was saved.</param>
    public WelcomePage(RemoteAccount account, Action chosen)
    {
        this.account = account;
        this.chosen = chosen;
        InitializeComponent();
        PlanningCenterButton.Click += (_, _) => SignIn();
        LocalButton.Click += (_, _) => Finish(account.UseLocalOnly);
        CancelButton.Click += (_, _) => signingIn?.Cancel();
        Loaded += (_, _) => PlanningCenterButton.Focus(FocusState.Programmatic);
        Unloaded += (_, _) => signingIn?.Cancel();
    }

    private async void SignIn()
    {
        if (signingIn != null) return;
        using var cancel = signingIn = new CancellationTokenSource();
        Show(waiting: true);
        try
        {
            var person = await PlanningCenterPerson.SignInAsync(cancel.Token);
            Finish(() => account.Use(person));
        }
        catch (OperationCanceledException) { }
        catch (Exception error) { Fail(error); }
        finally
        {
            signingIn = null;
            Show(waiting: false);
        }
    }

    private void Finish(Action save)
    {
        try
        {
            save();
            chosen();
        }
        catch (Exception error) { Fail(error); }
    }

    private void Show(bool waiting)
    {
        if (waiting) Error.IsOpen = false;
        Choices.Visibility = waiting ? Visibility.Collapsed : Visibility.Visible;
        Waiting.Visibility = waiting ? Visibility.Visible : Visibility.Collapsed;
    }

    private void Fail(Exception error)
    {
        Error.Message = KioskException.Explain(error).Message;
        Error.IsOpen = true;
    }
}

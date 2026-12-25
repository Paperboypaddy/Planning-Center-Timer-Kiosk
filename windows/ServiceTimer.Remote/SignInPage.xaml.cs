using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using ServiceTimer.Remote;
using Windows.System;

namespace ServiceTimer.RemoteApp;

/// <summary>What the sign-in page of one kiosk needs to know and do.</summary>
public sealed record SignInRequest(string Kiosk, Uri Address, PlanningCenterPerson? Person)
{
    public SignInWay Way { get; init; }
    /// <summary>The first administrator is created from a setup link.</summary>
    public bool Setup { get; init; }
    /// <summary>Why the page appears again, if there is a reason.</summary>
    public string Message { get; init; } = "";
    public required Func<string, string, Task> WithKioskAccount { get; init; }
    public required Func<CancellationToken, Task> WithPlanningCenter { get; init; }
    public required Action Back { get; init; }
}

/// <summary>
/// Signs in to a kiosk with Planning Center or with one of its own accounts, or
/// creates its first administrator. The browser opens only after a click.
/// </summary>
public sealed partial class SignInPage : UserControl
{
    private readonly SignInRequest request;
    private bool planningCenter;
    private CancellationTokenSource? signingIn;

    public SignInPage(SignInRequest request)
    {
        this.request = request;
        planningCenter = request.Person != null && !request.Setup;
        InitializeComponent();
        Heading.Text = request.Setup ? "Create the kiosk administrator" : "Sign in to " + request.Kiosk;
        Submit.Content = request.Setup ? "Continue" : "Sign in";
        Confirm.Visibility = request.Setup ? Visibility.Visible : Visibility.Collapsed;

        PlanningCenterButton.Click += (_, _) => SignIn();
        CancelButton.Click += (_, _) => signingIn?.Cancel();
        UseKioskAccount.Click += (_, _) => Show(SignInWay.KioskAccount);
        UsePlanningCenter.Click += (_, _) => Show(SignInWay.PlanningCenter);
        Submit.Click += (_, _) => Send();
        Back.Click += (_, _) => request.Back();
        Username.KeyDown += OnEnter;
        Password.KeyDown += OnEnter;
        Confirm.KeyDown += OnEnter;
        Loaded += (_, _) => Show(request.Way, request.Message);
        Unloaded += (_, _) => signingIn?.Cancel();
    }

    private void Show(SignInWay way, string message = "")
    {
        signingIn?.Cancel();
        var form = way == SignInWay.KioskAccount;
        Form.Visibility = Visible(form);
        PlanningCenter.Visibility = Visible(!form);
        UsePlanningCenter.Visibility = Visible(planningCenter);
        Explain();
        Tell(message, InfoBarSeverity.Informational);
        (form ? (Control)Username : PlanningCenterButton).Focus(FocusState.Programmatic);
    }

    private async void SignIn()
    {
        if (signingIn != null) return;
        using var cancel = signingIn = new CancellationTokenSource();
        Wait(true);
        Tell("", InfoBarSeverity.Error);
        try { await request.WithPlanningCenter(cancel.Token); }
        catch (OperationCanceledException) { }
        catch (KioskException error) when (error.Code == "not_connected")
        {
            planningCenter = false;
            Show(SignInWay.KioskAccount, error.Message);
        }
        catch (Exception error) { Tell(KioskException.Explain(error).Message, InfoBarSeverity.Error); }
        finally
        {
            signingIn = null;
            Wait(false);
        }
    }

    private void Wait(bool waiting)
    {
        PlanningCenterButton.Visibility = Visible(!waiting);
        Waiting.Visibility = Visible(waiting);
        Explain();
    }

    private void Explain() => Explanation.Text =
        request.Setup ? "This account controls the timer. It is separate from Planning Center."
        : Form.Visibility == Visibility.Visible ? $"Use an account of this kiosk, not Planning Center. The kiosk is at {request.Address.Authority}."
        : signingIn != null ? "Finish in your browser. This window continues by itself."
        : $"Your browser opens to confirm that you are {request.Person!.Name} from {request.Person.Church}.";

    private void OnEnter(object sender, KeyRoutedEventArgs args)
    {
        if (args.Key != VirtualKey.Enter) return;
        args.Handled = true;
        Send();
    }

    private async void Send()
    {
        if (!Submit.IsEnabled) return;
        Submit.IsEnabled = false;
        Tell("", InfoBarSeverity.Error);
        try
        {
            if (request.Setup && Password.Password != Confirm.Password) throw new KioskException(400, "The passwords do not match.");
            await request.WithKioskAccount(Username.Text, Password.Password);
        }
        catch (Exception error) { Tell(KioskException.Explain(error).Message, InfoBarSeverity.Error); }
        finally { Submit.IsEnabled = true; }
    }

    private void Tell(string message, InfoBarSeverity severity)
    {
        Error.Message = message;
        Error.Severity = severity;
        Error.IsOpen = message != "";
    }

    private static Visibility Visible(bool yes) => yes ? Visibility.Visible : Visibility.Collapsed;
}

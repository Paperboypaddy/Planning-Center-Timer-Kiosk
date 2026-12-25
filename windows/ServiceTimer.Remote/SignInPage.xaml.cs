using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Input;
using ServiceTimer.Remote;
using Windows.System;

namespace ServiceTimer.RemoteApp;

/// <summary>Signs in to a kiosk, or creates its first administrator from a setup link.</summary>
public sealed partial class SignInPage : UserControl
{
    private readonly bool setup;
    private readonly Func<string, string, Task> submit;

    public SignInPage(string kiosk, RemoteConnection connection, bool setup, string message, Func<string, string, Task> submit, Action back)
    {
        this.setup = setup;
        this.submit = submit;
        InitializeComponent();
        Heading.Text = setup ? "Create the kiosk administrator" : "Sign in to " + kiosk;
        Explanation.Text = setup ? "This account controls the timer. It is separate from Planning Center."
            : message != "" ? message : $"Use your Service Timer account, not Planning Center. The kiosk is at {connection.Address.Authority}.";
        Submit.Content = setup ? "Continue" : "Sign in";
        Confirm.Visibility = setup ? Visibility.Visible : Visibility.Collapsed;
        Submit.Click += (_, _) => Send();
        Back.Click += (_, _) => back();
        Username.KeyDown += OnEnter;
        Password.KeyDown += OnEnter;
        Confirm.KeyDown += OnEnter;
        Loaded += (_, _) => Username.Focus(FocusState.Programmatic);
    }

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
        Error.IsOpen = false;
        try
        {
            if (setup && Password.Password != Confirm.Password) throw new KioskException(400, "The passwords do not match.");
            await submit(Username.Text, Password.Password);
        }
        catch (Exception error)
        {
            Error.Message = KioskException.Explain(error).Message;
            Error.IsOpen = true;
        }
        finally { Submit.IsEnabled = true; }
    }
}

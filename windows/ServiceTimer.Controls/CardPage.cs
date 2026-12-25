using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

/// <summary>A scrolling page of settings cards under a title.</summary>
public abstract partial class CardPage : UserControl, IControlPage
{
    protected ControlSession Session { get; }
    protected StackPanel Body { get; } = new() { Style = Ui.Resource<Style>("PagePanelStyle") };

    protected CardPage(ControlSession session, string title, string description = "")
    {
        Session = session;
        Body.Children.Add(new TextBlock { Text = title, Style = Ui.Resource<Style>("PageTitleStyle") });
        if (description != "")
        {
            Body.Children.Add(new TextBlock { Text = description, Style = Ui.Resource<Style>("SecondaryTextStyle"), Margin = new Thickness(0, -8, 0, 16) });
        }
        // Directly in a ScrollViewer, a panel with a maximum width is not centered.
        Content = new ScrollViewer { Content = new Grid { Children = { Body } } };
    }

    public virtual TimeSpan Every => TimeSpan.FromSeconds(5);
    public virtual Task RefreshAsync() => Task.CompletedTask;
    public virtual void Update() { }
    public virtual void Closed() { }

    protected static TextBlock Section(string text) => new() { Text = text, Style = Ui.Resource<Style>("SectionStyle") };
    protected static StackPanel Group() => new() { Spacing = 4 };

    /// <summary>A card with a button that runs one action.</summary>
    protected SettingsCard Action(string header, string description, string button, Func<Task> action, bool accent = false)
    {
        var control = Ui.Button(button, header, Session.Click(action));
        if (accent) control.Style = Ui.Resource<Style>("AccentButtonStyle");
        return Ui.Card(header, description, control);
    }

    protected async Task ShowCodeAsync()
    {
        await Session.Kiosk.PostAsync("pairing/showqr");
        Session.Notify("The code is on the kiosk screens for one minute.");
    }
}

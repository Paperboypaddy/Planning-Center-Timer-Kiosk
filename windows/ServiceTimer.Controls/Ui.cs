using CommunityToolkit.WinUI.Controls;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

/// <summary>Short forms for the standard controls that lists are built from.</summary>
internal static class Ui
{
    public static SettingsCard Card(string header, string description, params UIElement[] content)
    {
        var card = new SettingsCard { Header = header };
        if (description != "") card.Description = description;
        if (content.Length > 0)
        {
            var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
            foreach (var item in content) row.Children.Add(item);
            card.Content = row;
        }
        return card;
    }

    /// <param name="subject">Names what the button acts on for screen readers.</param>
    public static Button Button(string text, string subject, RoutedEventHandler click)
    {
        var button = new Button { Content = text };
        AutomationProperties.SetName(button, text + " " + subject);
        button.Click += click;
        return button;
    }

    public static void Show(this Panel panel, params IEnumerable<UIElement> items)
    {
        panel.Children.Clear();
        foreach (var item in items) panel.Children.Add(item);
    }

    public static T Resource<T>(string key) => (T)Application.Current.Resources[key];

    public static Style ClockStyle(Tone tone) => Resource<Style>(tone switch
    {
        Tone.Danger => "ClockDangerStyle",
        Tone.Warning => "ClockWarningStyle",
        _ => "ClockStyle",
    });

    public static Visibility Visible(bool yes) => yes ? Visibility.Visible : Visibility.Collapsed;
}

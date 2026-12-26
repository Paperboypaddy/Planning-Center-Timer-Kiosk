using System.Runtime.CompilerServices;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace ServiceTimer.Controls;

public static class Dialogs
{
    // A window can show one dialog at a time.
    private static readonly ConditionalWeakTable<XamlRoot, object> Open = [];

    public static Task<bool> ConfirmAsync(FrameworkElement owner, string title, string text, string confirm, Func<Task>? submit = null) =>
        FormAsync(owner, title, text, confirm, [], submit);

    /// <summary>
    /// Asks for values. The dialog stays open with the message when
    /// <paramref name="submit"/> fails, so nothing typed is lost.
    /// </summary>
    /// <returns>False when the person cancelled.</returns>
    public static async Task<bool> FormAsync(FrameworkElement owner, string title, string text, string confirm,
        IReadOnlyList<Control> fields, Func<Task>? submit = null)
    {
        var error = new InfoBar { Severity = InfoBarSeverity.Error, IsClosable = false };
        var panel = new StackPanel { Spacing = 12, MinWidth = 320 };
        if (text != "") panel.Children.Add(new TextBlock { Text = text, TextWrapping = TextWrapping.Wrap });
        foreach (var field in fields)
        {
            field.HorizontalAlignment = HorizontalAlignment.Stretch;
            panel.Children.Add(field);
        }
        panel.Children.Add(error);
        var dialog = new ContentDialog
        {
            Title = title,
            Content = panel,
            PrimaryButtonText = confirm,
            CloseButtonText = Strings.Cancel,
            DefaultButton = ContentDialogButton.Primary,
        };
        var busy = false;
        dialog.PrimaryButtonClick += async (_, args) =>
        {
            if (submit == null) return;
            // Disabling the button instead would move the focus to Cancel.
            if (busy)
            {
                args.Cancel = true;
                return;
            }
            busy = true;
            var deferral = args.GetDeferral();
            error.IsOpen = false;
            try { await submit(); }
            catch (Exception reason)
            {
                args.Cancel = true;
                error.Message = KioskException.Explain(reason).Message;
                error.IsOpen = true;
            }
            finally
            {
                busy = false;
                deferral.Complete();
            }
        };
        return await ShowAsync(dialog, owner) == ContentDialogResult.Primary;
    }

    public static async Task<ContentDialogResult> ShowAsync(ContentDialog dialog, FrameworkElement owner)
    {
        var root = owner.XamlRoot;
        if (root == null || !Open.TryAdd(root, dialog)) return ContentDialogResult.None;
        dialog.XamlRoot = root;
        dialog.RequestedTheme = owner.ActualTheme;
        dialog.Style = Ui.Resource<Style>("DefaultContentDialogStyle");
        try { return await dialog.ShowAsync(); }
        finally { Open.Remove(root); }
    }

    public static TextBox Text(string header, string value = "", string placeholder = "", int max = 80) => Named(header, new TextBox
    {
        Header = header, Text = value, PlaceholderText = placeholder, MaxLength = max,
    });

    public static PasswordBox Password(string header) => Named(header, new PasswordBox { Header = header });

    // Gives tests and screen readers a stable name.
    private static T Named<T>(string name, T field) where T : Control
    {
        AutomationProperties.SetName(field, name);
        return field;
    }
}

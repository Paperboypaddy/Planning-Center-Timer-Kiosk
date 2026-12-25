using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Windows.Graphics;

namespace ServiceTimer.Controls;

public static class AppWindows
{
    public static string Icon => Path.Combine(AppContext.BaseDirectory, "Assets", "icon.ico");

    /// <summary>Mica, a title bar in the system colors, and a size in the monitor's scale.</summary>
    public static void Prepare(this Window window, TitleBar bar, int width, int height)
    {
        window.Title = bar.Title;
        window.SystemBackdrop = new MicaBackdrop();
        window.ExtendsContentIntoTitleBar = true;
        window.SetTitleBar(bar);
        window.AppWindow.SetIcon(Icon);
        window.AppWindow.TitleBar.PreferredTheme = TitleBarTheme.UseDefaultAppMode;
        // The control is taller when it holds a button, and the system buttons must match.
        window.AppWindow.TitleBar.PreferredHeightOption = bar.RightHeader == null ? TitleBarHeightOption.Standard : TitleBarHeightOption.Tall;

        var scale = Native.GetDpiForWindow(Win32Interop.GetWindowFromWindowId(window.AppWindow.Id)) / 96d;
        var area = DisplayArea.GetFromWindowId(window.AppWindow.Id, DisplayAreaFallback.Nearest).WorkArea;
        var size = new SizeInt32(Math.Min((int)(width * scale), area.Width), Math.Min((int)(height * scale), area.Height));
        window.AppWindow.MoveAndResize(new RectInt32(area.X + (area.Width - size.Width) / 2, area.Y + (area.Height - size.Height) / 2, size.Width, size.Height));
        if (window.AppWindow.Presenter is OverlappedPresenter presenter)
        {
            presenter.PreferredMinimumWidth = (int)(480 * scale);
            presenter.PreferredMinimumHeight = (int)(480 * scale);
        }
    }

    /// <summary>Shows the window in front, also when it was hidden or minimized.</summary>
    public static void BringToFront(this Window window)
    {
        window.AppWindow.Show();
        if (window.AppWindow.Presenter is OverlappedPresenter { State: OverlappedPresenterState.Minimized } presenter) presenter.Restore();
        window.Activate();
        Native.SetForegroundWindow(Win32Interop.GetWindowFromWindowId(window.AppWindow.Id));
    }
}

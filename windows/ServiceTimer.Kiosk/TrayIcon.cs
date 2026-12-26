using System.Runtime.InteropServices;

namespace ServiceTimer.Kiosk;

/// <summary>An icon in the notification area. WinUI has no control for one.</summary>
internal sealed class TrayIcon : IDisposable
{
    private const uint Add = 0, Delete = 2; // NIM_*
    private const uint HasMessage = 1, HasIcon = 2, HasTip = 4; // NIF_*
    private const uint Clicked = 0x8001; // WM_APP + 1
    private const int LeftUp = 0x0202, RightUp = 0x0205;

    // Windows keeps only a pointer to it, so this field keeps it alive.
    private readonly Native.WindowProcedure procedure;
    private readonly uint taskbarCreated = Native.RegisterWindowMessage("TaskbarCreated");
    private readonly nint window;
    private Native.NotifyIcon data;

    public TrayIcon(string tip, string iconFile, Action menu, Action open)
    {
        procedure = (window, message, wParam, lParam) =>
        {
            if (message == Clicked && (int)lParam == RightUp) menu();
            else if (message == Clicked && (int)lParam == LeftUp) open();
            // Explorer restarted and forgot every icon.
            else if (message == taskbarCreated) Native.ShellNotifyIcon(Add, ref data);
            else return Native.DefWindowProc(window, message, wParam, lParam);
            return 0;
        };
        const string Name = "ServiceTimer.Tray";
        var className = Marshal.StringToHGlobalUni(Name);
        var definition = new Native.WindowClass
        {
            Size = (uint)Marshal.SizeOf<Native.WindowClass>(),
            Procedure = Marshal.GetFunctionPointerForDelegate(procedure),
            ClassName = className,
        };
        Native.RegisterClassEx(ref definition);
        window = Native.CreateWindowEx(0, Name, tip, 0, 0, 0, 0, 0, 0, 0, 0, 0);
        Marshal.FreeHGlobal(className);

        const int SmallIcon = 49, IconImage = 1, FromFile = 0x10;
        var size = Native.GetSystemMetrics(SmallIcon);
        data = new Native.NotifyIcon
        {
            Window = window,
            Id = 1,
            Flags = HasMessage | HasIcon | HasTip,
            CallbackMessage = Clicked,
            Icon = Native.LoadImage(0, iconFile, IconImage, size, size, FromFile),
        };
        unsafe
        {
            data.Size = (uint)sizeof(Native.NotifyIcon);
            fixed (char* target = data.Tip) tip.CopyTo(new Span<char>(target, 127));
        }
        Native.ShellNotifyIcon(Add, ref data);
    }

    /// <summary>Shows a menu at the mouse. An empty label is a separator.</summary>
    public void Menu(params (string Label, bool Enabled, Action Action)[] items)
    {
        const uint Separator = 0x800, Disabled = 1, ReturnChoice = 0x100, RightButton = 2;
        var menu = Native.CreatePopupMenu();
        for (var i = 0; i < items.Length; i++)
        {
            var (label, enabled, _) = items[i];
            Native.AppendMenu(menu, label == "" ? Separator : enabled ? 0 : Disabled, i + 1, label == "" ? null : label);
        }
        Native.GetCursorPos(out var at);
        // Without this the menu stays open when the person clicks elsewhere.
        Native.SetForegroundWindow(window);
        var choice = Native.TrackPopupMenuEx(menu, ReturnChoice | RightButton, at.X, at.Y, window, 0);
        Native.DestroyMenu(menu);
        if (choice > 0) items[choice - 1].Action();
    }

    public void Dispose()
    {
        Native.ShellNotifyIcon(Delete, ref data);
        Native.DestroyWindow(window);
    }
}

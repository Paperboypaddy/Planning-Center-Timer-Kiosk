using System.Diagnostics;
using System.Runtime.InteropServices;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Capturing;
using FlaUI.Core.Definitions;
using FlaUI.Core.Input;
using FlaUI.Core.WindowsAPI;
using FlaUI.UIA3;

namespace ServiceTimer.ScreenTests;

/// <summary>One running app, driven through the same automation tree a screen reader uses.</summary>
internal sealed class Driver(UIA3Automation automation, Process process, string output) : IDisposable
{
    private static readonly TimeSpan Patience = TimeSpan.FromSeconds(30);

    public static Driver Start(UIA3Automation automation, string exe, string data, string output, params string[] args)
    {
        var start = new ProcessStartInfo(exe, args) { UseShellExecute = false };
        start.Environment["SERVICE_TIMER_QA_DATA"] = data;
        start.Environment["SERVICE_TIMER_QA_SYNTHETIC_PCO"] = "1";
        var process = Process.Start(start)!;
        Started.Add(process);
        return new Driver(automation, process, output);
    }

    public Process Process { get; } = process;

    /// <summary>The apps that are still in use, to report how they ended when a test fails.</summary>
    public static List<Process> Started { get; } = [];

    public AutomationElement[] Windows() => automation.GetDesktop().FindAllChildren(by => by.ByProcessId(Process.Id));

    /// <summary>Every top-level window of the started apps, also hidden ones.</summary>
    public static void ListWindows()
    {
        EnumWindows((window, _) =>
        {
            GetWindowThreadProcessId(window, out var id);
            if (Started.All(process => process.Id != id)) return true;
            var title = new char[200];
            var length = GetWindowText(window, title, title.Length);
            GetWindowRect(window, out var area);
            Console.WriteLine($"  window '{new string(title, 0, length)}' shown {IsWindowVisible(window)}, {area.Left},{area.Top} to {area.Right},{area.Bottom}{(window == GetForegroundWindow() ? ", in front" : "")}");
            return true;
        }, 0);
    }

    private delegate bool WindowVisitor(nint window, nint parameter);

    [StructLayout(LayoutKind.Sequential)]
    private struct Area { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(WindowVisitor visitor, nint parameter);
    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(nint window, out uint process);
    [DllImport("user32.dll", CharSet = CharSet.Unicode, EntryPoint = "GetWindowTextW")]
    private static extern int GetWindowText(nint window, [Out] char[] text, int size);
    [DllImport("user32.dll")]
    private static extern bool GetWindowRect(nint window, out Area area);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(nint window);
    [DllImport("user32.dll")]
    private static extern nint GetForegroundWindow();

    private AutomationElement? Search(Func<AutomationElement, bool> match) => Windows()
        .SelectMany(window => window.FindAllDescendants().Prepend(window)).FirstOrDefault(item =>
        {
            try { return match(item); }
            catch (Exception) { return false; } // It left the screen meanwhile.
        });

    public static T Wait<T>(string what, Func<T?> find, TimeSpan? patience = null) where T : class
    {
        var watch = Stopwatch.StartNew();
        while (true)
        {
            try { if (find() is { } found) return found; }
            catch (Exception error) when (error is COMException or TimeoutException or FlaUI.Core.Exceptions.FlaUIException) { }
            if (watch.Elapsed > (patience ?? Patience)) throw new TimeoutException("Not on screen: " + what);
            Thread.Sleep(150);
        }
    }

    public AutomationElement Named(string name, params ControlType[] types) => Wait(name, () => Search(item =>
        item.Name == name && !item.IsOffscreen && (types.Length == 0 || types.Contains(item.ControlType))));

    public AutomationElement ById(string id) => Wait("#" + id, () => Search(item => item.AutomationId == id && !item.IsOffscreen));

    public bool Has(string name) => Search(item => item.Name == name && !item.IsOffscreen) != null;

    public void Until(string what, Func<bool> done, TimeSpan? patience = null) => Wait(what, () => done() ? what : null, patience);

    /// <summary>Clicks a button once it is enabled.</summary>
    public void Click(string name, ControlType type = ControlType.Button) => Click(name, item => item.Name == name && item.ControlType == type);

    /// <summary>Clicks the first button whose name starts with this text.</summary>
    public void ClickFirst(string start) => Click(start, item => item.Name.StartsWith(start, StringComparison.Ordinal) && item.ControlType == ControlType.Button);

    /// <summary>Clicks a button that looks like a link.</summary>
    public void Follow(string name) => Click(name, item => item.Name == name && item.ControlType is ControlType.Hyperlink or ControlType.Button);

    private void Click(string what, Func<AutomationElement, bool> match)
    {
        var item = Wait(what, () => Search(found => !found.IsOffscreen && found.IsEnabled && match(found)));
        Thread.Sleep(150);
        var area = item.BoundingRectangle;
        Mouse.Click(new System.Drawing.Point(area.X + area.Width / 2, area.Y + area.Height / 2));
        Thread.Sleep(250);
    }

    public void Type(string field, string text)
    {
        // A number box is a spinner.
        Click(field, item => item.Name == field && item.ControlType is ControlType.Edit or ControlType.Spinner);
        Keyboard.TypeSimultaneously(VirtualKeyShort.CONTROL, VirtualKeyShort.KEY_A);
        Keyboard.Type(text);
        Thread.Sleep(150);
    }

    public static void Press(VirtualKeyShort key)
    {
        Keyboard.Type(key);
        Thread.Sleep(400);
    }

    public AutomationElement Window(string title) => Wait("window " + title, () => Windows().FirstOrDefault(item => item.Name == title && !item.IsOffscreen));

    /// <summary>The whole desktop, or one window of it.</summary>
    public void Picture(string name, string? window = null)
    {
        Thread.Sleep(600);
        using var image = window == null ? Capture.Screen() : Capture.Rectangle(Window(window).BoundingRectangle);
        image.ToFile(Path.Combine(output, name + ".png"));
        Console.WriteLine("  picture " + name);
    }

    public void Dispose()
    {
        if (!Process.HasExited) Process.Kill(entireProcessTree: true);
        Process.WaitForExit(10000);
        Started.Remove(Process);
        Process.Dispose();
    }
}

internal static partial class Screen
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private unsafe struct Mode
    {
        public fixed char Device[32];
        public ushort Version, DriverVersion, Size, DriverExtra;
        public uint Fields;
        public int X, Y;
        public uint Orientation, FixedOutput;
        public short Color, Duplex, YResolution, TrueType, Collate;
        public fixed char Form[32];
        public ushort LogPixels;
        public uint BitsPerPixel, Width, Height, Flags, Frequency, Icm1, Icm2, Icm3, Icm4, Icm5, Icm6, Icm7, Icm8;
    }

    [LibraryImport("user32.dll", EntryPoint = "ChangeDisplaySettingsW")]
    private static partial int ChangeDisplaySettings(ref Mode mode, uint flags);

    [StructLayout(LayoutKind.Sequential)]
    private struct CursorInfo { public int Size, Flags; public nint Cursor; public int X, Y; }

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetCursorInfo(ref CursorInfo info);

    public static unsafe int Resize(uint width, uint height)
    {
        const uint HasWidth = 0x80000, HasHeight = 0x100000;
        var mode = new Mode { Size = (ushort)sizeof(Mode), Fields = HasWidth | HasHeight, Width = width, Height = height };
        return ChangeDisplaySettings(ref mode, 0);
    }

    [LibraryImport("user32.dll", EntryPoint = "mouse_event")]
    private static partial void MouseEvent(uint flags, int x, int y, uint data, nuint extra);

    [LibraryImport("user32.dll")]
    private static partial int GetSystemMetrics(int index);

    /// <summary>Moves the mouse as a hand does. Setting its position does not reach WinUI as a move.</summary>
    public static void MoveMouse(int x, int y)
    {
        const uint Move = 1, Absolute = 0x8000;
        MouseEvent(Move | Absolute, x * 65535 / (GetSystemMetrics(0) - 1), y * 65535 / (GetSystemMetrics(1) - 1), 0, 0);
        Thread.Sleep(200);
    }

    public static bool CursorVisible
    {
        get
        {
            var info = new CursorInfo { Size = Marshal.SizeOf<CursorInfo>() };
            return GetCursorInfo(ref info) && (info.Flags & 1) != 0 && info.Cursor != 0;
        }
    }
}

using System.Diagnostics;
using FlaUI.Core.Capturing;
using FlaUI.Core.Definitions;
using FlaUI.Core.WindowsAPI;
using FlaUI.UIA3;
using Microsoft.Win32;
using ServiceTimer.ScreenTests;

// Usage: ServiceTimer.ScreenTests <kiosk.exe> <remote.exe> <output folder> <light|dark>
var (kioskExe, remoteExe, output, theme) = (Path.GetFullPath(args[0]), Path.GetFullPath(args[1]), Path.GetFullPath(args[2]), args[3]);
const string Password = "synthetic-password";
Directory.CreateDirectory(output);
var data = Directory.CreateTempSubdirectory("service-timer-screens-").FullName;

Registry.SetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", "AppsUseLightTheme", theme == "light" ? 1 : 0);
Console.WriteLine($"Screen size change: {Screen.Resize(1920, 1080)}");

using var automation = new UIA3Automation();
var (checks, failed) = (0, 0);
// A failed check does not end the run, so one run shows every problem.
void Check(string what, bool passed)
{
    checks++;
    Console.WriteLine($"  {(passed ? "ok" : "FAILED")}: {what}");
    if (!passed) failed++;
}

void RevealMenu()
{
    Screen.MoveMouse(700, 500);
    Screen.MoveMouse(740, 530);
    Thread.Sleep(300);
}

try
{
    // --- The kiosk, from first start to a running service ---
    using var kiosk = Driver.Start(automation, kioskExe, data, output);
    kiosk.Named("Sign in on this computer", ControlType.Button);
    kiosk.Picture($"{theme}-01-kiosk-setup");

    kiosk.Click("Sign in on this computer");
    kiosk.Type("Username", "owner");
    kiosk.Type("Password", Password);
    kiosk.Type("Confirm password", "something-else");
    kiosk.Click("Continue");
    kiosk.Named("The passwords do not match.");
    kiosk.Picture($"{theme}-02-kiosk-administrator");
    kiosk.Type("Confirm password", Password);
    kiosk.Click("Continue");
    kiosk.Named("Sign in with Planning Center", ControlType.Button);
    kiosk.Picture($"{theme}-03-kiosk-planning-center");
    kiosk.Click("Sign in with Planning Center");
    var plan = "Sunday service · Synthetic service";
    kiosk.Named(plan);
    kiosk.Picture($"{theme}-04-kiosk-choose-service");
    kiosk.Click(plan, ControlType.ListItem);
    kiosk.Until("the first item", () => kiosk.ById("Title").Name == "Welcome");
    kiosk.Picture($"{theme}-05-kiosk-paused");

    RevealMenu();
    kiosk.Picture($"{theme}-06-kiosk-menu");
    kiosk.Click("Start");
    kiosk.Until("a running countdown", () => kiosk.ById("Clock").Name is not "01:00");
    Screen.MoveMouse(1900, 20);
    kiosk.Until("the menu to hide", () => !kiosk.Has("All settings"), TimeSpan.FromSeconds(12));
    // Windows changes the pointer a moment later.
    Thread.Sleep(500);
    Check("the mouse pointer hides with the menu", !Screen.CursorVisible);
    kiosk.Picture($"{theme}-07-kiosk-running");

    Driver.Press(VirtualKeyShort.ESCAPE);
    Check("Esc opens the menu", kiosk.Has("All settings"));
    Check("the mouse pointer is back", Screen.CursorVisible);
    kiosk.Click("Show phone QR");
    kiosk.Until("the pairing code", () => kiosk.Has("Pairing code"));
    Screen.MoveMouse(1900, 20);
    kiosk.Until("the menu to hide", () => !kiosk.Has("All settings"), TimeSpan.FromSeconds(12));
    kiosk.Picture($"{theme}-08-kiosk-phone-code");

    // --- Settings on the kiosk ---
    RevealMenu();
    kiosk.Click("All settings");
    const string Settings = "Service Timer Settings";
    kiosk.Window(Settings);
    kiosk.Named("Emergency hold", ControlType.Button);
    kiosk.Picture($"{theme}-09-settings-timer", Settings);
    foreach (var (page, ready, number) in new[]
    {
        ("Services", "Browse plans From Planning Center", 10), ("Planning Center", "Disconnect Synthetic church", 11),
        ("Phones and displays", "Add… Add a TV display", 12), ("Accounts", "owner", 13),
    })
    {
        kiosk.Click(page, ControlType.ListItem);
        kiosk.Named(ready);
        kiosk.Picture($"{theme}-{number}-settings-{page.ToLowerInvariant().Replace(' ', '-')}", Settings);
    }
    kiosk.Click("Add… Add an account");
    kiosk.Type("Username", "watcher");
    kiosk.Type("Password", Password);
    kiosk.Picture($"{theme}-14-settings-add-account", Settings);
    kiosk.Click("Save");
    kiosk.Named("Edit watcher", ControlType.Button);
    kiosk.Click("Services", ControlType.ListItem);
    kiosk.Click("Browse plans From Planning Center");
    kiosk.Named(plan, ControlType.CheckBox);
    kiosk.Picture($"{theme}-15-settings-browse-plans", Settings);
    kiosk.Window(Settings).Patterns.Window.Pattern.Close();

    // --- The remote control ---
    using var remote = Driver.Start(automation, remoteExe, data, output);
    const string Remote = "Service Timer Remote";
    remote.Window(Remote);
    remote.Named("Continue local only", ControlType.Button);
    remote.Picture($"{theme}-20-remote-welcome", Remote);
    remote.Click("Continue local only");
    remote.Named("Enter address", ControlType.Button);
    Check("the remote shows that it is local only", remote.Has("Local only"));
    Thread.Sleep(6000);
    Console.WriteLine("  the kiosk was discovered: " + !remote.Has("Looking for kiosks…"));
    remote.Picture($"{theme}-21-remote-kiosks", Remote);

    remote.Click("Enter address");
    remote.Type("Kiosk name or IP address", "127.0.0.1");
    remote.Click("Connect");
    remote.Until("symbols", () => remote.ById("PairSymbols").Name != "");
    kiosk.Until("the same symbols on the kiosk", () => kiosk.ById("Symbols").Name == remote.ById("PairSymbols").Name);
    Check("both show the same five symbols", remote.ById("PairSymbols").Name.Split(' ').Length == 5);
    remote.Picture($"{theme}-22-remote-pairing");
    remote.Click("They match");
    remote.Type("Username", "owner");
    remote.Type("Password", Password);
    Check("local only offers no Planning Center sign-in", !remote.Has("Use Planning Center"));
    remote.Picture($"{theme}-23-remote-kiosk-account", Remote);
    Driver.Press(VirtualKeyShort.RETURN);
    remote.Named("Emergency hold", ControlType.Button);
    remote.Picture($"{theme}-24-remote-timer", Remote);

    // The controller and automation cards share this page with the cue editor.
    // Keep all three in view for the mouse and keyboard walkthrough.
    remote.Window(Remote).Patterns.Window.Pattern.SetWindowVisualState(WindowVisualState.Maximized);
    remote.Named("Stage cue", ControlType.Edit);

    // --- Keyboard shortcuts ---
    bool Running() => remote.Has("Pause");
    remote.Click("Timer", ControlType.ListItem);
    remote.Until("a running timer", Running);
    Driver.Press(VirtualKeyShort.SPACE);
    remote.Until("Space to pause", () => !Running());
    Driver.Press(VirtualKeyShort.RIGHT);
    kiosk.Until("Right to move on", () => kiosk.ById("Title").Name == "Message");
    remote.Type("Stage cue", "Two more songs then stop");
    Driver.Press(VirtualKeyShort.LEFT);
    Thread.Sleep(1500);
    Check("typing in the cue box does not move the timer", kiosk.ById("Title").Name == "Message" && !Running());
    remote.Click("Send");
    kiosk.Until("the cue on the kiosk", () => kiosk.ById("Cue").Name == "Two more songs then stop");
    remote.Type("Countdown in seconds", "31");
    remote.Click("Set");
    kiosk.Until("the new countdown", () => kiosk.ById("Clock").Name == "00:31");
    remote.Picture($"{theme}-25-remote-warning", Remote);
    remote.Click("Emergency hold");
    remote.Named("Release hold", ControlType.Button);
    remote.Picture($"{theme}-26-remote-hold", Remote);
    remote.Click("Release hold");
    remote.Click("Release");
    remote.Named("Emergency hold", ControlType.Button);

    // --- Compact view ---
    remote.Click("Keep a small timer on top");
    remote.Until("the compact window", () => remote.Window(Remote).BoundingRectangle.Width < 700);
    remote.Picture($"{theme}-27-remote-compact");
    remote.Click("Show the full window");
    remote.Named("Send", ControlType.Button);
    Check("the full window has its size back", remote.Window(Remote).BoundingRectangle.Width > 1000);

    // --- Narrow window ---
    // Leaving compact mode restores the maximized window. Windows only
    // allows the transform pattern to resize a normal, resizable window.
    remote.Window(Remote).Patterns.Window.Pattern.SetWindowVisualState(WindowVisualState.Normal);
    remote.Until("the remote to allow resizing", () =>
        remote.Window(Remote).Patterns.Window.Pattern.WindowVisualState.Value == WindowVisualState.Normal &&
        remote.Window(Remote).Patterns.Transform.Pattern.CanResize.Value);
    remote.Window(Remote).Patterns.Transform.Pattern.Resize(560, 820);
    remote.Until("the narrow layout", () => remote.Window(Remote).BoundingRectangle.Width < 700);
    remote.Picture($"{theme}-28-remote-narrow", Remote);

    // --- Restart: the session is remembered ---
    remote.Dispose();
    using var again = Driver.Start(automation, remoteExe, data, output);
    again.Named("Emergency hold", ControlType.Button);
    Check("the remote signs in by itself after a restart", again.Has("Sign out owner"));

    // --- Change to a Planning Center account ---
    again.Click("Sign out owner", ControlType.ListItem);
    again.Click("Sign in with Planning Center");
    again.Named("Continue local only", ControlType.Button);
    again.Click("Sign in with Planning Center");
    again.Named("Sign out of Planning Center", ControlType.Button);
    Check("the remote shows the person and the church", again.Has("Sam Example") && again.Has("Synthetic church"));
    again.Picture($"{theme}-29-remote-person", Remote);
    again.ClickFirst("Open ");
    again.Named("Use a kiosk account", ControlType.Button, ControlType.Hyperlink);
    again.Picture($"{theme}-30-remote-planning-center", Remote);
    again.Follow("Use a kiosk account");
    again.Named("Username", ControlType.Edit);
    again.Picture($"{theme}-31-remote-other-account", Remote);
    again.Follow("Use Planning Center");
    again.Click("Sign in with Planning Center");
    again.Named("Emergency hold", ControlType.Button);
    Check("the kiosk knows the person", again.Has("Sign out Sam Example"));
    again.Window(Remote).Patterns.Window.Pattern.SetWindowVisualState(WindowVisualState.Maximized);
    again.Click("Planning Center", ControlType.ListItem);
    again.Named("Disconnect Synthetic church", ControlType.Button);
    again.Picture($"{theme}-32-remote-signed-in", Remote);
    again.Click("Accounts", ControlType.ListItem);
    again.Named("Access for New people", ControlType.ComboBox);
    Check("people cannot change their own access", !again.Named("Access for Sam Example", ControlType.ComboBox).IsEnabled);
    again.Picture($"{theme}-32-remote-people", Remote);
    again.Dispose();

    // --- The kiosk's warning colors, and a second copy ---
    Screen.MoveMouse(1900, 20);
    kiosk.Until("the menu to hide", () => !kiosk.Has("All settings"), TimeSpan.FromSeconds(12));
    kiosk.Picture($"{theme}-33-kiosk-warning");
    using (var second = Driver.Start(automation, kioskExe, data, output))
    {
        Check("a second copy closes itself", second.Process.WaitForExit(15000));
    }
    Check("the kiosk is still running", !kiosk.Process.HasExited);

    Console.WriteLine($"{theme}: {checks - failed} of {checks} checks passed");
    return failed == 0 ? 0 : 1;
}
// The filter runs before the apps are closed, so the picture shows them.
catch (Exception error) when (Report(error)) { return 1; }
finally
{
    try { Directory.Delete(data, recursive: true); }
    catch (IOException) { }
}

bool Report(Exception error)
{
    Console.WriteLine(error);
    foreach (var process in Driver.Started)
    {
        Console.WriteLine($"{process.StartInfo.FileName}: {(process.HasExited ? $"ended with 0x{process.ExitCode:X8}" : "running")}");
    }
    Driver.ListWindows();
    using var image = Capture.Screen();
    image.ToFile(Path.Combine(output, $"{theme}-99-failure.png"));
    foreach (var log in Directory.GetFiles(data, "*.log", SearchOption.AllDirectories))
    {
        Console.WriteLine("--- " + Path.GetFileName(log));
        Console.WriteLine(File.ReadAllText(log));
    }
    return true;
}

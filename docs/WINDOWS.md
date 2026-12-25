# Service Timer on Windows

Two native apps, written in C# with WinUI 3 (Microsoft's Fluent 2 controls):

- **Service Timer** is the kiosk. It shows the timer full screen and hosts it for
  phones, TVs and remotes on the same network.
- **Service Timer Remote** controls a kiosk from another computer.

Both need Windows 10 version 2004 or later, or Windows 11. They bring their own
.NET and Windows App SDK files, so nothing else has to be installed.

## Install

| File | Installs | Needs an administrator |
|---|---|---|
| `KioskSetup.exe` | The kiosk, for everyone on the computer | Yes |
| `ServiceTimerRemoteSetup.exe` | The remote, for the current user | No |

Files that end in `-arm64` are for computers with an Arm processor.

The kiosk installer replaces the older "Planning Center Kiosk" app. Accounts,
services, the current timer and paired phones are taken over on the first start.
Sign in to Planning Center once more: the older app encrypted that sign-in for
itself. The old files in `%APPDATA%\Planning Center Kiosk` are not changed.

The installers are not signed yet, so Windows SmartScreen shows a warning.

## Use the kiosk

On the first start, choose **Sign in on this computer**, or scan the code with the
Service Timer phone app. Both create the kiosk's administrator and then sign in to
Planning Center in a browser.

Move the mouse or press **Esc** to show the menu: start, pause, next item, hold,
choose a service, show the phone code, **All settings** and **Close kiosk screen**.
Closing the screen keeps the kiosk running for other devices. Its icon in the
notification area brings the screen back, opens the settings or quits.

`"Service Timer.exe" --windowed` opens the kiosk in a normal window.

## Use the remote

On the first start, choose how you sign in:

- **Sign in with Planning Center** opens your browser. You can then use every kiosk
  that is connected to your church. The person who connected the kiosk is an
  administrator, everyone else can run the timer.
- **Continue local only** uses the username and password of each kiosk.

The kiosk list shows your choice. **Sign out** or **Sign in…** there changes it.
The sign-in page of a kiosk always offers **Use a kiosk account** too, for a kiosk
that is not connected to Planning Center. The rules are in [ACCOUNTS.md](ACCOUNTS.md).

Kiosks on the same network appear by themselves. If yours does not, enter its
address, or copy the pairing link on the kiosk under **Settings, Phones and
displays**. Compare the five symbols with the kiosk screen, then sign in.

On the timer page, **Space** starts and pauses and the **left** and **right**
arrow keys change the item. These keys do nothing while you type. The button in
the title bar keeps a small timer above other windows.

## Network

The kiosk listens on port 443 with HTTPS. If another program uses that port it
takes 8443, or any free one, and shows the right address in its code. The
installer allows the app through the Windows firewall. During Planning Center
sign-in only, the app that opened the browser listens on `127.0.0.1:3001`.

If the kiosk is not found, check that Windows treats the network as private and
that the network lets devices see each other.

## Data

| Folder in `%APPDATA%` | Content |
|---|---|
| `Planning Center Kiosk` | Kiosk settings, timer, certificate, Planning Center sign-in |
| `Service Timer Remote` | Paired kiosks, their sessions, and your name and church |

Files that end in `.dat` are encrypted for this Windows account and cannot be
copied to another computer. `service-timer.log` records problems. It never
contains codes, tokens or passwords.

## Build

GitHub Actions builds and tests everything (`.github/workflows/windows.yml`). To
build on a Windows computer, install Node.js 20 or later, the .NET 10 SDK and
Inno Setup 6, then run:

```powershell
npm ci
dotnet test windows\ServiceTimer.Core.Tests
.\installer\windows\build-windows.ps1            # add -Arch arm64 for Arm
```

The installers are written to `installer\windows\output`.

| Folder in `windows/` | Content |
|---|---|
| `ServiceTimer.Core` | Host, network listener, pairing, sign-in, storage. No user interface |
| `ServiceTimer.Controls` | Control pages used by both apps |
| `ServiceTimer.Kiosk` | Kiosk screen, menu, settings window, tray icon |
| `ServiceTimer.Remote` | Kiosk list, pairing, sign-in, compact timer |
| `ServiceTimer.Core.Tests` | Unit tests |
| `ServiceTimer.ScreenTests` | Uses both apps through UI Automation and takes pictures |

The kiosk runs the same JavaScript host as the TV apps (`tv-host/`) in an embedded
V8 engine. `HostRuntime.TimerChanged` is raised once for every change to the timer
and is the place to connect outputs such as MIDI or ProPresenter cues.

The `Qa` build configuration can run on sample plans. It reads two environment
variables: `SERVICE_TIMER_QA_DATA` (a folder for all data) and
`SERVICE_TIMER_QA_SYNTHETIC_PCO=1` (sample plans, no contact with Planning
Center). Release builds do not contain this code, and the build script checks it.

The version in `windows/Directory.Build.props`, `installer/windows/kiosk.iss` and
`installer/windows/remote.iss` must match `package.json`.

# Service Timer on Windows

Two native apps, written in C# with WinUI 3 (Microsoft's Fluent 2 controls):

- **Service Timer** is the kiosk. It shows the timer full screen and hosts it for
  phones, TVs and remotes on the same network.
- **Service Timer Remote** controls a kiosk from another computer.

Both need Windows 10 version 2004 or later, or Windows 11. They bring their own
.NET and Windows App SDK files, so nothing else has to be installed.

The kiosk, remote and browser sign-in page use Spanish when the Windows
display language is Spanish, and English otherwise. Controller names, cue
messages and ProPresenter IDs stay as entered. Dates and times use Windows
regional formats. Restart the app after changing the display language.
Both apps share `windows/ServiceTimer.Core/Strings.cs` and `Strings.es.json`.
Run `node --test test/windows-localization.test.js` from the repository root
to check labels, accessibility text and formatting arguments.

## Install

| File | Installs | Needs an administrator |
|---|---|---|
| `KioskSetup.exe` | The kiosk, for everyone on the computer | Yes |
| `ServiceTimerRemoteSetup.exe` | The remote, for the current user | No |

Files that end in `-arm64` are for computers with an Arm processor.

Setup leaves both apps closed, including after an upgrade. Open the kiosk
from the Start menu as the user who will run it. Do not choose **Run as
administrator**. Both installers leave unrelated files in place on upgrade.

The kiosk installer replaces the older "Planning Center Kiosk" app. Accounts,
services, the current timer and paired phones are taken over on the first start.
Sign in to Planning Center once more: the older app encrypted that sign-in for
itself. The old files in `%APPDATA%\Planning Center Kiosk` are not changed.

The installers are not signed yet, so Windows SmartScreen shows a warning.

## Use the kiosk

Start **Service Timer** as the Windows user who will run it. Use that same
Windows account after setup so the kiosk can open its saved data.

- **At the computer**, choose **Sign in on this computer**. Enter the new
  kiosk username and password, confirm the password and choose **Continue**.
  Select **Sign in with Planning Center** and finish in the browser.
  Choosing an upcoming plan loads it on the TV immediately. If you chose
  **Not now**, open **All settings › Planning Center** to finish later.
- **From a phone**, follow [first setup](../README.md#start). Only one
  person needs to create the kiosk administrator.

Check the first item and **Paused** before [starting the service](OPERATIONS.md).

Move the mouse or press **Esc** for playback controls, **Show phone QR**,
**All settings** and **Close kiosk screen**. To add a later plan use
**All settings › Services › Browse plans**.

If another operator changes the timer while you import a plan during setup,
the plan stays saved and their timer keeps running. Select the plan again
when you are ready to load it.

If the screen receives no update for more than 2.5 seconds, **Local update
delayed** shows the age of the last update. The clock keeps counting from that
update. A paused item or hold stays frozen. The next update restores the usual
connection status.

Closing the screen keeps the kiosk running for other devices. Its icon in the
notification area brings the screen back, opens the settings or quits.

`"Service Timer.exe" --windowed` opens the kiosk in a normal window.

## Use the remote

Choose how to sign in when you first open Service Timer Remote.

- **Sign in with Planning Center** opens your browser. Each kiosk checks your
  church and your [access on that kiosk](ACCOUNTS.md#what-each-person-can-do).
  An administrator can give you control, allow viewing only or deny access.
- **Continue local only** uses the username and password of each kiosk.

The kiosk list shows your choice. **Sign out** or **Sign in…** there changes it.
To switch from Planning Center to a kiosk login, choose **Use a kiosk account**.
A kiosk without a Planning Center connection requires a kiosk account.

Find the kiosk under **On this network**. If missing, use **Enter address…**
with the actual HTTPS port, or **All settings › Phones and displays › Copy
pairing link** on the kiosk and **Paste link…** in the remote. Compare all
five symbols with the kiosk screen before signing in. See
[troubleshooting](TROUBLESHOOTING.md#the-phone-cannot-find-the-kiosk) if
the address is unreachable.

On the timer page, **Space** starts and pauses and the **left** and **right**
arrow keys change the item. These keys do nothing while you type. The button in
the title bar keeps a small timer above other windows.

The compact timer and the full page share one countdown. Late responses cannot
replace a newer reading.

If another operator changes the timer during a confirmation, the kiosk can
refuse the pending replacement, removal or hold release. Review the current
timer before trying again. **Clear** also checks the timer shown in Services.

On **Timer**, administrators can turn on **One controller at a time**. Choose
**Take control** before loading a service or running the timer. Choose **Release
control** to hand over. Administrators can also release another controller.
If a playback command is still in progress, both windows refresh who has
control when that command finishes. Use the full timer to change control.
On the kiosk itself open **All settings › Timer** to take control before
using the playback menu. **Send now** also needs control. Any operator can
still start an emergency hold or turn cues off. See
[Accounts](ACCOUNTS.md) for how control expires.

When a kiosk supports [ProPresenter cues](CUES-PLAN.md), **Timer** shows the next
timed cue and any recent failures or misses. Operators and administrators can
turn cues on or off there, including during a hold. The compact timer also
offers **Turn cues off** while cues are on. Both windows send the change
immediately. If a playback command is in progress, the cue switch waits
for an updated timer before it becomes available again.

Administrators can open **ProPresenter cues** in the sidebar. Save the private
IPv4 address and port from ProPresenter’s network settings. Load a service on
**Timer**, then add cues for its items. To start or stop a ProPresenter timer,
choose that action and enter the **Timer ID** from ProPresenter.
A missing item stays marked as unmatched
until you edit or remove its cue. **Send now** runs the saved action immediately
after confirmation, even with automatic cues off. Saving changes turns cues off,
so turn them on again when ready.

The timer page says **On schedule** when the estimated finish matches the
planned finish. Between updates, the predicted finish moves forward while a full-length
countdown is paused. A published deadline or recorded finish stays fixed.

## Network

The kiosk listens on port 443 with HTTPS. If another program uses that port it
takes 8443, or any free one, and shows the right address in its code. The
installer allows incoming TCP connections to the kiosk through Windows Firewall
on private and domain networks only. During Planning Center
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

The kiosk keeps its certificate across restarts and upgrades. If an upgrade
stops partway through, start the kiosk again to finish the import. It keeps
the settings and timer already copied. If the old settings or administrator
are damaged, restore `config.json` from backup. An existing certificate needs
both `kiosk-cert.pem` and its matching `kiosk-key.pem` to finish the import.

If the log reports a certificate date problem, check the clocks on both
computers. Service Timer Remote refuses
expired certificates even when paired. The kiosk never replaces one automatically.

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
V8 engine. The Windows kiosk checks ProPresenter cues on the host thread every
quarter second, including while the kiosk window is closed. A separate HTTP
client sends each action with a two-second timeout. It uses the saved private
address directly and never follows redirects.

The `Qa` build configuration can run on sample plans. It reads two environment
variables: `SERVICE_TIMER_QA_DATA` (a folder for all data) and
`SERVICE_TIMER_QA_SYNTHETIC_PCO=1` (sample plans, no contact with Planning
Center). Release builds do not contain this code, and the build script checks it.

The version in `windows/Directory.Build.props`, `installer/windows/kiosk.iss` and
`installer/windows/remote.iss` must match `package.json`.

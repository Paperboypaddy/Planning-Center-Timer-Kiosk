# Platforms

Every kiosk runs the same timer, sign-in and pairing code, and every kiosk
screen shows the same states in the same design. Only the shell differs.

Related: [SETUP.md](SETUP.md) · [DEPLOYMENT.md](DEPLOYMENT.md) · [README](../README.md)

---

## Apps

| Platform | Kiosk | Remote control |
| --- | --- | --- |
| Linux | GTK 4 and libadwaita app, in Rust | |
| Windows | WinUI 3 app (Fluent 2) | WinUI 3 app (Fluent 2) |
| macOS 14 or later | SwiftUI app | SwiftUI app |
| Apple TV | SwiftUI app | |
| Android TV | Android app | |
| iPhone, Android | | Flutter app with watch companions |

A computer with a screen, keyboard and pointer can be set up and operated
locally. To run a TV as a kiosk, have a phone ready for first setup and
control. A TV can also [follow another kiosk](TV.md#follow-another-kiosk).

On Windows and Android TV, switching between Wi-Fi and Ethernet can briefly
leave the kiosk without an address. The local screen keeps showing the loaded
timer with **No network** and checks for an address again automatically.
Android TV also keeps the local countdown in sync if it has to wait for
Planning Center before updating the screen.

On Mac and Apple TV, a countdown keeps time through sleep. When the app wakes,
it includes the time asleep in the countdown until the next update arrives.
Paused items stay paused.

## Differences

| Feature | Linux | Windows | macOS | TVs |
| --- | :---: | :---: | :---: | :---: |
| Planning Center sign-in with a phone | ✅ | ✅ | ✅ | ✅ |
| Planning Center sign-in on the kiosk itself | ✅ | ✅ | ✅ | |
| Found automatically on the network | ✅ | ✅ | ✅ | ✅ |
| [ProPresenter output](CUES-PLAN.md) | ✅ | ✅ | ✅ | Apple TV |
| TV power (CEC) | With `cec-client` and compatible hardware | | | |
| Restart schedule and phone-assisted network setup | Dedicated kiosks, including NixOS | | | |
| Install an update from settings | Dedicated Debian package installation with updater | | | |

```mermaid
flowchart TB
  Core["Shared code<br/>server/ and design/"]
  Core --> Host["tv-host/ bundle"]
  Host --> Linux["linux/<br/>Linux"]
  Host --> Apple["apple/<br/>macOS and Apple TV"]
  Host --> Windows["windows/<br/>Windows"]
  Host --> Android["mobile/android/tv<br/>Android TV"]
```

---

## Linux (Ubuntu, Debian, Raspberry Pi OS)

One app, on amd64 and arm64. It needs Ubuntu 24.04, Debian 13 or Raspberry Pi OS
based on Debian 13, or newer.

| Use | Install |
| --- | --- |
| A computer that is only a kiosk | `sudo bash install.sh` from the release |
| A window or second screen on a desktop | the `.deb` package |

See [SETUP.md](SETUP.md), also for moving a kiosk from an older release.

A computer that is only a kiosk runs the app under
[Cage](https://github.com/cage-kiosk/cage), as the user `kiosk`. Without a
screen it runs `service-timer --headless`, and TVs can follow it. On a desktop,
press Escape or move the mouse on the kiosk screen to show **Settings** and
**Close Screen**. `service-timer --windowed` shows it in a normal window.

On a desktop, open **Settings › This computer** to enable **Open at login**.
With multiple monitors in full screen, **Display** selects the TV. To keep
hosting while the screen is hidden, choose **Kiosk screen › Hide** and
leave Settings open. Closing the last window quits the app.

The kiosk tries port 8443 by default. Use the [reported port](SETUP.md#when-something-is-wrong)
if that port was busy. It uses the post-quantum
key exchange X25519MLKEM768 when the other side offers it. It serves no web
pages.

| | |
| --- | --- |
| Settings, accounts, certificate | `/var/lib/kiosk`, or `~/.local/share/service-timer` on a desktop |
| Ports and options | `/etc/default/service-timer` |
| Service and log | `service-timer-kiosk`, `journalctl -u service-timer-kiosk` |
| Updates | **Settings › This computer**, which checks the download before it installs |

---

## NixOS

Add the kiosk to an existing NixOS host flake. Use `x86_64-linux` or
`aarch64-linux`. Keep the host's hardware, boot, graphics and network settings.
On a Raspberry Pi, use `aarch64-linux` and your board's hardware module.

### Configure the host

Add this input to your flake. Replace `OWNER` and `REVISION` with the repository
owner and a commit or tag containing the native kiosk. Versions through
`2026.8.5-beta.2` use the older web panel.

```nix
inputs.kiosk.url = "github:OWNER/Planning-Center-Timer-Kiosk/REVISION";
```

Include `kiosk` in the arguments to `outputs`. Copy
[`nix/example-configuration.nix`](../nix/example-configuration.nix) beside the
host's `flake.nix`. In your host's `nixosSystem`, keep the existing modules
and add these two entries. Track the new file if the flake uses Git.

```nix
modules = [
  ./configuration.nix
  kiosk.nixosModules.default
  ./example-configuration.nix
];
```

The example starts with a **local screen**. Connect a display, or set
`localDisplay = false` first if using the screenless setup below. Run these
commands in the host flake directory, replacing `my-kiosk` with the name in
`nixosConfigurations`.

```sh
nixos-rebuild build --flake .#my-kiosk
sudo nixos-rebuild switch --flake .#my-kiosk
journalctl -b -u cage-tty1 -u planningcenter-timer-kiosk
```

### First setup

- **With a screen**, `localDisplay = true` starts Cage on tty1. Scan the code in
  Service Timer or choose **Sign In on This Computer** to use Chromium. If this
  host will run without the screen, pair a desktop remote now or
  [enroll a following TV](TV.md#follow-another-kiosk) under **Settings › Phones
  and displays › Add…**. Check that it is online. Set `localDisplay = false` and
  rebuild with the same `stateDir`. Sign back in on the remote after the restart.
- **Without a screen** (the module default), discovering a new kiosk on the LAN
  alone cannot create the administrator. Stand next to it and choose **Set up a
  kiosk without a screen** in the phone app within 15 minutes of startup. With
  Bluetooth LE and a working cable connection, choose **Keep this network**.
  For [setup over the kiosk's hotspot](NETWORK-SETUP.md#a-kiosk-without-a-screen),
  the kiosk needs to be offline with Wi-Fi managed by NetworkManager. Join its
  **Service Timer XXXX** Wi-Fi on the phone first. If neither route is available
  or you need to enroll the first TV, use a temporary local screen as above.
  Plugging in a monitor alone leaves the headless service running.

### Check the installation

The journal should say `Service Timer … is ready on port …`. With
`localDisplay = false`, check `planningcenter-timer-kiosk.service`. Otherwise
check `cage-tty1.service`. If a port is busy, the app tries the next one, then
a free port. Check the port it actually reports against your firewall.

| Option under `services.planningcenter-timer-kiosk` | What to check |
| --- | --- |
| `panelPort` | The kiosk tries TCP 8443 first and 443 by default for older pairings. Use `8443` for a single port. Leave 3001 free for local sign-in. |
| `openFirewall` | By default the module opens the configured TCP ports, UDP 5353 for discovery, and UDP 53 and 67 when hotspot setup is enabled with NetworkManager. |
| `setup` | Defaults to `"auto"`. Use `"bluetooth"`, `"hotspot"` or `"off"` to limit setup. Check rebuild warnings for disabled Bluetooth or NetworkManager. |
| `stateDir` | Defaults to `/var/lib/planningcenter-timer-kiosk`. Keep the same private directory for settings, accounts and certificate when changing modes or updating. |

For updates, change the pinned revision in the host flake and repeat the build
and switch. If migrating from the older web panel, retire any custom Caddy rules
for the kiosk so the app can listen on the old port itself.

---

## Windows

See [WINDOWS.md](WINDOWS.md). Installing over the older Electron version keeps
the kiosk's identity, accounts and services, so paired phones stay paired.

---

## Apple TV and Android TV

See [TV.md](TV.md).

---

## macOS

The kiosk and remote use the Mac's preferred language at launch. To use
Spanish for just one of them, select the app under **System Settings → General
→ Language & Region → Applications** and choose Spanish. Restart the app.
The browser page that ends sign-in follows the app. English is the fallback.

Use `kioskText` for interface copy and `%@` for a value such as a service name.
Translations are in `macos/Controls/es.lproj/Kiosk.strings`. Each app has its
own `es.lproj/InfoPlist.strings` for the local network prompt. Check coverage
with `node --test test/macos-localization.test.js`.

Start **Service Timer** on the Mac hosting the timer. Use **Service Timer
Remote** on a second computer. Allow local network access when prompted.

1. On the kiosk choose **Sign In on This Mac** or follow the [phone setup
   steps](../README.md#start).
2. On the Mac, enter the new kiosk administrator's username, password and
   confirmation. Select **Continue**, then **Sign In with Planning Center**.
   Finish in the browser. If you chose **Not Now**, return through
   **Settings › Planning Center**.
3. Select a plan when ready to put it on the screens. Check the title and
   **Paused** before starting the [service](OPERATIONS.md).
4. In full screen with multiple displays, use **Display** in the menu bar
   item to select the TV. **Hide Kiosk Screen** leaves the host running.
   Use **Show Kiosk Screen** to bring it back. **Quit Service Timer** stops
   the host and disconnects controllers.

**Service Timer** fills the screen, keeps the display awake and adds a menu bar
item. Move the pointer to show **Settings**. **Settings › This Mac** has *Open
at login*. Start it with `--windowed` to try it in a normal window.

**Service Timer Remote** finds kiosks on the network. Match the five symbols
with the kiosk screen, then sign in. Space starts and pauses, and the left and
right arrows change the item. **Timer › Compact Timer** stays above other apps.
You can close the main window and leave the compact timer open. It keeps
checking the kiosk and shows **Reconnecting** until it gets a fresh countdown
after losing the connection.

Administrators can turn on [one controller at a time](ACCOUNTS.md#one-controller-at-a-time)
above **Timer** or **Services**. Take or release control there, even before a
service is loaded. The same rules apply to keyboard shortcuts.

When the kiosk supports [ProPresenter cues](CUES-PLAN.md), the Timer page
shows **Automatic cues**, the next timed cue and any recent problem. Open
**ProPresenter…** to inspect the service and its recent results. Administrators
can also edit the connection, set up item cues and send a test. When cues
are on, the compact timer has a lightning bolt button to turn them off.

On both Mac apps, a service choice or hold release applies to the timer you
saw when you chose it. If another operator changed it in the meantime, check
the timer and try again. Closing setup during an import may leave the service
saved, but stops the picker from sending a later load command. A failed stage
cue leaves the text in place to retry.

The kiosk's certificate, accounts and Planning Center tokens are in the
login keychain.

### Build from source

Open `macos/ServiceTimerMac.xcodeproj` and build the `ServiceTimer` or
`ServiceTimerRemote` scheme. Node and `npm ci` are needed for the shared host
bundle. From the command line:

```bash
xcodebuild -project macos/ServiceTimerMac.xcodeproj -scheme ServiceTimer -configuration Release build
```

> [!NOTE]
> Builds are signed for local use only. Sharing them with other Macs needs a
> Developer ID certificate and notarization.

### Moving from the older Mac kiosk

The earlier macOS kiosk used Homebrew, Caddy and Chrome. Its settings are
not imported. Keep the old launch agent available until you verify the new
setup. To stop the old agent and prevent it from starting at the next login,
move its file out of `LaunchAgents`.

```bash
agent="$HOME/Library/LaunchAgents/com.planningcenter.kiosk.plist"
launchctl bootout "gui/$(id -u)" "$agent"
mv -n "$agent" "$HOME/com.planningcenter.kiosk.plist.disabled"
```

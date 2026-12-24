# Platforms

Every kiosk runs the same timer, sign-in and pairing code, and every kiosk
screen shows the same states in the same design. Only the shell differs.

Related: [SETUP.md](SETUP.md) · [DEPLOYMENT.md](DEPLOYMENT.md) · [README](../README.md)

---

## Apps

| Platform | Kiosk | Remote control |
| --- | --- | --- |
| Linux | Node service with a Chromium screen | Web panel |
| Windows | WinUI 3 app (Fluent 2) | WinUI 3 app (Fluent 2) |
| macOS 14 or later | SwiftUI app | SwiftUI app |
| Apple TV | SwiftUI app | |
| Android TV | Android app | |
| iPhone, Android | | Flutter app with watch companions |

A TV can also [follow another kiosk](NATIVE-TV.md) instead of hosting.

## Differences

| Feature | Linux | Windows | macOS | TVs |
| --- | :---: | :---: | :---: | :---: |
| Planning Center sign-in with a phone | ✅ | ✅ | ✅ | ✅ |
| Planning Center sign-in on the kiosk itself | ✅ | ✅ | ✅ | |
| Found automatically on the network | ✅ | ✅ | ✅ | ✅ |
| TV power (CEC) and daily reboot | ✅ | | | |
| Wi-Fi setup | Raspberry Pi | | | |
| Update from the panel | Debian | | | |

```mermaid
flowchart TB
  Core["Shared code<br/>server/ and design/"]
  Core --> Linux["Linux<br/>Express, public/kiosk.html"]
  Core --> Host["tv-host/ bundle"]
  Host --> Apple["apple/<br/>macOS and Apple TV"]
  Host --> Windows["windows/<br/>Windows"]
  Host --> Android["mobile/android/tv<br/>Android TV"]
```

---

## Linux (Raspberry Pi OS / Debian / Ubuntu)

Primary, best-tested target — arm64 and amd64.

```bash
sudo ./kiosk/install.sh
```

Installs packages, the X/lightdm kiosk session, the control server, Caddy
(HTTPS on :443), and optionally Tailscale. See [SETUP.md](SETUP.md).

---

## NixOS (local timer server)

Enable the module to start the local timer server and HTTPS control panel.
Pair an Apple TV or Android TV using [the native display guide](NATIVE-TV.md).
This setup runs without Chromium on the NixOS host.

**Upgrading an existing HDMI kiosk?** If your NixOS configuration only sets
`services.planningcenter-timer-kiosk.enable = true`, add
`services.planningcenter-timer-kiosk.localDisplay = true` before upgrading to
keep the timer visible on the attached TV.

**Releases:** pin a published GitHub release tag (same tags as Windows/Linux).
There is no separate Nix binary — the tag *is* the flake ref. CI runs
`nix flake check` on `x86_64-linux` and `aarch64-linux` for every PR, push to
`main`, and published release.

```nix
{
  # Prefer a release tag in production:
  inputs.kiosk.url = "github:Paperboypaddy/Planning-Center-Timer-Kiosk/2026.8.5";
  # Or follow main while developing:
  # inputs.kiosk.url = "github:Paperboypaddy/Planning-Center-Timer-Kiosk";

  outputs = { nixpkgs, kiosk, ... }: {
    nixosConfigurations.my-kiosk = nixpkgs.lib.nixosSystem {
      system = "x86_64-linux"; # or aarch64-linux
      modules = [
        kiosk.nixosModules.default
        {
          services.planningcenter-timer-kiosk.enable = true;
        }
      ];
    };
  };
}
```

See [`nix/example-configuration.nix`](../nix/example-configuration.nix).

For a Raspberry Pi, set the host system to `aarch64-linux` and include the
hardware configuration for your Pi model. The host configuration supplies the
bootloader, storage, networking, and graphics support.

After switching, open the HTTPS panel from another LAN device and create the
administrator account. Pair a TV from the **Native TV displays** section.
For a TV plugged directly into the Pi via HDMI, set
`services.planningcenter-timer-kiosk.localDisplay = true` to show the same
local timer in a fullscreen Chromium window under Cage.

Inspect the current boot's service logs with `journalctl`.

```sh
journalctl -b -u planningcenter-timer-kiosk \
  -u planningcenter-timer-kiosk-cert -u caddy
```

| | |
| --- | --- |
| State | `/var/lib/planningcenter-timer-kiosk` |
| Admin | Create on first panel visit (`https://<hostname>.local`) |
| Updates | Bump the flake input → `nixos-rebuild switch` (not the panel button) |

Packaging under `nix/` is shaped for a future nixpkgs PR (`package.nix` +
module).

---

## Windows

See [WINDOWS.md](WINDOWS.md). Installing over the older Electron version keeps
the kiosk's identity, accounts and services, so paired phones stay paired.

---

## macOS

Open `macos/ServiceTimerMac.xcodeproj` and build the `ServiceTimer` or
`ServiceTimerRemote` scheme. Node and `npm ci` are needed for the shared host
bundle. From the command line:

```bash
xcodebuild -project macos/ServiceTimerMac.xcodeproj -scheme ServiceTimer -configuration Release build
```

**Service Timer** fills the screen, keeps the display awake and adds a menu bar
item. Move the pointer to show **Settings**. **Settings › This Mac** has *Open
at login*. Start it with `--windowed` to try it in a normal window.

**Service Timer Remote** finds kiosks on the network. Match the five symbols
with the kiosk screen, then sign in. Space starts and pauses, and the left and
right arrows change the item. **Timer › Compact Timer** stays above other apps.

macOS asks once whether each app may use the local network. Allow it, or phones
and remotes cannot connect. The kiosk's certificate, accounts and Planning
Center tokens are in the login keychain.

The earlier macOS kiosk, which used Homebrew, Caddy and Chrome, is gone. Its
settings are not imported. Set up the new app, then remove the old one:

```bash
launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.planningcenter.kiosk.plist
rm ~/Library/LaunchAgents/com.planningcenter.kiosk.plist
```

> [!NOTE]
> Builds are signed for local use only. Sharing them with other Macs needs a
> Developer ID certificate and notarization.

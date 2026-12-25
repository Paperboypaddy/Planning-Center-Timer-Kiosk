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

A TV can also [follow another kiosk](TV.md#follow-another-kiosk) instead of hosting. Every
kiosk also has its own **Settings**, so a remote is never required.

## Differences

| Feature | Linux | Windows | macOS | TVs |
| --- | :---: | :---: | :---: | :---: |
| Planning Center sign-in with a phone | ✅ | ✅ | ✅ | ✅ |
| Planning Center sign-in on the kiosk itself | ✅ | ✅ | ✅ | |
| Found automatically on the network | ✅ | ✅ | ✅ | ✅ |
| TV power (CEC) and daily reboot | ✅ | | | |
| Network setup with a phone, over Bluetooth or a hotspot | ✅ | | | |
| Update from the settings | Ubuntu, Debian | | | |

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

The kiosk answers paired apps on port 8443 with TLS. It uses the post-quantum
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

Enable the module to run the kiosk without a screen of its own. Phones control
it, and an Apple TV or Android TV can [follow it](TV.md#follow-another-kiosk).

For a TV connected to this computer, also set
`services.planningcenter-timer-kiosk.localDisplay = true`. The app then fills
that screen under Cage.

**Upgrading?** The option names stay the same, and so do the accounts and paired
phones. The kiosk now answers on 8443 as well as on `panelPort`. Caddy and the
web panel are gone. Remove your own settings for them, if any.

**Releases:** pin a published GitHub release tag (same tags as Windows/Linux). Use
one that is newer than 2026.8.5-beta.2, the last with the older kiosk.
There is no separate Nix binary — the tag *is* the flake ref. CI runs
`nix flake check` on `x86_64-linux` and `aarch64-linux` for every PR, push to
`main`, and published release.

```nix
{
  # Prefer a release tag in production:
  inputs.kiosk.url = "github:Paperboypaddy/Planning-Center-Timer-Kiosk/YYYY.M.DNN";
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

After switching, scan the code on the screen with the phone app. Without a
screen, open Service Timer on a phone on the same network and choose the kiosk.

```sh
journalctl -b -u planningcenter-timer-kiosk -u cage-tty1
```

| | |
| --- | --- |
| State | `/var/lib/planningcenter-timer-kiosk` |
| Updates | Change the flake input, then `nixos-rebuild switch` (not from the app) |

Packaging under `nix/` is shaped for a future nixpkgs PR (`package.nix` +
module).

---

## Windows

See [WINDOWS.md](WINDOWS.md). Installing over the older Electron version keeps
the kiosk's identity, accounts and services, so paired phones stay paired.

---

## Apple TV and Android TV

See [TV.md](TV.md).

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

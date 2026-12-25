# Set up a Linux kiosk

This guide turns a Raspberry Pi, a mini PC or any other computer with a TV into
a Service Timer kiosk. For NixOS, Windows, macOS and TVs, see
[PLATFORMS.md](PLATFORMS.md). Pairing and sign-in are the same everywhere.

## What you need

| System | Oldest version | Computers |
| --- | --- | --- |
| Ubuntu | 24.04 | 64-bit PC (amd64) or ARM (arm64) |
| Debian | 13 | 64-bit PC or ARM |
| Raspberry Pi OS, 64-bit | the version based on Debian 13 | Raspberry Pi 3 or newer |

The app needs GTK 4.14 and libadwaita 1.5, which older versions do not have. A
32-bit system does not work.

## 1. Install

**A computer that is only a kiosk.** The kiosk starts by itself and replaces the
login screen:

```bash
curl -fsSLO https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/releases/latest/download/install.sh
```

```bash
sudo bash install.sh
```

**A normal desktop computer.** Download the `.deb` package from the
[releases page](https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/releases)
and install it. **Service Timer** then appears with your other apps.

```bash
sudo apt install ./service-timer_*.deb
```

| Option for `install.sh` | Effect |
| --- | --- |
| `KIOSK_PANEL_PORT=443` | Also answer on this port. The kiosk always answers on 8443 |
| `KIOSK_PI_SETUP=1` | A Raspberry Pi without a network offers a Wi-Fi hotspot for its first setup |
| `KIOSK_VERSION=2026.8.5` | Install this release and not the newest |
| `KIOSK_STAGE_IMAGE=1` | Prepare a disk image. See [below](#prepare-a-disk-image) |

Put the option before `bash`, for example `sudo KIOSK_PI_SETUP=1 bash install.sh`.
The choices are kept in `/etc/default/service-timer`.

## 2. Sign in

The kiosk screen shows a code.

**With a phone:** Install Service Timer on an iPhone or Android phone and join
the kiosk's network. Choose **Scan kiosk QR** in the app and scan the screen.
Create the administrator with a password of at least eight characters.
Planning Center sign-in then opens by itself. A code works for three minutes,
and the screen shows a new one when it expires.

**On the kiosk:** Connect a keyboard and mouse. Choose **Sign In on This
Computer**. Create the administrator, sign in to Planning Center in the browser
that opens, and choose a service.

Use a Planning Center account that can see Services. The kiosk only reads
services. It never sees your password. It keeps the sign-in on this computer,
in a file that only the kiosk's own account can read.

More phones pair by matching five symbols with the kiosk screen. To show the
code again, open **Settings › Phones and displays**.

## 3. Choose a service

On the phone, tap **Choose service**. On the kiosk, press Escape or move the
mouse, then open **Settings › Services**. A loaded service keeps running without
internet. Phones still need the local network.

## Move an older kiosk to this version

Releases up to 2026.8 used a web server and a Chromium window. To move, install
the update from the kiosk's own update page, or run `install.sh` as above. The
system must be one of the versions in the table. If it is older, the installer
stops before it changes anything.

- Accounts, saved services, the Planning Center sign-in, paired phones and TVs
  all stay. The certificate moves to the new app, so no phone has to pair again.
- The kiosk still answers on its old port, and now also on 8443.
- The web panel is gone. Use the kiosk's own **Settings**, a phone, or the
  remote control app for Windows or Mac.
- The installer turns off the old services, Caddy and LightDM. It does not
  uninstall their packages. If nothing else uses them:

```bash
sudo apt purge caddy nodejs lightdm matchbox-window-manager unclutter
```

- The installer no longer sets up Tailscale. An existing Tailscale keeps working.

## Wi-Fi hotspot for the first setup

This is a pilot for the Raspberry Pi with NetworkManager. Turn it on with
`KIOSK_PI_SETUP=1`. If a new kiosk has no network for 30 seconds, it starts a
temporary one:

1. Join it with the phone's camera and the first code on the screen.
2. Stay connected without internet. Scan the second code in Service Timer and
   create the administrator.
3. Choose **Connect kiosk to Wi-Fi** and enter the network of the building.
4. Join that network with the phone, open the kiosk again and sign in to
   Planning Center.

If that network does not work, the kiosk makes a new hotspot. If no code
appears, use an Ethernet cable.

## Prepare a disk image

On a fresh system, run the installer with `KIOSK_STAGE_IMAGE=1`. It installs
everything and starts nothing. Shut down and copy the disk. Each copy makes its
own certificate at its first start. Never copy the disk of a kiosk that was
already used: every copy would have the same identity.

Remove accounts, network settings and the machine ID of the base system with its
own imaging tools. The installer does not do that.

## When something is wrong

See what the kiosk says:

```bash
journalctl -b -u service-timer-kiosk
```

| Problem | What to check |
| --- | --- |
| A phone does not find the kiosk | Both must be on the same network. Guest Wi-Fi often keeps devices apart |
| The screen stays black | `systemctl status service-timer-kiosk`. The kiosk needs a TV that is on when it starts |
| "Another sign-in is open" | Close other Service Timer windows on this computer. Sign-in needs port 3001 for a moment |
| No browser opens for sign-in | Install one, for example `sudo apt install chromium`, or sign in with a phone |
| Planning Center asks for sign-in again | Someone disconnected it, or the kiosk was off for months. Sign in again |
| An update stopped | `journalctl -u 'service-timer-update@*'`. The installed version keeps working |

To get the login screen back, and stop the kiosk:

```bash
sudo systemctl disable --now service-timer-kiosk && sudo systemctl enable --now gdm3
```

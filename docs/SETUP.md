# Set up a Linux kiosk

This guide turns a Raspberry Pi, a mini PC or any other computer with a TV into
a Service Timer kiosk. For NixOS, Windows, macOS and TVs, see
[PLATFORMS.md](PLATFORMS.md). Pairing and sign-in are the same everywhere.

> [!IMPORTANT]
> This kiosk is not in a published release yet. Releases 2026.8.4 and
> 2026.8.5-beta.2 are the older kiosk and have no `install.sh` to download, so the
> commands below work only after the next release.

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
| `KIOSK_PANEL_PORT=443` | Also answer on this port. The kiosk always answers on 8443. An update from an older kiosk keeps its port by itself |
| `KIOSK_SETUP=hotspot` | How a phone gives the kiosk its Wi-Fi: `auto`, `bluetooth`, `hotspot` or `off`. See [below](#give-the-kiosk-a-network) |
| `KIOSK_VERSION=2026.8.5` | Install this release and not the newest |
| `KIOSK_STAGE_IMAGE=1` | Prepare a disk image. See [below](#prepare-a-disk-image) |

Put the option before `bash`, for example `sudo KIOSK_PANEL_PORT=443 bash install.sh`.
The choices are kept in `/etc/default/service-timer`:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SERVICE_TIMER_PORTS` | `8443` | Ports to answer on, up to four. Phones are told the first |
| `SERVICE_TIMER_SETUP` | `auto` | How a phone gives the kiosk its Wi-Fi: `auto` (Bluetooth, or else a hotspot), `bluetooth`, `hotspot` or `off` |
| `KIOSK_PCO_API_KEY` | — | Only from an older setup. Used until someone signs in to Planning Center |

To use a change, run `sudo systemctl restart service-timer-kiosk`.

## 2. Sign in

The kiosk screen shows a code.

**With a phone:** Install Service Timer on an iPhone or Android phone and join
the kiosk's network. (If the kiosk has no network yet, [the phone can choose
one](#give-the-kiosk-a-network).) Choose **Scan kiosk QR** in the app and scan the screen.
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

Releases up to 2026.8.5-beta.2 used a web server and a Chromium window. To move, install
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

## Give the kiosk a network

An Ethernet cable is the simplest way. For Wi-Fi, a phone can choose the network,
at the first setup and whenever the network goes away. The kiosk waits 30 seconds
after its start, or a minute later on, and then shows a code.

**With Bluetooth.** Turn Bluetooth on in the phone. Scan the code in Service
Timer and choose the network.

**Without Bluetooth,** the kiosk opens its own Wi-Fi and shows two codes:

1. Scan the first code with the phone's camera to join the kiosk.
2. Stay connected without internet. Scan the second code in Service Timer and
   choose the network. The phone goes back to its own Wi-Fi.

If the network does not work, the code comes back. If the old network returns,
the kiosk uses it again and the code goes away. A timer keeps running all the
time, with a small code below it.

Anyone who can read the screen can choose the network of a kiosk that has none.
They cannot see or change anything else.

**A kiosk without a screen.** Choose **Set up a kiosk without a screen** in
Service Timer and stand near the kiosk. A new kiosk needs no code for 15 minutes
after it starts. Later, turn it off and on, or sign in with a kiosk
administrator's username and password.

This needs NetworkManager for the Wi-Fi, which Raspberry Pi OS and Ubuntu Desktop
have. Ubuntu Server uses something else. The installer says so and changes
nothing: set up the Wi-Fi there, or use a cable. To choose Bluetooth or the
hotspot only, or neither, change `SERVICE_TIMER_SETUP` in
`/etc/default/service-timer` to `bluetooth`, `hotspot` or `off`.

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

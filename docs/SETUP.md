# Setup guide

Get a kiosk running on real hardware in this order:

1. Install
2. Scan the kiosk QR in Service Timer
3. Sign in on the phone and load a plan
4. Reach the control panel
5. Add services

This guide is for Raspberry Pi OS, Debian, or Ubuntu on **arm64 or amd64** with
a display attached. For NixOS, Windows and macOS see [PLATFORMS.md](PLATFORMS.md).
Pairing and sign-in are the same everywhere.

---

## Prerequisites

`kiosk/install.sh` installs system packages for you (X, lightdm, Chromium,
Node.js ≥ 18, avahi, cec-utils, Caddy, optional Tailscale). You only need a
supported OS and an attached TV.

To pre-install manually:

```bash
sudo apt update
sudo apt install -y nodejs chromium xorg lightdm x11-xserver-utils unclutter \
  matchbox-window-manager xauth avahi-daemon cec-utils
```

> [!NOTE]
> **Ubuntu** ships Chromium as a snap (awkward for kiosks), so `install.sh`
> uses **Google Chrome** there. Debian / Raspberry Pi OS get the real
> `chromium` package. The launcher auto-detects the binary. Node must be ≥ 18;
> the installer upgrades older distro Node to 20 LTS.

---

## 1. Install

```bash
git clone https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk.git
cd Planning-Center-Timer-Kiosk
sudo ./kiosk/install.sh
```

This installs to `/opt/kiosk`, creates `/var/lib/kiosk`, sets up the lightdm
kiosk session, starts the control-server and browser units, configures Caddy
(HTTPS on :443), and optionally Tailscale. The idle screen shows the setup QR once HTTPS is ready.

---

## 2. Pair the first phone

To finish on the kiosk itself instead, plug in a mouse and keyboard and choose
**Sign in on this computer** on the kiosk screen. It creates the administrator,
opens Planning Center sign-in and lets you choose a service.

Install Service Timer on iPhone or Android. Join the kiosk network and allow
local network and camera access. Choose **Scan kiosk QR** inside the app and
scan the kiosk screen. The phone checks the HTTPS certificate against the QR.
Choose an administrator name and a password of at least eight characters
(up to 72 UTF-8 bytes). The first claim skips the emoji check. A setup code
expires after three minutes. Scan the current screen again if it expires.

A remote web browser can sign in after setup. For a headless installation use
the local control panel at `http://127.0.0.1:3001` on the kiosk machine to
create the administrator. Additional phones match the five symbols and sign
in. A restart requires a new login while preserving the pairing identity.

### Optional Raspberry Pi hotspot pilot

Use a networked installation first. Set `KIOSK_PI_SETUP=1` for a **fresh**
Linux install to enable the pilot. Existing installations can use a systemd
environment override for `kiosk-control`. Leave the option off on other hosts.
NetworkManager must be running, the adapter must support access point mode
and the service account must already have permission to manage Wi-Fi.
The installer grants no additional network privileges.

After 30 seconds without an active Ethernet or Wi-Fi connection, a fresh
supported Pi attempts to start a temporary network. Use the phone camera for
the Wi-Fi QR, remain connected without internet, then use **Scan kiosk QR**
inside Service Timer for the second code. Create the administrator. Choose
**Connect kiosk to Wi-Fi**, enter the venue network details and reconnect
the phone to that network. Reopen the same kiosk before signing in to
Planning Center. A failed join attempts to create a new temporary network.
Use its new Wi-Fi QR and the existing administrator. If no QR appears,
connect Ethernet and verify NetworkManager support and permissions locally.

This path requires the updated controller. The previously distributed beta
predates the Wi-Fi form. Only simulated handover has been verified. Install
separately on each machine. Never duplicate a configured disk image.

## 3. Connect Planning Center and load a plan

After you scan the code and create the administrator, Planning Center sign-in
opens on the phone by itself. If you closed it, choose **Sign in to Planning
Center**. Complete sign-in in the
system browser using an account with Services access. Return to the app,
choose an upcoming plan, preview it and load it. A loaded timer continues
locally when internet access is lost. The controller still needs LAN access.

If interrupted after administrator creation, sign in with that account and
resume from **Production tools**. Disconnect there to revoke the connection.
A kiosk that still uses an API key from an older setup keeps working. Signing
in replaces the key.

The phone returns the authorization result to the kiosk. The kiosk keeps
the verifier and stores rotating credentials separately from configuration
in `<config path>.pco-credentials`. The file is restricted to the service user. Exclude it and its temporary
files from backups, images and diagnostic bundles.

---

## 4. Start the kiosk browser

```bash
sudo systemctl enable --now kiosk-browser.service
```

Chromium runs fullscreen at `http://127.0.0.1:3001/kiosk`. On a crash, systemd
restarts it and the screen reconnects by itself.

---

## 5. Reach the control panel

With `avahi-daemon` installed, open:

```text
https://<hostname>.local
```

Examples: `https://raspberrypi.local`, `https://orangepizero3.local`. Same
Wi-Fi/LAN required. Accept the self-signed cert warning once per device.

Sign in with the account created in step 2. Change the password under **Settings → Change
password**.

If `.local` does not resolve (some phones), use the IP from `ip -4 addr show`:
`https://<ip>`.

### Optional: Tailscale

Say yes during install, or run with `KIOSK_TAILSCALE=yes`:

```bash
sudo tailscale up          # authenticate via the printed link
```

Then reach the panel from your tailnet at `https://<machine-name>.ts.net`
(same login, same cert warning). Local LAN access is unchanged.

---

## 6. Add services

Choose **Add from Planning Center** in the panel, or **Choose service** on the
phone, and select an upcoming plan. It loads on the kiosk screen. **Clear
screens** returns to the ready screen.

---

## Raspberry Pi OS Lite (headless)

Headless images need an X session. Pieces live under `kiosk/lightdm/`:

```bash
sudo apt install -y xorg lightdm matchbox-window-manager x11-xserver-utils

# Autologin into the kiosk session (edit autologin-user to match)
sudo cp kiosk/lightdm/50-kiosk-autologin.conf /etc/lightdm/lightdm.conf.d/

# Minimal session + X access for the systemd Chromium unit
sudo cp kiosk/lightdm/kiosk-session.sh /usr/local/bin/kiosk-session.sh
sudo cp kiosk/lightdm/kiosk.desktop /usr/share/xsessions/kiosk.desktop
sudo chmod +x /usr/local/bin/kiosk-session.sh

sudo systemctl set-default graphical.target
sudo reboot
```

- `launch-kiosk.sh` waits for X before starting Chromium (avoids boot races).
- Do **not** pass `-use_corner` to `matchbox-window-manager` (invalid; ends
  the session).
- Keep `User=` / `XAUTHORITY=` in `kiosk-browser.service` aligned with the
  console user.

---

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Panel unreachable | `systemctl status caddy kiosk-control`, `journalctl -u caddy -f`, `.local` name, Caddy on :443 |
| Blank / error on TV | Panel status badge; `systemctl status kiosk-browser.service`; `pgrep -a chromium` |
| Planning Center asks for sign-in again | Someone disconnected it, or the kiosk was offline for months. Sign in again |

---

## Orange Pi Zero 3 notes

App logic is architecture-agnostic. Only the launch layer needs care:

- Set `KIOSK_BROWSER_USER` when running `install.sh` so it matches the
  graphical autologin user (`orangepi`, custom `kiosk`, …). Keep
  `User=` / `XAUTHORITY=` in sync.
- Prefer GPU drivers + `chrome://gpu` over adding `--disable-gpu` — see README
  platform notes.

## Preparing an appliance template

On a disposable, networked Pi OS template with NetworkManager and a suitable
Wi-Fi adapter, the installer accepts `KIOSK_STAGE_IMAGE=1` together with
`KIOSK_PI_SETUP=1`. Staging refuses existing kiosk directories or a previous
kiosk identity. It installs packages and enables services, defers kiosk startup
and certificate creation, and skips Tailscale. Shut down before rebooting.
Use the normal base image tooling to remove provisioning accounts, network
profiles and host-specific OS identity before capture. This installer only
stages the application. It does not sanitize the base OS or write a disk image.

On first boot, `kiosk-first-boot.service` generates the certificate and key
before Caddy and the controller. Verify two independent installations have
different fingerprints, updates keep each identity, and no configured kiosk
state was included in the image. Complete hardware commissioning before use.

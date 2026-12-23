#!/usr/bin/env bash
# One-shot installer for the Planning Center kiosk controller.
#
# Targets Raspberry Pi OS, Debian, and Ubuntu on arm64 or amd64 (SBCs and
# Mini PCs). Installs everything: system packages, the X/lightdm kiosk
# session, the control server, Caddy (HTTPS), and optionally
# Tailscale for remote access.
#
# Usage:  sudo ./kiosk/install.sh
#
# Env overrides:
#   KIOSK_DEST_DIR           install location          (default /opt/kiosk)
#   KIOSK_CONFIG_DIR         config + profile dir      (default /var/lib/kiosk)
#   KIOSK_BROWSER_USER       X session (browser) user  (default kiosk)
#   KIOSK_CONTROL_USER       control server user       (default kiosk)
#   KIOSK_STAGE_IMAGE        prepare fresh template, defer identity and startup to boot (1)
#   KIOSK_PI_SETUP           opt in to offline first-run Pi hotspot (1)
#   KIOSK_TAILSCALE          "yes"/"no" Tailscale      (default: prompt)
#   KIOSK_TAILSCALE_AUTHKEY  Tailscale auth key        (optional)
#   KIOSK_SKIP_PACKAGES      "1" skip apt installs     (pre-provisioned boxes)
#   KIOSK_PANEL_PORT         HTTPS port for the panel  (default 443)
set -euo pipefail

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST_DIR="${KIOSK_DEST_DIR:-/opt/kiosk}"
CONFIG_DIR="${KIOSK_CONFIG_DIR:-/var/lib/kiosk}"
BROWSER_USER="${KIOSK_BROWSER_USER:-kiosk}"
CONTROL_USER="${KIOSK_CONTROL_USER:-kiosk}"
NODE_BIN=""

STAGE_IMAGE="${KIOSK_STAGE_IMAGE:-0}"
if [[ "$STAGE_IMAGE" == 1 ]]; then
  # Only prepare a new, disposable template. Never erase installed state.
  if [[ -e /etc/caddy/kiosk-cert.pem || -e /etc/caddy/kiosk-key.pem ||
        -e "$DEST_DIR" || -e "$CONFIG_DIR" || -n "${KIOSK_PCO_API_KEY:-}" ]]; then
    echo "Image staging requires a fresh template without kiosk state or credentials." >&2
    exit 1
  fi
  KIOSK_TAILSCALE=no
elif [[ "$STAGE_IMAGE" != 0 ]]; then
  echo "KIOSK_STAGE_IMAGE must be 0 or 1" >&2
  exit 1
fi

# Preserve the original user choices when reinstalling from a fresh checkout.
# update.sh already loads this file, but manual install.sh reruns need the same
# behavior or the browser user can silently fall back to the control user.
if [[ -f "$CONFIG_DIR/.install-env" ]]; then
  # shellcheck disable=SC1091
  set -a; . "$CONFIG_DIR/.install-env"; set +a
fi

PI_SETUP="${KIOSK_PI_SETUP:-0}"
case "$PI_SETUP" in 0|1) ;; *) echo "KIOSK_PI_SETUP must be 0 or 1" >&2; exit 1 ;; esac
PANEL_PORT="${KIOSK_PANEL_PORT:-443}"
if ! [[ "$PANEL_PORT" =~ ^[1-9][0-9]{0,4}$ ]] || (( PANEL_PORT > 65535 )); then
  echo "Invalid HTTPS panel port" >&2
  exit 1
fi

# --- OS / architecture support ------------------------------------------------
if [[ ! -f /etc/os-release ]]; then
  echo "error: cannot detect the OS (/etc/os-release missing). Debian/Ubuntu only." >&2
  exit 1
fi
# shellcheck disable=SC1091
. /etc/os-release
case "${ID:-}" in
  debian|ubuntu|raspbian) ;;
  *)
    echo "error: only Debian and Ubuntu are supported (found '${ID:-unknown}')." >&2
    exit 1
    ;;
esac
ARCH="$(dpkg --print-architecture 2>/dev/null || echo unknown)"
case "$ARCH" in
  amd64|arm64) ;;
  *)
    echo "error: unsupported architecture '$ARCH' (amd64/arm64 only)." >&2
    exit 1
    ;;
esac
echo "==> Installing on ${PRETTY_NAME:-$ID} ($ARCH)"

# --- System packages ----------------------------------------------------------
if [[ "${KIOSK_SKIP_PACKAGES:-}" != "1" ]]; then
  echo "==> Installing system packages (this can take a while)"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq curl ca-certificates git gnupg \
    xorg lightdm xinit x11-xserver-utils unclutter \
    matchbox-window-manager xauth avahi-daemon fonts-noto-color-emoji \
    || { echo "error: failed to install X/kiosk packages" >&2; exit 1; }

  # Node.js (>= 18 required). Use the distro package if it's new enough,
  # otherwise add NodeSource's signed apt repo and install Node 20 LTS.
  # We configure the repo directly rather than piping NodeSource's setup
  # script through a shell, so no remote script is executed during install.
  apt-get install -y -qq nodejs 2>/dev/null || true
  if ! node --version 2>/dev/null | grep -qE '^v(1[89]|[2-9][0-9])\.'; then
    echo "==> Distro Node.js too old; installing Node 20 LTS via NodeSource"
    NODESOURCE_KEY=/usr/share/keyrings/nodesource.gpg
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
      | gpg --dearmor -o "$NODESOURCE_KEY"
    echo "deb [signed-by=$NODESOURCE_KEY] https://deb.nodesource.com/node_20.x nodistro main" \
      > /etc/apt/sources.list.d/nodesource.list
    apt-get update -qq
    apt-get install -y -qq nodejs
  fi
  NODE_BIN="$(command -v node || true)"

  # Debian-family distributions may package npm separately; NodeSource's
  # nodejs package normally includes it, so only install it when absent.
  if ! command -v npm >/dev/null 2>&1; then
    echo "==> npm not found; installing the distro npm package"
    apt-get install -y -qq npm
  fi

  # Chromium. On Ubuntu the apt 'chromium' is a snap wrapper (poor fit for a
  # kiosk), so use Google Chrome there; Debian/Raspberry Pi OS ship real
  # chromium.
  if [[ "$ID" == "ubuntu" ]]; then
    if ! command -v google-chrome-stable >/dev/null 2>&1; then
      echo "==> Installing Google Chrome ($ARCH)"
      curl -fsSL -o /tmp/google-chrome.deb \
        "https://dl.google.com/linux/direct/google-chrome-stable_current_${ARCH}.deb"
      apt-get install -y -qq /tmp/google-chrome.deb
    fi
  else
    apt-get install -y -qq chromium
  fi

  # HDMI-CEC for TV power control.
  apt-get install -y -qq cec-utils || true
fi

[[ -n "$NODE_BIN" ]] || NODE_BIN="$(command -v node || echo /usr/bin/node)"
if [[ ! -x "$NODE_BIN" ]]; then
  echo "error: Node.js not found after install. Install Node.js >= 18 first." >&2
  exit 1
fi
if ! command -v npm >/dev/null 2>&1; then
  echo "error: npm not found after install. Install the npm package and retry." >&2
  exit 1
fi
if ! command -v chromium chromium-browser google-chrome google-chrome-stable >/dev/null 2>&1; then
  echo "error: no Chromium/Chrome browser found after install." >&2
  exit 1
fi

# --- App files -----------------------------------------------------------------
echo "==> Installing app files to $DEST_DIR"
mkdir -p "$DEST_DIR" "$CONFIG_DIR"
cp -r "$SRC_DIR/server" "$SRC_DIR/public" "$SRC_DIR/kiosk" "$SRC_DIR/docs" \
      "$SRC_DIR/package.json" "$SRC_DIR/package-lock.json" "$DEST_DIR"
chmod +x "$DEST_DIR/kiosk/"*.sh 2>/dev/null || true

echo "==> Installing npm dependencies"
( cd "$DEST_DIR" && npm install --omit=dev --no-audit --no-fund )

# --- Users ---------------------------------------------------------------------
# Browser / X session user: needs a home (for XAUTHORITY) and a real shell,
# since lightdm autologin refuses accounts with a nologin shell.
if ! id -u "$BROWSER_USER" >/dev/null 2>&1; then
  echo "==> Creating browser user '$BROWSER_USER'"
  useradd -m -s /bin/bash "$BROWSER_USER"
else
  # The account may already exist as the control user (when BROWSER_USER and
  # CONTROL_USER are the same name), which was created with a nologin shell.
  # Repair it so the kiosk X session can run.
  BROWSER_SHELL="$(getent passwd "$BROWSER_USER" | cut -d: -f7)"
  BROWSER_HOME="$(getent passwd "$BROWSER_USER" | cut -d: -f6)"
  if [[ "$BROWSER_SHELL" == "/usr/sbin/nologin" || "$BROWSER_SHELL" == "/usr/bin/nologin" || "$BROWSER_SHELL" == "/bin/false" ]]; then
    echo "==> Giving '$BROWSER_USER' a login shell (needed for the kiosk session)"
    usermod -s /bin/bash "$BROWSER_USER"
  fi
  if [[ -n "$BROWSER_HOME" && ! -d "$BROWSER_HOME" ]]; then
    echo "==> Creating home for '$BROWSER_USER'"
    mkdir -p "$BROWSER_HOME"
    chown "$BROWSER_USER":"$BROWSER_USER" "$BROWSER_HOME"
  fi
fi
# Control server: unprivileged user (never root); reboot is delegated via a
# narrow sudoers entry below. When it is the same account as the browser user,
# it already exists with a shell/home and is simply reused.
if ! id -u "$CONTROL_USER" >/dev/null 2>&1; then
  echo "==> Creating control user '$CONTROL_USER'"
  useradd --system --shell /usr/sbin/nologin "$CONTROL_USER"
fi

# CEC (cec-utils) reads /dev/cec0, usually 660 root:video.
usermod -aG video "$CONTROL_USER" 2>/dev/null || true

# Persist the install choices so update.sh can reinstall faithfully.
printf 'KIOSK_BROWSER_USER=%s\nKIOSK_CONTROL_USER=%s\nKIOSK_PANEL_PORT=%s\nKIOSK_PI_SETUP=%s\n' "$BROWSER_USER" "$CONTROL_USER" "$PANEL_PORT" "$PI_SETUP" \
  > "$CONFIG_DIR/.install-env"
chown "$CONTROL_USER":"$CONTROL_USER" "$CONFIG_DIR/.install-env" 2>/dev/null || true

# Narrow sudo grants: reboot for the scheduler, and the update script so the
# panel can apply software updates. Nothing else.
cat > /etc/sudoers.d/kiosk-reboot <<EOF
$CONTROL_USER ALL=(root) NOPASSWD: /usr/bin/systemctl reboot
$CONTROL_USER ALL=(root) NOPASSWD: $DEST_DIR/kiosk/update.sh
EOF
chmod 440 /etc/sudoers.d/kiosk-reboot
visudo -c >/dev/null 2>&1 && echo "==> sudoers entries for '$CONTROL_USER' validated"

# --- systemd units -------------------------------------------------------------
echo "==> Writing systemd units"
sed -e "s|@DEST@|$DEST_DIR|g" -e "s|@NODE_BIN@|$NODE_BIN|g" \
    -e "s|@CONFIG_DIR@|$CONFIG_DIR|g" -e "s|@CONTROL_USER@|$CONTROL_USER|g" \
    -e "s|@PI_SETUP@|$PI_SETUP|g" -e "s|@PANEL_PORT@|$PANEL_PORT|g" "$SRC_DIR/kiosk/kiosk-control.service" > /etc/systemd/system/kiosk-control.service

sed -e "s|@DEST@|$DEST_DIR|g" -e "s|@CONFIG_DIR@|$CONFIG_DIR|g" \
    -e "s|@BROWSER_USER@|$BROWSER_USER|g" \
    "$SRC_DIR/kiosk/kiosk-browser.service" > /etc/systemd/system/kiosk-browser.service

# Config file belongs to the control user; the browser profile to the browser
# (X session) user.
chown -R "$CONTROL_USER":"$CONTROL_USER" "$CONFIG_DIR" 2>/dev/null || true
if [[ "$BROWSER_USER" != "$CONTROL_USER" ]]; then
  chown -R "$BROWSER_USER":"$BROWSER_USER" "$CONFIG_DIR/chromium-profile" 2>/dev/null || true
fi

# --- X / lightdm autologin kiosk session ---------------------------------------
echo "==> Setting up the lightdm kiosk session"
mkdir -p /usr/local/bin /usr/share/xsessions /etc/lightdm/lightdm.conf.d
cp "$SRC_DIR/kiosk/lightdm/kiosk-session.sh" /usr/local/bin/kiosk-session.sh
chmod +x /usr/local/bin/kiosk-session.sh
cp "$SRC_DIR/kiosk/lightdm/kiosk.desktop" /usr/share/xsessions/kiosk.desktop
sed "s/autologin-user=kiosk/autologin-user=$BROWSER_USER/" \
  "$SRC_DIR/kiosk/lightdm/50-kiosk-autologin.conf" \
  > /etc/lightdm/lightdm.conf.d/50-kiosk-autologin.conf
systemctl set-default graphical.target

systemctl daemon-reload
systemctl enable kiosk-control.service
# Always (re)start so a fresh unit (e.g. a new User=) takes effect even when
# the service was already running.
if [[ "$STAGE_IMAGE" == 0 ]]; then systemctl restart kiosk-control.service; fi
systemctl enable kiosk-browser.service

# Bring the graphical session up RIGHT NOW so the kiosk is fully running when
# the installer exits -- no reboot needed. lightdm autologins the browser user
# into the kiosk X session, and kiosk-browser.service (WantedBy=graphical.target)
# is pulled in by the target. Best-effort: on a machine with no working display
# (headless test VMs) lightdm may not start, and the next boot still lands on
# the kiosk session.
systemctl enable lightdm
# (Re)start lightdm so it picks up the autologin config NOW. On a reinstall
# lightdm is usually already running at the greeter, where `start
# graphical.target` is a no-op -- restarting it applies the new autologin user
# immediately. Best-effort so headless machines without a working display
# still install cleanly and land on the kiosk on next boot.
if [[ "$STAGE_IMAGE" == 0 ]]; then
  systemctl restart lightdm || true
  systemctl start graphical.target || true
  systemctl restart kiosk-browser.service
fi

# --- Panel access: Caddy reverse proxy with HTTPS ------------------------------
# The control server binds to 127.0.0.1 only, so the panel is NOT exposed in
# the clear. Caddy serves it on the LAN over HTTPS. Authentication is handled
# by the app itself (a login page with a first-run admin setup), so Caddy is
# only a TLS proxy. The kiosk browser keeps using http://127.0.0.1:3001
# directly (localhost, no proxy, no auth).

if ! command -v caddy >/dev/null 2>&1; then
  echo "==> Installing Caddy"
  # Prefer the distribution's signed package. Older releases may need
  # upstream Caddy. APT requires a binary keyring for the .gpg suffix.
  if ! apt-cache show caddy >/dev/null 2>&1; then
    keyring=/usr/share/keyrings/caddy-stable-archive-keyring.gpg
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/gpg.key \
      | gpg --batch --yes --dearmor -o "$keyring"
    chmod 0644 "$keyring"
    curl -fsSL https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt \
      > /etc/apt/sources.list.d/caddy-stable.list
    apt-get update -qq
  fi
  apt-get install -y -qq caddy
fi

# Self-signed certificate (valid 10 years) covering the mDNS name, localhost,
# and the current LAN IP. Generated cross-platform via Node (selfsigned); a
# bare ":443" site with `tls internal` does not get automatic HTTPS, so we
# provide explicit cert files.
if [[ "$STAGE_IMAGE" == 1 ]]; then
  sed -e "s|@DEST@|$DEST_DIR|g" -e "s|@NODE_BIN@|$NODE_BIN|g" \
      "$SRC_DIR/kiosk/kiosk-first-boot.service" > /etc/systemd/system/kiosk-first-boot.service
  systemctl daemon-reload
  systemctl enable kiosk-first-boot.service
else
  PANEL_HOST="$(hostname).local"
  "$NODE_BIN" "$DEST_DIR/kiosk/gen-cert.js" /etc/caddy "$PANEL_HOST" \
    || { echo "error: failed to generate the panel certificate" >&2; exit 1; }
  # Caddy runs as its own unprivileged user — make the certs readable by it.
  chown caddy:caddy /etc/caddy/kiosk-cert.pem /etc/caddy/kiosk-key.pem
  chmod 644 /etc/caddy/kiosk-cert.pem
  chmod 600 /etc/caddy/kiosk-key.pem
fi

cat > /etc/caddy/Caddyfile <<EOF
:$PANEL_PORT {
    tls /etc/caddy/kiosk-cert.pem /etc/caddy/kiosk-key.pem
    reverse_proxy 127.0.0.1:3001 {
        flush_interval -1
    }
}
EOF
systemctl enable caddy
if [[ "$STAGE_IMAGE" == 0 ]]; then systemctl restart caddy; fi

# DNS-SD announcement for local controllers. No credentials in the record.
install -d /etc/avahi/services
sed "s|<port>443</port>|<port>$PANEL_PORT</port>|" "$DEST_DIR/kiosk/service-timer.service" > /etc/avahi/services/service-timer.service
if [[ "$STAGE_IMAGE" == 1 ]]; then
  systemctl enable avahi-daemon
  echo "Kiosk template staged. Shut down before first boot and seal the base OS separately."
  exit 0
fi
systemctl enable --now avahi-daemon

# --- Tailscale (optional, for remote access) -----------------------------------
# The panel stays available on the local wifi/ethernet network; Tailscale is
# just for reaching the Pi remotely. Prompt unless KIOSK_TAILSCALE is set.
if [[ -z "${KIOSK_TAILSCALE:-}" && -t 0 ]]; then
  read -r -p "Install and set up Tailscale for remote access? [y/N] " KIOSK_TAILSCALE
fi
case "${KIOSK_TAILSCALE:-no}" in
  y|Y|yes|YES|1)
    if ! command -v tailscale >/dev/null 2>&1; then
      echo "==> Installing Tailscale"
      curl -fsSL https://tailscale.com/install.sh | sh
    fi
    systemctl enable --now tailscaled
    if [[ -n "${KIOSK_TAILSCALE_AUTHKEY:-}" ]]; then
      echo "==> Connecting to the tailnet"
      tailscale up --authkey "$KIOSK_TAILSCALE_AUTHKEY"
    else
      echo "==> Tailscale installed. Connect it to your tailnet with:"
      echo "    sudo tailscale up"
      echo "    (open the printed link to authenticate; add --ssh for Tailscale's"
      echo "     managed SSH). The panel stays on this network at"
      echo "     https://$(hostname).local AND becomes reachable from your tailnet."
    fi
    ;;
esac

echo
echo "==> Done. Kiosk is installed and the services are running."
echo "    Control panel:   https://$(hostname).local:$PANEL_PORT"
echo "    (standard HTTPS port $PANEL_PORT; self-signed certificate - accept the"
echo "     browser warning once per device)"
echo
echo "==> Open Service Timer on a phone on the same network."
echo "    Scan the kiosk QR in the app, create the administrator, sign in"
echo "    to Planning Center and choose a service."

#!/usr/bin/env bash
# Turns a computer into a Service Timer kiosk: installs the app, starts it at
# boot on its own screen and removes what older releases left behind. Settings,
# accounts and paired phones stay. Running it again is safe, and the app runs it
# to install an update.
#
#   curl -fsSLO https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk/releases/latest/download/install.sh
#   sudo bash install.sh
#
# Needs Ubuntu 24.04, Debian 13 or Raspberry Pi OS based on Debian 13, or newer,
# on amd64 or arm64. To run the kiosk in a window on a normal desktop instead,
# install only the .deb package.
#
# Environment:
#   KIOSK_VERSION       release to install       (this copy's own, else the newest)
#   KIOSK_DEB           a package file to install instead of a download
#   KIOSK_PANEL_PORT    another port to answer on besides 8443
#   KIOSK_SETUP         how a phone gives the kiosk its network: auto (the default),
#                       bluetooth, hotspot or off
#   KIOSK_STAGE_IMAGE   1: prepare a new disk image, and start at its first boot
set -euo pipefail

DATA=/var/lib/kiosk
SETTINGS=/etc/default/service-timer
STATE="${KIOSK_STATE:-}"
SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"

report() { # state, progress, message
  echo "==> $3"
  if [[ -n "$STATE" ]]; then
    printf '{"state":"%s","progress":%s,"message":"%s","version":"%s"}\n' "$1" "$2" "$3" "${VERSION:-}" > "$STATE.new"
    chmod 0644 "$STATE.new"
    mv "$STATE.new" "$STATE"
  fi
}
fail() { trap - ERR; report error 0 "$1" >&2; exit 1; }
trap 'fail "The installation stopped. See: journalctl -u service-timer-update@*"' ERR

[[ $EUID == 0 ]] || fail "Run this with sudo."
[[ "${KIOSK_SETUP:-auto}" =~ ^(auto|bluetooth|hotspot|off)$ ]] || fail "KIOSK_SETUP must be auto, bluetooth, hotspot or off."

# --- What this computer is -----------------------------------------------------
# shellcheck disable=SC1091
. /etc/os-release
case "${ID:-}" in
  ubuntu) minimum=24.04 ;;
  debian | raspbian) minimum=13 ;;
  *) fail "Only Ubuntu, Debian and Raspberry Pi OS are supported." ;;
esac
dpkg --compare-versions "${VERSION_ID:-0}" ge "$minimum" ||
  fail "This release needs ${ID} $minimum or newer. The installed kiosk was not changed."
ARCH="$(dpkg --print-architecture)"
[[ "$ARCH" == amd64 || "$ARCH" == arm64 ]] || fail "Only 64-bit PCs and 64-bit ARM boards are supported."

# --- Which release -------------------------------------------------------------
REPO="${SERVICE_TIMER_UPDATE_REPO:-${KIOSK_UPDATE_REPO:-Paperboypaddy/Planning-Center-Timer-Kiosk}}"
VERSION="${KIOSK_VERSION:-}"
if [[ -z "$VERSION" && -f "$SOURCE/../package.json" ]]; then
  VERSION="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' "$SOURCE/../package.json")"
fi
if [[ -z "$VERSION" && -z "${KIOSK_DEB:-}" ]]; then
  VERSION="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | sed -n 's/^  "tag_name": "v\{0,1\}\(.*\)",$/\1/p')"
fi
[[ -n "${KIOSK_DEB:-}" || "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.]*)?$ ]] || fail "No release found."

# The updater of an older kiosk starts this from inside the service that is
# about to stop, and its files go away with it. Carry on somewhere else.
if grep -qs 'kiosk-control\.service' /proc/self/cgroup && [[ -z "${KIOSK_MOVED:-}" ]]; then
  copy="$(mktemp /run/service-timer-install.XXXXXX)"
  cp "${BASH_SOURCE[0]}" "$copy"
  exec systemd-run --quiet --collect --wait --unit=service-timer-install --setenv=KIOSK_MOVED="$copy" \
    --setenv=KIOSK_VERSION="$VERSION" --setenv=KIOSK_UPDATE_REPO="$REPO" bash "$copy"
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK" "${KIOSK_MOVED:-}"' EXIT

# --- The package ---------------------------------------------------------------
if [[ -n "${KIOSK_DEB:-}" ]]; then
  cp "$KIOSK_DEB" "$WORK/service-timer.deb"
else
  package="service-timer_${VERSION}_$ARCH.deb"
  report downloading 15 "Downloading version $VERSION"
  for tag in "$VERSION" "v$VERSION"; do
    base="https://github.com/$REPO/releases/download/$tag"
    curl -fsSL -o "$WORK/checksums" "$base/checksums-linux.txt" && break
  done
  [[ -s "$WORK/checksums" ]] || fail "This release has no Linux package."
  curl -fsSL -o "$WORK/$package" "$base/$package" || fail "Could not download the package."
  report verifying 45 "Checking the download"
  # Both files come from the same release over HTTPS. This catches a damaged or
  # swapped file, not a repository that someone else controls.
  line="$(grep -E "^[0-9a-f]{64}  $package\$" "$WORK/checksums")" || fail "The release does not list this package."
  (cd "$WORK" && sha256sum --status -c <<< "$line") || fail "The download is damaged. Nothing was installed."
  mv "$WORK/$package" "$WORK/service-timer.deb"
fi
# apt reads the package as its own user.
chmod 0755 "$WORK"
chmod 0644 "$WORK/service-timer.deb"

# Read the old choice first; an update keeps its own.
old_port=""
if [[ -f "$DATA/.install-env" ]]; then
  old_port="$(sed -n 's/^KIOSK_PANEL_PORT=\([0-9]\{1,5\}\)$/\1/p' "$DATA/.install-env")"
fi
# Most kiosks used the default, 443, which only the web server's file has.
if [[ -z "$old_port" ]] && grep -qs 'reverse_proxy 127.0.0.1:3001' /etc/caddy/Caddyfile; then
  old_port="$(sed -n 's/^:\([0-9]\{1,5\}\) {$/\1/p' /etc/caddy/Caddyfile | head -n 1)"
fi
staged="${KIOSK_STAGE_IMAGE:-0}"
if [[ "$staged" == 1 && (-e "$DATA" || -e /etc/caddy/kiosk-key.pem) ]]; then
  fail "An image needs a computer that was never a kiosk, so that every copy makes its own certificate."
fi

report installing 60 "Installing. This can take a few minutes"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq "$WORK/service-timer.deb" cage cec-utils polkitd kbd curl ca-certificates bluez
# Only "Sign In on This Computer" opens a browser. Everything else, a phone can
# do. Ubuntu's own Chromium is a snap, which cannot run in the kiosk session.
if ! command -v chromium google-chrome-stable firefox-esr > /dev/null; then
  if [[ "$ID" == ubuntu ]]; then
    curl -fsSL -o "$WORK/browser.deb" "https://dl.google.com/linux/direct/google-chrome-stable_current_$ARCH.deb" &&
      apt-get install -y -qq "$WORK/browser.deb" || echo "No browser installed. Sign in with a phone instead."
  else
    apt-get install -y -qq chromium || echo "No browser installed. Sign in with a phone instead."
  fi
fi

# --- The kiosk's account and files ---------------------------------------------
report installing 85 "Setting up the kiosk"
id -u kiosk > /dev/null 2>&1 || useradd --create-home --shell /usr/sbin/nologin kiosk
[[ -d ~kiosk ]] || install -d -o kiosk -g kiosk -m 0750 ~kiosk
for group in video render input tty dialout; do
  if getent group "$group" > /dev/null; then usermod -aG "$group" kiosk; fi
done
install -d -m 0755 /etc/polkit-1/rules.d
install -m 0644 /usr/share/service-timer/kiosk.rules /etc/polkit-1/rules.d/49-service-timer.rules

if [[ ! -f "$SETTINGS" ]]; then
  ports=8443
  extra="${KIOSK_PANEL_PORT:-$old_port}"
  # Phones and TVs that paired with an older kiosk remember its port.
  if [[ "$extra" =~ ^[1-9][0-9]{0,4}$ && "$extra" != 8443 ]] && ((extra <= 65535)); then ports="8443,$extra"; fi
  {
    echo "# Service Timer kiosk. Restart it to use a change: sudo systemctl restart service-timer-kiosk"
    echo "SERVICE_TIMER_PORTS=$ports"
    echo "SERVICE_TIMER_SETUP=${KIOSK_SETUP:-auto}"
    [[ "$REPO" == Paperboypaddy/Planning-Center-Timer-Kiosk ]] || echo "SERVICE_TIMER_UPDATE_REPO=$REPO"
  } > "$SETTINGS"
fi
# A phone can choose the network of a kiosk whose Wi-Fi NetworkManager runs.
# Whatever else runs the network of this computer stays in charge.
if command -v nmcli > /dev/null; then
  # The hotspot gives out addresses with one and sees phones with the other.
  apt-get install -y -qq dnsmasq-base iw
  # Four failures would otherwise be the end, even when the router is only slow.
  install -d /etc/NetworkManager/conf.d
  printf '[main]\nautoconnect-retries-default=0\n' > /etc/NetworkManager/conf.d/50-service-timer.conf
  systemctl reload NetworkManager 2> /dev/null || true
fi
if [[ "$staged" != 1 ]] && compgen -G "/sys/class/net/*/wireless" > /dev/null &&
  ! nmcli -t -f TYPE,STATE device 2> /dev/null | grep '^wifi:' | grep -qv ':unmanaged$'; then
  echo "NetworkManager does not run the Wi-Fi of this computer, so a phone cannot choose its network."
  echo "The kiosk uses the network that is set up now, or an Ethernet cable."
fi
# Low ports need one privilege, and only then.
drop=/etc/systemd/system/service-timer-kiosk.service.d
if grep -Eq '^SERVICE_TIMER_PORTS=(.*,)?[0-9]{1,3}(,|$)' "$SETTINGS"; then
  install -d "$drop"
  printf '[Service]\nAmbientCapabilities=CAP_NET_BIND_SERVICE\n' > "$drop/ports.conf"
else
  rm -f "$drop/ports.conf"
fi

# --- What older releases left ---------------------------------------------------
for unit in kiosk-browser kiosk-first-boot kiosk-control; do
  if [[ -f "/etc/systemd/system/$unit.service" ]]; then
    systemctl disable --now "$unit.service" 2> /dev/null || true
    rm -f "/etc/systemd/system/$unit.service"
  fi
done
# The kiosk's account owns this folder. Root must not follow a link out of it.
[[ ! -L "$DATA" && ! -L "$DATA/tls" ]] || fail "$DATA and $DATA/tls must be folders, not links."
install -d -o kiosk -g kiosk -m 0700 "$DATA"
if [[ -f /etc/caddy/kiosk-cert.pem && -f /etc/caddy/kiosk-key.pem && ! -e "$DATA/tls/kiosk-key.pem" ]]; then
  # Phones trust this certificate, so it moves along.
  install -d -m 0700 "$DATA/tls"
  install -m 0600 /etc/caddy/kiosk-cert.pem /etc/caddy/kiosk-key.pem "$DATA/tls/"
fi
if grep -qs 'reverse_proxy 127.0.0.1:3001' /etc/caddy/Caddyfile; then
  systemctl disable --now caddy 2> /dev/null || true
  mv /etc/caddy/Caddyfile /etc/caddy/Caddyfile.old-kiosk
fi
rm -f /etc/sudoers.d/kiosk-reboot /etc/avahi/services/service-timer.service /usr/local/bin/kiosk-session.sh \
  /usr/share/xsessions/kiosk.desktop /etc/lightdm/lightdm.conf.d/50-kiosk-autologin.conf
if [[ -f /opt/kiosk/server/index.js ]]; then rm -rf /opt/kiosk; fi
rm -rf "$DATA/chromium-profile"
rm -f "$DATA/.install-env" "$DATA/update-state.json" "$DATA/config.json.wifi-pending"
chown -hR kiosk:kiosk "$DATA"
chmod -R go= "$DATA"

# --- Start ---------------------------------------------------------------------
for manager in gdm gdm3 lightdm sddm; do
  if systemctl is-enabled --quiet "$manager" 2> /dev/null; then
    echo "The kiosk replaces the login screen ($manager). To bring it back:"
    echo "  sudo systemctl disable --now service-timer-kiosk && sudo systemctl enable --now $manager"
    systemctl disable "$manager"
    [[ "$staged" == 1 ]] || systemctl stop "$manager"
  fi
done
systemctl daemon-reload
systemctl enable --quiet service-timer-kiosk
if [[ "$staged" == 1 ]]; then
  report 'done' 100 "The image is ready. Shut down before its first start"
  exit 0
fi
systemctl restart polkit || true
systemctl restart service-timer-kiosk
report 'done' 100 "Service Timer is running"
echo "Open Service Timer on a phone on the same network and scan the code on the kiosk screen."

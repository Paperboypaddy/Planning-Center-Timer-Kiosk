#!/usr/bin/env bash
# Builds the Debian package for this computer's architecture from a release
# build: cargo build --release, then linux/build-deb.sh <output folder>
set -euo pipefail
# Package files need consistent permissions even on a private build account.
umask 022
out="$(realpath -m "${1:?Usage: linux/build-deb.sh <output folder>}")"
cd "$(dirname "${BASH_SOURCE[0]}")"
version="$(sed -n 's/^version = "\(.*\)"$/\1/p' Cargo.toml | head -1)"
arch="$(dpkg --print-architecture)"
root="$(mktemp -d)"
trap 'rm -rf "$root"' EXIT
chmod 0755 "$root"

install -Dm 0755 target/release/service-timer "$root/usr/bin/service-timer"
if LC_ALL=C grep -aqE 'SERVICE_TIMER_QA_|fixture-code|Sam Example' "$root/usr/bin/service-timer"; then
  echo "Build Service Timer in release mode without the qa feature before packaging." >&2
  exit 1
fi
install -Dm 0755 data/session "$root/usr/lib/service-timer/session"
install -Dm 0755 ../kiosk/install.sh "$root/usr/lib/service-timer/install"
install -Dm 0755 ../kiosk/status.sh "$root/usr/bin/service-timer-status"
install -Dm 0644 data/kiosk.rules "$root/usr/share/service-timer/kiosk.rules"
install -Dm 0644 -t "$root/usr/lib/systemd/system" data/service-timer-kiosk.service "data/service-timer-update@.service"
install -Dm 0644 -t "$root/usr/share/applications" data/com.paperboypaddy.ServiceTimer.desktop
install -Dm 0644 ../LICENSE "$root/usr/share/doc/service-timer/copyright"
node ../design/icons.js "$root/usr/share/icons/hicolor" linux

# The libraries and versions that this build really needs.
mkdir -p "$root/shlibs/debian"
printf 'Source: service-timer\n' > "$root/shlibs/debian/control"
libraries="$(cd "$root/shlibs" && dpkg-shlibdeps -O -e ../usr/bin/service-timer | sed -n 's/^shlibs:Depends=//p')"
rm -r "$root/shlibs"

mkdir "$root/DEBIAN"
tilde='~' # Sorts a beta before its release.
cat > "$root/DEBIAN/control" <<CONTROL
Package: service-timer
Version: ${version/-/$tilde}
Architecture: $arch
Maintainer: Service Timer <noreply@github.com>
Installed-Size: $(du -sk "$root/usr" | cut -f1)
Depends: $libraries, ca-certificates, fonts-noto-color-emoji, fonts-inter
Recommends: dbus-user-session, cec-utils
Suggests: cage, network-manager, bluez, dnsmasq-base, iw
Section: misc
Priority: optional
Homepage: https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk
Description: Service countdown for Planning Center
 Shows the running item of a Planning Center service on a screen, and lets
 paired phones, computers and TVs on the same network control and follow it.
CONTROL
cat > "$root/DEBIAN/postinst" <<'SCRIPT'
#!/bin/sh
set -e
if [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true
  if [ -n "$2" ]; then systemctl try-restart service-timer-kiosk.service || true; fi
fi
SCRIPT
cat > "$root/DEBIAN/prerm" <<'SCRIPT'
#!/bin/sh
set -e
if [ "$1" = remove ] && [ -d /run/systemd/system ]; then systemctl disable --now service-timer-kiosk.service || true; fi
SCRIPT
chmod 0755 "$root/DEBIAN/postinst" "$root/DEBIAN/prerm"

mkdir -p "$out"
dpkg-deb --root-owner-group -Zxz --build "$root" "$out/service-timer_${version}_$arch.deb"

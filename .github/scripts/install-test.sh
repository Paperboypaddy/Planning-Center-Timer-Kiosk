#!/usr/bin/env bash
# CI smoke test for kiosk/install.sh on a fresh Ubuntu 24.04 (arm64) image.
#
# Verifies the whole chain the way it happens on a real kiosk: run the
# installer, then confirm lightdm autologin reaches an X session and the kiosk
# software (control server + kiosk screen in Chromium) comes up -- WITHOUT a reboot.
#
# A virtual Xorg (dummy driver) stands in for the TV so lightdm autologin and
# Chromium can run on a headless GitHub runner.
set -euo pipefail

export DEBIAN_FRONTEND=noninteractive

# --- Headless display so lightdm/Xorg + Chromium can run on a VM ------------
echo "==> Setting up headless X (dummy driver)"
apt-get update -qq
apt-get install -y -qq xserver-xorg-video-dummy >/dev/null
mkdir -p /etc/X11/xorg.conf.d
cat > /etc/X11/xorg.conf.d/99-kiosk-headless.conf <<'EOF'
Section "Monitor"
  Identifier "Monitor0"
  HorizSync 28.0-80.0
  VertRefresh 48.0-75.0
EndSection
Section "Device"
  Identifier "Card0"
  Driver "dummy"
  VideoRam 131072
EndSection
Section "Screen"
  Identifier "Screen0"
  Device "Card0"
  Monitor "Monitor0"
  DefaultDepth 24
  SubSection "Display"
    Depth 24
    Modes "1920x1080"
  EndSubSection
EndSection
EOF

# --- Run the real installer on the fresh image ------------------------------
echo "==> Running kiosk/install.sh"
# Hosted runners may already use 443.
panel_port=18443
KIOSK_TAILSCALE=no KIOSK_PANEL_PORT="$panel_port" bash ./kiosk/install.sh

# --- Let the graphical session come up --------------------------------------
sleep 20

# --- Assertions -------------------------------------------------------------
echo "==> Verifying services"
for svc in kiosk-control kiosk-browser lightdm caddy; do
  systemctl is-active --quiet "$svc" || { echo "FAIL: $svc not active"; exit 1; }
done

echo "==> Verifying autologin reached an X session (got past the login screen)"
if ! who | grep -qE '\(:0\)'; then
  echo "FAIL: no X session on :0 (lightdm autologin did not get through)"
  exit 1
fi

echo "==> Verifying the control server"
VERSION="$(curl -s --max-time 5 http://127.0.0.1:3001/api/state \
  | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log(JSON.parse(d).version||'')}catch{}})" || true)"
[ -n "$VERSION" ] || { echo "FAIL: control server did not respond"; exit 1; }

echo "==> Verifying the panel through Caddy"
curl -fsS --max-time 5 --cacert /etc/caddy/kiosk-cert.pem \
  "https://127.0.0.1:$panel_port/api/auth/status" | node -e '
    const status = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (!status.setupRequired) process.exit(1);
  '

echo "==> Verifying the first-run QR matches the installed TLS identity"
curl -fsS --max-time 5 http://127.0.0.1:3001/api/display | node -e '
  const fs = require("node:fs"), crypto = require("node:crypto");
  const screen = JSON.parse(fs.readFileSync(0, "utf8"));
  const cert = new crypto.X509Certificate(fs.readFileSync("/etc/caddy/kiosk-cert.pem"));
  if (screen.view.screen !== "setup" || screen.view.qr !== "large" || !screen.locator) process.exit(1);
  const params = new URL(screen.locator).searchParams;
  if (!params.has("setupToken") || !params.has("address") ||
      params.get("id") !== crypto.createHash("sha256").update(cert.raw).digest("base64")) process.exit(1);
'

echo "==> Waiting for the kiosk screen to connect"
CONNECTED=false
for _ in $(seq 1 45); do
  CONNECTED="$(curl -s --max-time 5 http://127.0.0.1:3001/api/health \
    | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log(JSON.parse(d).kiosk.connected)}catch{console.log('false')}})" || echo false)"
  [ "$CONNECTED" = "true" ] && break
  sleep 2
done
[ "$CONNECTED" = "true" ] || { echo "FAIL: Chromium did not open the kiosk screen"; exit 1; }

echo "==> PASS: install.sh got the kiosk fully running without a reboot (version=$VERSION)"

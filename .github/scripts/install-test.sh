#!/usr/bin/env bash
# CI test for kiosk/install.sh on Ubuntu 24.04. Lays out what an older release
# leaves on a kiosk, installs over it and checks that the new kiosk session
# shows the screen and still has the old account and certificate.
#
# The runner has no display, so Cage draws on a virtual one.
set -euo pipefail

fail() { echo "FAIL: $1"; exit 1; }
node="${NODE:-node}"
mkdir -p pictures

echo "==> An older kiosk"
useradd --create-home --shell /usr/sbin/nologin kiosk
install -d -o kiosk -g kiosk /var/lib/kiosk
install -d /opt/kiosk/server /etc/caddy
touch /opt/kiosk/server/index.js
openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj /CN=kiosk.local \
  -keyout /etc/caddy/kiosk-key.pem -out /etc/caddy/kiosk-cert.pem 2> /dev/null
# Some hosted runners reserve 443 on a loopback alias for their proxy.
# Keep testing migration of a privileged port, including the bind capability.
legacy_port=443
if [[ -n "$(ss -Hltn 'sport = :443')" ]]; then legacy_port=944; fi
printf ':%s {\n  reverse_proxy 127.0.0.1:3001\n}\n' "$legacy_port" > /etc/caddy/Caddyfile
# A synthetic account; the hash belongs to no real password.
cat > /var/lib/kiosk/config.json <<'JSON'
{ "admin": { "username": "owner", "passwordHash": "$2b$10$abcdefghijklmnopqrstuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu" }, "services": [] }
JSON
printf 'KIOSK_PI_SETUP=0\n' > /var/lib/kiosk/.install-env
printf '[Service]\nExecStart=/bin/sleep infinity\n[Install]\nWantedBy=multi-user.target\n' > /etc/systemd/system/kiosk-control.service
systemctl daemon-reload
systemctl enable --now kiosk-control
old_print="$(openssl x509 -in /etc/caddy/kiosk-cert.pem -noout -fingerprint -sha256)"

echo "==> A virtual display"
install -d /etc/systemd/system/service-timer-kiosk.service.d
cat > /etc/systemd/system/service-timer-kiosk.service.d/test.conf <<'UNIT'
[Service]
Environment=WLR_BACKENDS=headless WLR_RENDERER=pixman GSK_RENDERER=cairo
ExecStart=
ExecStart=/usr/bin/cage -s -- service-timer
UNIT

echo "==> Running kiosk/install.sh"
bash kiosk/install.sh

echo "==> The service runs and the old one is gone"
for _ in $(seq 1 40); do
  curl -ks --max-time 3 https://127.0.0.1:8443/api/auth/status > /tmp/status.json && break
  sleep 1
done
systemctl is-active --quiet service-timer-kiosk || fail "the kiosk is not running"
[[ ! -e /etc/systemd/system/kiosk-control.service && ! -e /opt/kiosk ]] || fail "the old release is still there"
grep -qx 'SERVICE_TIMER_SETUP=auto' /etc/default/service-timer || fail "an old choice about the hotspot was not understood"
grep -q '"setupRequired":false' /tmp/status.json || fail "the old account was lost: $(cat /tmp/status.json)"

echo "==> Both ports use the old certificate"
# Many times, because a kiosk must not drop a connection now and then either.
for round in {1..20}; do
  for port in 8443 "$legacy_port"; do
    openssl s_client -connect "127.0.0.1:$port" < /dev/null > /tmp/connection.txt 2>&1 || true
    new_print="$(openssl x509 -noout -fingerprint -sha256 < /tmp/connection.txt 2> /dev/null || true)"
    [[ "$new_print" == "$old_print" ]] || fail "port $port shows '$new_print' in round $round: $(cat /tmp/connection.txt; ss -Hltnp)"
  done
done
"$node" linux/qa/listener.js 8443

echo "==> Only the kiosk can read its files"
[[ -z "$(find /var/lib/kiosk \( -perm /077 -o ! -user kiosk \) -print)" ]] || fail "files are open to others: $(find /var/lib/kiosk -perm /077)"

echo "==> The kiosk may start the updater for a version, and nothing else"
as_kiosk() { runuser -u kiosk -- "$@"; }
if as_kiosk systemctl start --no-ask-password ssh.service 2> /dev/null; then fail "the kiosk could start another service"; fi
# Exercise update failure offline, without contacting a release repository.
install -d /etc/systemd/system/service-timer-update@0.0.1.service.d
printf '[Service]\nPrivateNetwork=yes\n' > /etc/systemd/system/service-timer-update@0.0.1.service.d/test.conf
systemctl daemon-reload
if as_kiosk systemctl start --no-ask-password 'service-timer-update@0.0.1.service' 2> /dev/null; then fail "a missing release installed"; fi
grep -q '"state":"error"' /run/service-timer-update/state.json || fail "the updater did not run"
systemctl is-active --quiet service-timer-kiosk || fail "a failed update stopped the kiosk"

echo "==> A picture of the session"
sleep 3
runtime="/run/user/$(id -u kiosk)"
display="$(basename "$(find "$runtime" -maxdepth 1 -name 'wayland-*' ! -name '*.lock' | head -1)")"
runuser -u kiosk -- env XDG_RUNTIME_DIR="$runtime" WAYLAND_DISPLAY="$display" grim - > pictures/kiosk-session.png ||
  fail "the session shows nothing"

echo "==> Running it again changes nothing"
before="$(sha256sum /etc/default/service-timer /var/lib/kiosk/tls/*)"
bash kiosk/install.sh > /dev/null
[[ "$(sha256sum /etc/default/service-timer /var/lib/kiosk/tls/*)" == "$before" ]] || fail "a second run changed the settings"

echo "==> PASS"

#!/usr/bin/env bash
# Local, read-only support check for a dedicated Linux kiosk. Never print
# settings, log lines, response bodies or anything supplied by the listener.
set -euo pipefail

unit=service-timer-kiosk.service
port=${1-8443}
usage() { echo 'Usage: service-timer-status [HTTPS-port]'; }
if (( $# == 1 )) && [[ "$port" == --help || "$port" == -h ]]; then
  usage
  echo "Check the dedicated kiosk service and local HTTPS port (default 8443)."
  exit 0
fi
if (( $# > 1 )) || [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || (( port > 65535 )); then
  usage >&2
  exit 2
fi

if ! command -v systemctl >/dev/null || ! command -v curl >/dev/null; then
  echo "This check needs systemctl and curl on the dedicated kiosk." >&2
  exit 1
fi
if ! systemctl is-active --quiet "$unit" 2>/dev/null; then
  echo "The dedicated kiosk is not active. Run systemctl status $unit" >&2
  exit 1
fi
echo "The dedicated kiosk service is active."
if ! systemctl is-enabled --quiet "$unit" 2>/dev/null; then
  echo "Check whether $unit is enabled to start at boot." >&2
fi

port_error() {
  echo "$1 on port $port. Look for 'is ready on port' in journalctl -b -u $unit" >&2
  # PAM can put the app's output in the kiosk user's login session.
  echo "If missing, check the login session with sudo journalctl -b \"_UID=\$(id -u kiosk)\" --grep='is ready on port'" >&2
  exit 1
}

# A reachability check only. The kiosk has a self-signed certificate.
# Ignore curl configuration, bypass proxies and never follow a redirect.
if ! reply=$(curl -q --noproxy '*' --silent --insecure --http1.1 --max-time 5 \
    --max-filesize 8192 --write-out '%{http_code}' "https://127.0.0.1:$port/api/auth/status"); then
  port_error "No local HTTPS reply"
fi
if [[ "$reply" != *'}200' || "$reply" != *'"authenticated":false'* ]]; then
  port_error "Unexpected response"
fi
case "$reply" in
  *'"setupRequired":true'*) echo "Port $port answers locally. Create the first administrator." ;;
  *'"setupRequired":false'*) echo "Port $port answers locally. The administrator is set up." ;;
  *) port_error "No setup status" ;;
esac

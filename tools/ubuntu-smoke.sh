#!/usr/bin/env bash
# Local disposable ARM64 smoke test for Apple Silicon, with a dummy X display.
# Run under agent-broker with memory-heavy and simulator reservations.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="${1:?Supply a scratch directory containing checksums and noble-server-cloudimg-arm64.img}"
firmware="${QEMU_FIRMWARE:-/opt/homebrew/share/qemu}"
mode="${2:-install}"
case "$mode" in
  install|nix) ;;
  *) echo 'Expected install or nix' >&2; exit 2 ;;
esac
cd "$work"
image=noble-server-cloudimg-arm64.img
grep -E '^[0-9a-f]{64} [ *]noble-server-cloudimg-arm64\.img$' checksums | shasum -a 256 -c -
run="$(mktemp -d "$PWD/smoke.XXXXXXXX")"
echo "Guest log directory: $run"
qemu-img create -q -f qcow2 -F qcow2 -b "$PWD/$image" "$run/disk.qcow2" 14G
cd "$run"
git -C "$root" rev-parse HEAD > revision
git -C "$root" archive --format=tar.gz -o "$PWD/source.tgz" HEAD \
  .github/scripts/install-test.sh kiosk docs public server package-lock.json package.json flake.nix flake.lock nix tools/nix-guest.sh
mkdir seed
printf 'instance-id: kiosk-smoke\nlocal-hostname: kiosk-smoke\n' >seed/meta-data
cat >seed/user-data <<'CLOUD'
#cloud-config
ssh_pwauth: false
users: []
write_files:
  - path: /var/tmp/source.tgz
    encoding: b64
CLOUD
printf '    content: %s\n' "$(base64 <source.tgz | tr -d '\n')" >>seed/user-data
cat >>seed/user-data <<'CLOUD'
runcmd:
  - |
    systemctl stop serial-getty@ttyAMA0.service
    if bash -e >/dev/ttyAMA0 2>&1 <<'SMOKE'
      exec > >(tee /var/tmp/smoke.log) 2>&1
      mkdir /var/tmp/kiosk-smoke
      cd /var/tmp/kiosk-smoke
      tar xzf /var/tmp/source.tgz
      echo "KIOSK_SMOKE_START $(uname -m)"
      export DEBIAN_FRONTEND=noninteractive
      echo 'Acquire::Retries "3";' >/etc/apt/apt.conf.d/80kiosksmoke
      echo 'Acquire::Languages "none";' >>/etc/apt/apt.conf.d/80kiosksmoke
      trap 'echo "Failed with status $? at line $LINENO while running $BASH_COMMAND"' ERR
      if [[ __MODE__ == nix ]]; then
        source tools/nix-guest.sh
      else
        source .github/scripts/install-test.sh
      fi
    SMOKE
    then
      echo KIOSK_SMOKE_PASS >/dev/ttyAMA0
    else
      tail -20 /var/tmp/smoke.log >/dev/ttyAMA0
      echo KIOSK_SMOKE_FAIL >/dev/ttyAMA0
      journalctl --no-pager -n 40 -u kiosk-control -u kiosk-browser -u caddy -u lightdm >/dev/ttyAMA0
    fi
power_state:
  delay: now
  mode: poweroff
  timeout: 30
CLOUD
sed -i '' "s/__MODE__/$mode/g" seed/user-data
hdiutil makehybrid -quiet -iso -joliet -default-volume-name cidata -o "$PWD/seed.iso" seed
cp "$firmware/edk2-arm-vars.fd" vars.fd
timeout 2400 qemu-system-aarch64 -machine virt,accel=hvf -cpu host -smp 2 -m 3072 \
  -display none -monitor none -serial file:console.log -no-reboot \
  -drive "file=$firmware/edk2-aarch64-code.fd,format=raw,if=pflash,readonly=on" \
  -drive file=vars.fd,format=raw,if=pflash \
  -drive file=disk.qcow2,format=qcow2,if=virtio \
  -drive file=seed.iso,format=raw,if=virtio,readonly=on \
  -device virtio-rng-pci -nic user,model=virtio-net-pci
grep -aE 'KIOSK_SMOKE_|==> (Verifying|PASS)|FAIL:' console.log | tail -12
grep -aq '^KIOSK_SMOKE_PASS' console.log

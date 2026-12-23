# Sourced by the disposable Ubuntu smoke guest only. Never install on the host.
[[ "$(hostname)" == kiosk-smoke && "$PWD" == /var/tmp/kiosk-smoke && "$(uname -m)" == aarch64 ]] || exit 2
set -eo pipefail
apt-get update -qq
apt-get install -y -qq --no-install-recommends xz-utils ca-certificates curl
release=nix-2.30.2-aarch64-linux
curl -fsS --retry 3 -o /var/tmp/nix.tar.xz "https://releases.nixos.org/nix/nix-2.30.2/$release.tar.xz"
echo 'b9c5d93dfce77ac2c9727bcdd8791fc8f2529f56b22f71f0644671929ac03fe2  /var/tmp/nix.tar.xz' | sha256sum -c -
mkdir -p /nix/store
tar -xJf /var/tmp/nix.tar.xz -C /var/tmp
cp -a "/var/tmp/$release/store/." /nix/store/
export PATH="$(echo /nix/store/*-nix-2.30.2)/bin:$PATH"
export NIX_CONFIG='experimental-features = nix-command flakes
build-users-group =
max-jobs = 1
cores = 2
accept-flake-config = false'
nix-store --load-db <"/var/tmp/$release/.reginfo"
nix --version
for arch in aarch64-linux x86_64-linux; do
  for check in package nixos; do
    echo "==> Verifying $arch $check evaluation"
    nix eval --raw --no-write-lock-file ".#checks.$arch.$check.drvPath"
    echo
  done
done
echo "==> Verifying native ARM64 build"
nix flake check --no-write-lock-file -L
echo '==> PASS: Nix module and package evaluated on both systems, ARM64 checks built'

# Execute the x86_64 package builders under user-mode emulation inside the
# disposable guest. Nix itself stays native, including dependency downloads.
echo '==> Verifying x86_64 build under emulation'
apt-get install -y -qq --no-install-recommends qemu-user-static
# Noble's 8.2 emulator crashed while starting the locked x86_64 Node.
# Extract just the standalone emulator from a signed Ubuntu archive. Keep
# the Noble registration and leave the guest's package sources unchanged.
(
  cd /var/tmp
  echo 'deb [signed-by=/usr/share/keyrings/ubuntu-archive-keyring.gpg] https://ports.ubuntu.com/ubuntu-ports resolute universe' > emulator.list
  opts=(-o Dir::Etc::sourcelist=/var/tmp/emulator.list -o Dir::Etc::sourceparts=-)
  apt-get "${opts[@]}" update -qq
  apt-get "${opts[@]}" download qemu-user
  dpkg-deb -x qemu-user_*_arm64.deb emulator
  emulator/usr/bin/qemu-x86_64 --version
  mv -f emulator/usr/bin/qemu-x86_64 /usr/bin/qemu-x86_64-static
)
systemctl restart systemd-binfmt
grep -q enabled /proc/sys/fs/binfmt_misc/qemu-x86_64
nix build --no-link --no-write-lock-file -L --option extra-platforms x86_64-linux \
  .#checks.x86_64-linux.package .#checks.x86_64-linux.nixos
echo '==> PASS: x86_64 package and module checks built under emulation'

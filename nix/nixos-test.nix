# Evaluate both the headless server and the optional HDMI display.
# Full VM boots need KVM; this stays fast in CI / nested environments.
{
  self,
  pkgs,
  lib ? pkgs.lib,
}:

let
  system = pkgs.stdenv.hostPlatform.system;
  eval = import "${pkgs.path}/nixos/lib/eval-config.nix" {
    inherit system;
    modules = [
      self.nixosModules.planningcenter-timer-kiosk
      {
        networking.hostName = "kiosk";
        services.planningcenter-timer-kiosk = {
          enable = true;
          enableCec = false;
          panelPort = 8443;
          stateDir = "/var/lib/kiosk-test";
        };
        # Minimal disk/boot so eval does not require hardware modules.
        boot.loader.grub.enable = false;
        fileSystems."/" = {
          device = "nodev";
          fsType = "tmpfs";
        };
        system.stateVersion = lib.trivial.release;
      }
    ];
  };

  cfg = eval.config;
  ctrl = cfg.systemd.services.planningcenter-timer-kiosk;
  hdmi =
    (eval.extendModules {
      modules = [ { services.planningcenter-timer-kiosk.localDisplay = true; } ];
    }).config;
  cert = "planningcenter-timer-kiosk-cert.service";
  caddy = cfg.systemd.services.caddy;
in

assert cfg.services.planningcenter-timer-kiosk.enable;
assert cfg.services.caddy.enable;
assert !cfg.services.cage.enable;
assert !(cfg.systemd.services ? "cage-tty1");
assert builtins.elem "KIOSK_NATIVE_DISPLAYS_ONLY=1" (lib.toList ctrl.serviceConfig.Environment);
assert hdmi.services.cage.enable;
assert hdmi.services.cage.user == "kiosk";
assert builtins.elem "planningcenter-timer-kiosk.service" hdmi.systemd.services."cage-tty1".wants;
assert
  !(builtins.elem "KIOSK_NATIVE_DISPLAYS_ONLY=1" (
    lib.toList hdmi.systemd.services.planningcenter-timer-kiosk.serviceConfig.Environment
  ));
assert builtins.elem "multi-user.target" ctrl.wantedBy;
assert ctrl.serviceConfig.User == "kiosk";
assert builtins.any (e: lib.hasPrefix "KIOSK_UPDATE_SCRIPT=" e) (
  lib.toList ctrl.serviceConfig.Environment
);
assert builtins.elem "KIOSK_PANEL_PORT=8443" (lib.toList ctrl.serviceConfig.Environment);
assert builtins.elem "KIOSK_CERT=/var/lib/kiosk-test/tls/kiosk-cert.pem" (
  lib.toList ctrl.serviceConfig.Environment
);
assert builtins.elem cert ctrl.requires && builtins.elem cert ctrl.after;
assert builtins.elem cert caddy.requires && builtins.elem cert caddy.after;
assert builtins.elem "a+ /var/lib/kiosk-test - - - - u:caddy:--x" cfg.systemd.tmpfiles.rules;
assert cfg.networking.firewall.allowedTCPPorts == [ 8443 ];
assert cfg.services.avahi.enable;

pkgs.runCommand "planningcenter-timer-kiosk-nixos-eval" { } ''
  echo "module ok: headless timer and optional HDMI display"
  touch "$out"
''

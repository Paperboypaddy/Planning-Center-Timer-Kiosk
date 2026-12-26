# Evaluate both the kiosk without a screen and the optional HDMI display.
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
  headless = cfg.systemd.services.planningcenter-timer-kiosk;
  hdmi =
    (eval.extendModules {
      modules = [
        ./example-configuration.nix
        {
          services.planningcenter-timer-kiosk = {
            panelPort = 8443;
            setup = "hotspot";
          };
          networking.networkmanager.enable = true;
        }
      ];
    }).config;
  screen = hdmi.systemd.services."cage-tty1";
  # Host overlays can change a package's store path.
  onPath = service: pkg: builtins.elem (lib.getName pkg) (map lib.getName service.path);
  setupWarnings =
    setup:
    (eval.extendModules {
      modules = [
        {
          services.planningcenter-timer-kiosk.setup = setup;
          hardware.bluetooth.enable = false;
          networking.networkmanager.enable = false;
        }
      ];
    }).config.warnings;
in

assert !cfg.services.caddy.enable;
assert !cfg.services.cage.enable;
assert builtins.elem "multi-user.target" headless.wantedBy;
assert headless.serviceConfig.User == "kiosk";
assert lib.hasSuffix "/bin/service-timer --headless" headless.serviceConfig.ExecStart;
assert headless.environment.SERVICE_TIMER_DATA == "/var/lib/kiosk-test";
assert headless.environment.SERVICE_TIMER_PORTS == "8443,443";
assert headless.environment.SERVICE_TIMER_SETUP == "auto";
assert !(onPath headless pkgs.chromium);
assert cfg.hardware.bluetooth.enable;
assert !(builtins.elem 67 cfg.networking.firewall.allowedUDPPorts);
assert headless.serviceConfig.AmbientCapabilities == [ "CAP_NET_BIND_SERVICE" ];
assert
  cfg.networking.firewall.allowedTCPPorts == [
    443
    8443
  ];
assert cfg.services.avahi.enable;
assert cfg.warnings == [ ] || !(builtins.any (lib.hasInfix "pcoApiKeyFile") cfg.warnings);
assert hdmi.services.cage.enable;
assert hdmi.services.cage.user == "kiosk";
assert lib.hasSuffix "/bin/service-timer" hdmi.services.cage.program;
assert hdmi.services.cage.environment.SERVICE_TIMER_PORTS == "8443";
assert hdmi.services.cage.environment.SERVICE_TIMER_SETUP == "hotspot";
assert hdmi.services.cage.environment.SERVICE_TIMER_DATA == headless.environment.SERVICE_TIMER_DATA;
assert onPath screen pkgs.chromium;
assert onPath screen pkgs.networkmanager;
assert onPath screen pkgs.iw;
assert builtins.any (lib.hasInfix "needs NetworkManager") (setupWarnings "hotspot");
assert builtins.any (lib.hasInfix "needs hardware.bluetooth.enable") (setupWarnings "bluetooth");
assert !hdmi.hardware.bluetooth.enable;
assert builtins.elem 67 hdmi.networking.firewall.allowedUDPPorts;
assert !(hdmi.systemd.services ? planningcenter-timer-kiosk);
assert screen.serviceConfig.AmbientCapabilities == [ ];
assert screen.serviceConfig.Restart == "always";

# Building the units also checks their syntax.
pkgs.runCommand "planningcenter-timer-kiosk-nixos-eval" { } ''
  test -e ${cfg.systemd.units."planningcenter-timer-kiosk.service".unit}
  test -e ${hdmi.systemd.units."cage-tty1.service".unit}
  touch "$out"
''

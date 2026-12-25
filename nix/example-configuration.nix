# Minimal host configuration for a Planning Center Timer Kiosk on NixOS.
#
# With a flake input named `kiosk` (prefer a release tag in production):
#
#   inputs.kiosk.url = "github:Paperboypaddy/Planning-Center-Timer-Kiosk/YYYY.M.D";
#
#   {
#     imports = [ inputs.kiosk.nixosModules.default ];
#     services.planningcenter-timer-kiosk.enable = true;
#   }
#
# Or copy this file and adjust the host name.

{ ... }:

{
  networking.hostName = "kiosk";

  services.planningcenter-timer-kiosk = {
    enable = true;
    # For a TV connected directly to the Pi via HDMI:
    # localDisplay = true;
  };

  # First start: scan the code on the screen with the Service Timer app, or
  # choose "Sign In on This Computer". To update, change the flake input's tag
  # and run nixos-rebuild.
}

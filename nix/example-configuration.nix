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
# Or copy this file and adjust hostname / secrets.

{ ... }:

{
  networking.hostName = "kiosk";

  services.planningcenter-timer-kiosk = {
    enable = true;
    # For a TV connected directly to the Pi via HDMI:
    # localDisplay = true;
  };

  # First boot: scan the code on the screen with the phone app, or open
  # https://kiosk.local, then sign in to Planning Center. Updates: bump the flake input tag + nixos-rebuild — not
  # the panel.
}

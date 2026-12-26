# Copy this file beside your host configuration and include both it and
# kiosk.nixosModules.default in the host's modules. See docs/PLATFORMS.md.
# Keep the host's boot, graphics and network configuration.

{ ... }:

{
  services.planningcenter-timer-kiosk = {
    enable = true;
    # Use a screen during setup to enroll the first TV or pair a desktop
    # remote. Set this to false and rebuild to run without the screen.
    localDisplay = true;
  };

  # For Wi-Fi setup from a phone, the host must use NetworkManager.
  # networking.networkmanager.enable = true;
}

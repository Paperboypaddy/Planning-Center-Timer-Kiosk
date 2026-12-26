{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.services.planningcenter-timer-kiosk;
  inherit (lib)
    mkEnableOption
    mkIf
    mkOption
    mkPackageOption
    types
    ;

  # Phones use 8443. Phones and TVs that paired with an older release remember
  # the panel port, so the kiosk answers there too.
  ports = lib.unique [
    8443
    cfg.panelPort
  ];

  environment = {
    SERVICE_TIMER_DATA = cfg.stateDir;
    SERVICE_TIMER_PORTS = lib.concatMapStringsSep "," toString ports;
    SERVICE_TIMER_DEDICATED = "1";
    SERVICE_TIMER_SETUP = cfg.setup;
  };

  # How a phone may give this kiosk its network. See docs/NETWORK-SETUP.md.
  bluetooth = lib.elem cfg.setup [
    "auto"
    "bluetooth"
  ];
  hotspot =
    config.networking.networkmanager.enable
    && lib.elem cfg.setup [
      "auto"
      "hotspot"
    ];

  # Older releases gave the certificate to Caddy. The kiosk reads it itself now.
  ownFiles = pkgs.writeShellScript "service-timer-own-files" ''
    ${pkgs.coreutils}/bin/mkdir -p ${lib.escapeShellArg cfg.stateDir}
    ${pkgs.coreutils}/bin/chown -hR ${lib.escapeShellArg "${cfg.user}:${cfg.group}"} ${lib.escapeShellArg cfg.stateDir}
    ${pkgs.coreutils}/bin/chmod 0700 ${lib.escapeShellArg cfg.stateDir}
  '';

  serviceConfig = {
    ExecStartPre = "+${ownFiles}";
    EnvironmentFile = lib.optional (cfg.pcoApiKeyFile != null) cfg.pcoApiKeyFile;
    AmbientCapabilities = lib.optional (cfg.panelPort < 1024) "CAP_NET_BIND_SERVICE";
    UMask = "0077";
    Restart = lib.mkForce "always";
    RestartSec = "5";
  };

  path =
    lib.optional cfg.enableCec pkgs.libcec
    ++ lib.optionals config.networking.networkmanager.enable [
      pkgs.networkmanager
      pkgs.iw
    ];
in
{
  imports = [
    (lib.mkChangedOptionModule
      [ "services" "planningcenter-timer-kiosk" "piSetup" ]
      [ "services" "planningcenter-timer-kiosk" "setup" ]
      (_: "auto")
    )
  ];

  options.services.planningcenter-timer-kiosk = {
    enable = mkEnableOption "the Service Timer kiosk";

    localDisplay = mkEnableOption "the kiosk screen on this computer's own display, using Cage";

    package = mkPackageOption pkgs "planningcenter-timer-kiosk" { };

    user = mkOption {
      type = types.str;
      default = "kiosk";
      description = "User that runs the kiosk.";
    };

    group = mkOption {
      type = types.str;
      default = "kiosk";
      description = "Primary group for the kiosk user.";
    };

    stateDir = mkOption {
      type = types.path;
      default = "/var/lib/planningcenter-timer-kiosk";
      description = "Folder for settings, accounts and the kiosk's certificate.";
    };

    panelPort = mkOption {
      type = types.port;
      default = 443;
      description = ''
        A port to answer on besides 8443. Phones and TVs that paired with an
        older release use it. Set it to 8443 for no second port.
      '';
    };

    openFirewall = mkOption {
      type = types.bool;
      default = true;
      description = "Open the kiosk's ports in the firewall, and mDNS so that phones find it.";
    };

    enableAvahi = mkOption {
      type = types.bool;
      default = true;
      description = "Enable Avahi so that the computer is reachable as <hostname>.local.";
    };

    enableCec = mkOption {
      type = types.bool;
      default = true;
      description = "Let the kiosk turn a TV on and off over HDMI-CEC.";
    };

    setup = mkOption {
      type = types.enum [
        "auto"
        "bluetooth"
        "hotspot"
        "off"
      ];
      default = "auto";
      description = ''
        How a phone gives a kiosk without a network its Wi-Fi. `auto` uses
        Bluetooth, or else a Wi-Fi hotspot. Needs NetworkManager for the Wi-Fi.
      '';
    };

    pcoApiKeyFile = mkOption {
      type = types.nullOr types.path;
      default = null;
      description = ''
        Deprecated. EnvironmentFile with `KIOSK_PCO_API_KEY=…` from an older
        setup. Remove this option after connecting the kiosk to Planning Center.
      '';
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = cfg.user != "root";
        message = "services.planningcenter-timer-kiosk.user must not be root";
      }
    ];
    warnings =
      lib.optional (cfg.pcoApiKeyFile != null) ''
        services.planningcenter-timer-kiosk.pcoApiKeyFile is deprecated. Sign in to
        Planning Center from the kiosk screen or the phone app, then remove it.
      ''
      ++ lib.optional (cfg.setup == "hotspot" && !hotspot) ''
        services.planningcenter-timer-kiosk.setup = "hotspot" needs NetworkManager.
        Have NetworkManager manage the Wi-Fi adapter or choose another setup mode.
      ''
      ++ lib.optional (cfg.setup == "bluetooth" && !config.hardware.bluetooth.enable) ''
        services.planningcenter-timer-kiosk.setup = "bluetooth" needs hardware.bluetooth.enable.
        Enable Bluetooth or choose another setup mode.
      '';

    users.users.${cfg.user} = {
      isNormalUser = true;
      description = "Planning Center Kiosk";
      group = cfg.group;
      home = "/home/${cfg.user}";
      createHome = true;
      extraGroups = lib.optionals cfg.enableCec [
        "video"
        "dialout"
      ];
    };
    users.groups.${cfg.group} = { };

    # One of these runs: the kiosk on its own screen, or only the part that
    # phones and TVs connect to. Updates come from nixos-rebuild, not the app.
    services.cage = mkIf cfg.localDisplay {
      enable = true;
      user = cfg.user;
      program = lib.getExe cfg.package;
      extraArguments = [ "-s" ];
      environment = environment // {
        WLR_LIBINPUT_NO_DEVICES = "1";
        XDG_SESSION_TYPE = "wayland";
      };
    };
    systemd.services."cage-tty1" = mkIf cfg.localDisplay {
      inherit serviceConfig;
      # Local sign-in looks up Chromium on the service's PATH.
      path = path ++ [ pkgs.chromium ];
    };
    environment.systemPackages =
      lib.optional cfg.enableCec pkgs.libcec ++ lib.optional cfg.localDisplay pkgs.chromium;
    fonts.packages = mkIf cfg.localDisplay [
      pkgs.inter
      pkgs.noto-fonts-color-emoji
    ];

    systemd.services.planningcenter-timer-kiosk = mkIf (!cfg.localDisplay) {
      description = "Service Timer kiosk without a screen";
      after = [ "network.target" ];
      wantedBy = [ "multi-user.target" ];
      inherit environment path;
      serviceConfig = serviceConfig // {
        User = cfg.user;
        Group = cfg.group;
        ExecStart = "${lib.getExe cfg.package} --headless";
        PrivateTmp = true;
      };
    };

    networking.firewall = mkIf cfg.openFirewall {
      allowedTCPPorts = ports;
      # The hotspot also gives phones an address and answers their DNS.
      allowedUDPPorts = [
        5353
      ]
      ++ lib.optionals hotspot [
        53
        67
      ];
    };
    hardware.bluetooth.enable = mkIf bluetooth (lib.mkDefault true);
    # Keep trying the known networks, however slow the router starts.
    networking.networkmanager.settings.main.autoconnect-retries-default = lib.mkDefault 0;

    services.avahi = mkIf cfg.enableAvahi {
      enable = true;
      nssmdns4 = true;
      publish = {
        enable = true;
        addresses = true;
        workstation = true;
      };
    };

    security.polkit = {
      enable = true;
      # The restart schedule, and Wi-Fi where NetworkManager runs it.
      extraConfig = ''
        polkit.addRule(function (action, subject) {
          var allowed = [
            "org.freedesktop.login1.reboot",
            "org.freedesktop.login1.reboot-multiple-sessions",
            "org.freedesktop.NetworkManager.network-control",
            "org.freedesktop.NetworkManager.settings.modify.system",
            "org.freedesktop.NetworkManager.settings.modify.own",
            "org.freedesktop.NetworkManager.wifi.scan",
            "org.freedesktop.NetworkManager.wifi.share.protected",
            "org.freedesktop.NetworkManager.wifi.share.open"
          ];
          if (subject.user === ${builtins.toJSON cfg.user} && allowed.indexOf(action.id) !== -1) return polkit.Result.YES;
          return polkit.Result.NOT_HANDLED;
        });
      '';
    };
  };
}

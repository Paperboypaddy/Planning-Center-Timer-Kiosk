{
  lib,
  buildNpmPackage,
  importNpmLock,
  rustPlatform,
  pkg-config,
  wrapGAppsHook4,
  gtk4,
  libadwaita,
}:

let
  version = "2026.12.2500";

  # The JavaScript host that every kiosk shares, as one file, and the icons.
  # Node.js is only used here, never on the kiosk.
  host = buildNpmPackage {
    pname = "service-timer-host";
    inherit version;
    src = lib.fileset.toSource {
      root = ../.;
      fileset = lib.fileset.unions [
        ../package.json
        ../package-lock.json
        ../server
        ../tv-host
        ../design/icons.js
      ];
    };
    # Straight from package-lock.json, so a version bump leaves no pinned hash
    # behind to update.
    npmDeps = importNpmLock { npmRoot = ../.; };
    npmConfigHook = importNpmLock.npmConfigHook;
    dontNpmBuild = true;
    installPhase = ''
      runHook preInstall
      mkdir -p $out
      node tv-host/build.js $out/host.js linux --release
      node design/icons.js $out/icons linux
      runHook postInstall
    '';
  };
in
rustPlatform.buildRustPackage {
  pname = "planningcenter-timer-kiosk";
  inherit version;

  src = lib.fileset.toSource {
    root = ../linux;
    fileset = lib.fileset.unions [
      ../linux/Cargo.toml
      ../linux/Cargo.lock
      ../linux/build.rs
      ../linux/src
      ../linux/data
    ];
  };
  cargoLock.lockFile = ../linux/Cargo.lock;
  env.SERVICE_TIMER_HOST_JS = "${host}/host.js";

  nativeBuildInputs = [
    pkg-config
    wrapGAppsHook4
  ];
  buildInputs = [
    gtk4
    libadwaita
  ];

  # The tests open network listeners. .github/workflows/linux.yml runs them.
  doCheck = false;

  postInstall = ''
    install -Dm644 -t $out/share/applications data/com.paperboypaddy.ServiceTimer.desktop
    mkdir -p $out/share/icons
    cp -r ${host}/icons $out/share/icons/hicolor
  '';

  meta = {
    description = "Service countdown kiosk for Planning Center Services";
    homepage = "https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk";
    license = lib.licenses.agpl3Only;
    maintainers = [ ];
    platforms = lib.platforms.linux;
    mainProgram = "service-timer";
  };
}

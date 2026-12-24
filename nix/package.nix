{
  lib,
  buildNpmPackage,
  importNpmLock,
  makeWrapper,
  nodejs,
}:

buildNpmPackage rec {
  pname = "planningcenter-timer-kiosk";
  version = "2026.12.2500";

  src = lib.cleanSourceWith {
    src = lib.cleanSource ../.;
    filter =
      path: _type:
      let
        base = baseNameOf path;
      in
      !(builtins.elem base [
        "test"
        "app"
        "installer"
        "node_modules"
        "nix"
        "flake.nix"
        "flake.lock"
        ".github"
        "AGENTS.md"
      ]);
  };

  # Dependencies come straight from package-lock.json, so a version bump does
  # not leave a pinned hash behind to update.
  npmDeps = importNpmLock { npmRoot = ../.; };
  npmConfigHook = importNpmLock.npmConfigHook;

  nativeBuildInputs = [ makeWrapper ];

  dontNpmBuild = true;

  # Application layout (not a library under node_modules/).
  installPhase = ''
    runHook preInstall

    mkdir -p $out/lib/planningcenter-timer-kiosk $out/bin
    cp -r server public kiosk package.json node_modules $out/lib/planningcenter-timer-kiosk/

    makeWrapper ${lib.getExe nodejs} $out/bin/planningcenter-timer-kiosk \
      --add-flags "$out/lib/planningcenter-timer-kiosk/server/index.js"

    makeWrapper ${lib.getExe nodejs} $out/bin/planningcenter-timer-kiosk-browser \
      --add-flags "$out/lib/planningcenter-timer-kiosk/kiosk/launch-kiosk.js"

    makeWrapper ${lib.getExe nodejs} $out/bin/planningcenter-timer-kiosk-gen-cert \
      --add-flags "$out/lib/planningcenter-timer-kiosk/kiosk/gen-cert.js"

    runHook postInstall
  '';

  meta = {
    description = "Kiosk controller for Planning Center Services live/countdown pages";
    homepage = "https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk";
    license = lib.licenses.agpl3Only;
    maintainers = [ ];
    platforms = lib.platforms.linux;
    mainProgram = "planningcenter-timer-kiosk";
  };
}

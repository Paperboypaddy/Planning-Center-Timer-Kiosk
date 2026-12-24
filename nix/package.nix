{
  lib,
  buildNpmPackage,
  makeWrapper,
  runCommand,
  nodejs,
}:

let
  desktopSource = lib.cleanSourceWith {
    src = lib.cleanSource ../.;
    filter =
      path: _type:
      let
        base = baseNameOf path;
      in
      !(builtins.elem base [
        "test"
        "apple"
        "design"
        "docs"
        "installer"
        "macos"
        "mobile"
        "tools"
        "tv-host"
        "tvos"
        "windows"
        "node_modules"
        "nix"
        "flake.nix"
        "flake.lock"
        ".github"
        "AGENTS.md"
      ]);
  };
in
buildNpmPackage {
  pname = "planningcenter-timer-kiosk";
  version = "2026.8.5-beta.2";

  src = runCommand "kiosk-computer-source" { } ''
    cp -r ${desktopSource} "$out"
    chmod u+w "$out/package.json" "$out/package-lock.json"
    ${lib.getExe nodejs} ${./computer-dependencies.js} "$out"
  '';

  npmDepsHash = "sha256-ZyxCo2NpQEWsDuQjCHdOedvHpOm1fbC7GPLnOdr3HYQ=";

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
    description = "Service countdown kiosk for Planning Center Services";
    homepage = "https://github.com/Paperboypaddy/Planning-Center-Timer-Kiosk";
    license = lib.licenses.agpl3Only;
    maintainers = [ ];
    platforms = lib.platforms.linux;
    mainProgram = "planningcenter-timer-kiosk";
  };
}

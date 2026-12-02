# Static Vite single-page app (`apps/web/dist`). The output only contains HTML,
# JS, CSS, fonts and SVG, so neither Node.js nor `node_modules` ends up in it.
{
  lib,
  stdenvNoCC,
  bun,
  nodejs,
  callPackage,
}:
let
  mkSource = import ./source.nix { inherit lib; };
  nodeModules = callPackage ./node-modules.nix { };
  inherit (lib.importJSON ../../apps/web/package.json) version;
in
stdenvNoCC.mkDerivation {
  pname = "graft-web-dist";
  inherit version;

  src = mkSource [
    "package.json"
    "tsconfig.base.json"
    "apps/web/package.json"
    "apps/web/tsconfig.json"
    "apps/web/vite.config.ts"
    "apps/web/index.html"
    "apps/web/public"
    "apps/web/messages"
    "apps/web/src"
    "packages/contract/package.json"
    "packages/contract/tsconfig.json"
    "packages/contract/src"
  ];

  # Node.js is a build-time tool only (Vite's shebang); it is not referenced
  # by the output.
  nativeBuildInputs = [
    bun
    nodejs
  ];

  configurePhase = ''
    runHook preConfigure

    cp -R ${nodeModules}/. .
    chmod -R u+w .
    export HOME="$TMPDIR/home"

    runHook postConfigure
  '';

  buildPhase = ''
    runHook preBuild

    (cd apps/web && node node_modules/vite/bin/vite.js build)

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    cp -R apps/web/dist "$out"

    runHook postInstall
  '';

  disallowedReferences = [
    nodeModules
    nodejs
  ];

  passthru = { inherit nodeModules; };

  meta = {
    description = "Graft web admin console (static single-page app)";
    homepage = "https://github.com/slokelabs/graft";
    platforms = nodeModules.supportedSystems;
  };
}

# Bundles one Bun entry point into a single file and wraps it with the Bun runtime.
{
  lib,
  stdenvNoCC,
  bun,
  makeWrapper,
  callPackage,
}:
{
  pname,
  # Workspace directory that owns the entry point, e.g. "packages/cli".
  workspace,
  # Internal workspace packages that end up in the bundle.
  workspaceDeps,
  description,
  extraAttrs ? { },
}:
let
  mkSource = import ./source.nix { inherit lib; };
  nodeModules = callPackage ./node-modules.nix { };
  inherit (lib.importJSON (../.. + "/${workspace}/package.json")) version;
in
stdenvNoCC.mkDerivation (
  {
    inherit pname version;

    src = mkSource (
      [
        "package.json"
        "tsconfig.base.json"
      ]
      ++ lib.concatMap (dir: [
        "${dir}/package.json"
        "${dir}/tsconfig.json"
        "${dir}/src"
      ]) ([ workspace ] ++ workspaceDeps)
    );

    nativeBuildInputs = [
      bun
      makeWrapper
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

      bun build ${workspace}/src/index.ts --target=bun --outfile=${pname}.js

      runHook postBuild
    '';

    # Bun would otherwise load `.env` files and `bunfig.toml` (including preload
    # scripts) from whatever directory the command happens to be started in.
    installPhase = ''
      runHook preInstall

      install -Dm644 ${pname}.js "$out/libexec/${pname}/${pname}.js"
      makeWrapper ${lib.getExe bun} "$out/bin/${pname}" \
        --add-flags "--no-env-file --no-install --config=/dev/null" \
        --add-flags "$out/libexec/${pname}/${pname}.js"

      runHook postInstall
    '';

    disallowedReferences = [ nodeModules ];

    passthru = { inherit nodeModules; };

    meta = {
      inherit description;
      homepage = "https://github.com/slokelabs/graft";
      license = lib.licenses.asl20;
      mainProgram = pname;
      platforms = nodeModules.supportedSystems;
    };
  }
  // extraAttrs
)

# Offline `node_modules` for the whole Bun workspace, fetched as a fixed-output
# derivation. This is the only step of the build that has network access.
#
# `targetSystem` selects which platform-specific optional dependencies (SWC,
# Tailwind Oxide, Lightning CSS, ...) are installed, independently of the build
# machine, so the hash of every system can be refreshed from a single host.
#
# After changing `bun.lock`, update the hashes below: set one to `lib.fakeHash`,
# build, and copy the hash reported by Nix. See "Nix and NixOS" in docs/deployment.md.
{
  lib,
  stdenvNoCC,
  bun,
  targetSystem ? stdenvNoCC.hostPlatform.system,
}:
let
  root = ../..;
  mkSource = import ./source.nix { inherit lib; };

  targets = {
    x86_64-linux = {
      os = "linux";
      cpu = "x64";
      hash = "sha256-O3Gvjsf6MW757QzDEkFlevSZni83ZmxsrECN/08yRJ0=";
    };
    aarch64-linux = {
      os = "linux";
      cpu = "arm64";
      hash = "sha256-oRUkJ5pPTjE4vkS8GMR5JJKxSmBrc5rydZHioSji6Kg=";
    };
    aarch64-darwin = {
      os = "darwin";
      cpu = "arm64";
      hash = "sha256-ANTr7guD1s0IJxV072vCh+33Szb8BftLyNd+WGx8bHk=";
    };
  };

  target =
    targets.${targetSystem} or (throw "graft: no node_modules hash for system ${targetSystem}");

  workspaceManifests =
    lib.concatMap
      (
        group:
        map (name: "${group}/${name}/package.json") (
          lib.attrNames (
            lib.filterAttrs (_: type: type == "directory") (builtins.readDir (root + "/${group}"))
          )
        )
      )
      [
        "apps"
        "packages"
      ];

  # A fixed-output path depends only on its name and hash. Naming it after the
  # lockfile forces a rebuild (and a hash mismatch) when dependencies change,
  # instead of silently reusing stale modules.
  lockId = builtins.substring 0 12 (builtins.hashFile "sha256" (root + "/bun.lock"));
in
stdenvNoCC.mkDerivation {
  name = "graft-node-modules-${targetSystem}-${lockId}";

  src = mkSource (
    [
      "package.json"
      "bun.lock"
      "bunfig.toml"
    ]
    ++ workspaceManifests
  );

  nativeBuildInputs = [ bun ];

  impureEnvVars = lib.fetchers.proxyImpureEnvVars;

  dontConfigure = true;
  # Fixup would patch shebangs and introduce store references, which
  # fixed-output derivations must not contain.
  dontFixup = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$TMPDIR/home"
    export BUN_INSTALL_CACHE_DIR="$TMPDIR/bun-cache"

    # Lifecycle scripts are skipped for purity; native binaries are shipped as
    # platform-specific optional dependencies.
    bun install \
      --frozen-lockfile \
      --ignore-scripts \
      --no-progress \
      --linker=isolated \
      --backend=copyfile \
      --os=${target.os} \
      --cpu=${target.cpu}

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out"
    find . -type d -name node_modules -prune -exec cp -R --parents {} "$out" \;
    # Bun's isolated linker creates `.bin` symlinks concurrently and can race on
    # cyclic/peer deps, causing non-deterministic fixed-output hashes across
    # machines. Nix builds invoke entrypoints directly and do not use `.bin`.
    find "$out" -type d \( -name .cache -o -name .bin \) -prune -exec rm -rf {} +

    runHook postInstall
  '';

  outputHashMode = "recursive";
  outputHashAlgo = "sha256";
  outputHash = target.hash;

  passthru.supportedSystems = lib.attrNames targets;
}

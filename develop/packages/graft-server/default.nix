# Central server: API plus the embedded web admin console, in a single process.
{ lib, pkgs, ... }:
let
  webDist = lib.graft.mkWebDist pkgs { };
in
lib.graft.mkBunApp pkgs {
  pname = "graft-server";
  workspace = "apps/server";
  workspaceDeps = [
    "packages/acme"
    "packages/contract"
  ];
  description = "Graft central TLS certificate management server with embedded web console";
  extraAttrs = {
    postInstall = ''
      mkdir -p "$out/share/graft-server/web"
      cp -R ${webDist}/. "$out/share/graft-server/web"
      wrapProgram "$out/bin/graft-server" \
        --set-default GRAFT_WEB_DIR "$out/share/graft-server/web"
    '';

    doInstallCheck = true;
    installCheckPhase = ''
      runHook preInstallCheck

      test -f "$out/share/graft-server/web/index.html"

      runHook postInstallCheck
    '';
  };
}

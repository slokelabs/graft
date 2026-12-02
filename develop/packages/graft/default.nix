# Host agent CLI.
{ lib, pkgs, ... }:
lib.graft.mkBunApp pkgs {
  pname = "graft";
  workspace = "packages/cli";
  workspaceDeps = [ "packages/contract" ];
  description = "Graft TLS certificate management host agent CLI";
  extraAttrs = {
    doInstallCheck = true;
    installCheckPhase = ''
      runHook preInstallCheck

      test "$("$out/bin/graft" --version)" = "$version"

      runHook postInstallCheck
    '';
  };
}

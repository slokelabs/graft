# Shared packaging helpers exposed as `lib.graft.*` by purr.
{ lib, ... }:
let
  mkSource = import ./source.nix { inherit lib; };
  nodeModules = import ./node-modules.nix;
  bunApp = import ./bun-app.nix;
  webDist = import ./web-dist.nix;
in
{
  inherit mkSource;
  mkNodeModules = pkgs: args: pkgs.callPackage nodeModules args;
  mkBunApp = pkgs: args: pkgs.callPackage bunApp { } args;
  mkWebDist = pkgs: args: pkgs.callPackage webDist args;
}

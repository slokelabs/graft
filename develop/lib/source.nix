# Builds a minimal source tree from repository-relative paths, so that unrelated
# edits do not trigger rebuilds.
{ lib }:
let
  root = ../..;
in
paths:
lib.fileset.toSource {
  inherit root;
  fileset = lib.fileset.unions (map (path: root + "/${path}") paths);
}

# All Graft programs in one profile-installable package.
{
  symlinkJoin,
  graft,
  graft-server,
  ...
}:
symlinkJoin {
  name = "graft-suite-${graft.version}";
  paths = [
    graft
    graft-server
  ];
  meta = {
    description = "Graft host agent CLI and central server with embedded web console";
    inherit (graft.meta) homepage license platforms;
    mainProgram = "graft";
  };
}

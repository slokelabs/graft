# Central Graft server: API and embedded web admin console on a single port.
{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:
let
  inherit (lib)
    literalExpression
    mkEnableOption
    mkIf
    mkOption
    optionalAttrs
    types
    ;

  cfg = config.services.graft-server;
  stateDirectory = "graft-server";
in
{
  options.services.graft-server = {
    enable = mkEnableOption "the central Graft certificate management server with its embedded web console";

    package = mkOption {
      type = types.package;
      default = inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.graft-server;
      defaultText = literalExpression "graft.packages.\${system}.graft-server";
      description = "The graft-server package to run.";
    };

    host = mkOption {
      type = types.str;
      default = "0.0.0.0";
      description = "Address the HTTP server binds to.";
    };

    port = mkOption {
      type = types.port;
      default = 4000;
      description = "Port the HTTP server listens on.";
    };

    openFirewall = mkOption {
      type = types.bool;
      default = false;
      description = "Whether to open {option}`services.graft-server.port` in the firewall.";
    };

    publicUrl = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "https://graft.example.com";
      description = "Public server URL, applied during headless bootstrap (`GRAFT_PUBLIC_URL`).";
    };

    enableWeb = mkOption {
      type = types.bool;
      default = true;
      description = "Whether to serve the embedded web admin console alongside the API.";
    };

    environmentFile = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "/run/secrets/graft-server.env";
      description = ''
        File with secret environment variables such as `GRAFT_MASTER_KEY` or
        `GRAFT_ADMIN_PASSWORD`. It is read by systemd and never copied into the
        Nix store. Without `GRAFT_MASTER_KEY`, a key is generated in
        `/var/lib/${stateDirectory}/master.key`.
      '';
    };
  };

  config = mkIf cfg.enable {
    systemd.services.graft-server = {
      description = "Graft certificate management server";
      documentation = [ "https://github.com/slokelabs/graft" ];
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ];
      after = [ "network-online.target" ];

      environment = {
        HOST = cfg.host;
        PORT = toString cfg.port;
        GRAFT_DATA_DIR = "/var/lib/${stateDirectory}";
      }
      // optionalAttrs (!cfg.enableWeb) {
        GRAFT_WEB_DIR = "none";
      }
      // optionalAttrs (cfg.publicUrl != null) {
        GRAFT_PUBLIC_URL = cfg.publicUrl;
      };

      serviceConfig = {
        ExecStart = lib.getExe cfg.package;
        EnvironmentFile = mkIf (cfg.environmentFile != null) cfg.environmentFile;
        Restart = "on-failure";
        RestartSec = "5s";

        DynamicUser = true;
        StateDirectory = stateDirectory;
        StateDirectoryMode = "0700";
        WorkingDirectory = "/var/lib/${stateDirectory}";
        UMask = "0077";

        CapabilityBoundingSet = "";
        LockPersonality = true;
        NoNewPrivileges = true;
        PrivateDevices = true;
        PrivateTmp = true;
        ProtectClock = true;
        ProtectControlGroups = true;
        ProtectHome = true;
        ProtectHostname = true;
        ProtectKernelLogs = true;
        ProtectKernelModules = true;
        ProtectKernelTunables = true;
        ProtectSystem = "strict";
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_NETLINK"
          "AF_UNIX"
        ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        SystemCallArchitectures = "native";
      };
    };

    networking.firewall.allowedTCPPorts = mkIf cfg.openFirewall [ cfg.port ];
  };
}

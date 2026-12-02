# Host agent: a periodic one-shot `graft pull`.
#
# With `serverUrl` set, the configuration is declarative and generated into the
# Nix store; only the host token stays in a secret file. Otherwise the agent
# reads the mutable `configFile` written by `graft enroll`.
{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:
let
  inherit (lib)
    attrValues
    escapeShellArg
    filterAttrs
    literalExpression
    mkEnableOption
    mkIf
    mkOption
    optional
    optionalAttrs
    types
    ;

  cfg = config.services.graft-agent;
  declarative = cfg.serverUrl != null;

  mkNullOption =
    description: example:
    mkOption {
      type = types.nullOr types.str;
      default = null;
      inherit description example;
    };

  certModule =
    { name, config, ... }:
    {
      options = {
        domain = mkOption {
          type = types.nullOr types.str;
          default = if config.id == null then name else null;
          defaultText = literalExpression "if id == null then <name> else null";
          example = "*.home.example.com";
          description = "Domain used to select a granted certificate.";
        };

        id = mkNullOption "Certificate ID used to select a granted certificate." "cert_www";

        installPath = mkNullOption "Directory for the PEM files, instead of a subdirectory of `certDir`." "/var/lib/nginx/tls";

        certFile = mkNullOption "Explicit path of the leaf certificate." "/var/lib/nginx/tls/cert.pem";

        keyFile = mkNullOption "Explicit path of the private key." "/var/lib/nginx/tls/key.pem";

        chainFile = mkNullOption "Explicit path of the issuer chain." "/var/lib/nginx/tls/chain.pem";

        fullchainFile = mkNullOption "Explicit path of the full chain." "/var/lib/nginx/tls/fullchain.pem";

        group = mkNullOption ''
          Group name or GID allowed to read the private key. When set,
          `privateKeyMode` defaults to `0640` instead of `0600`.
        '' "nginx";

        privateKeyMode = mkNullOption "Octal file mode of the private key." "0640";

        certMode = mkNullOption "Octal file mode of the certificate files." "0644";

        reloadServices = mkOption {
          type = types.listOf types.str;
          default = [ ];
          example = [ "nginx.service" ];
          description = ''
            Units passed to `systemctl try-reload-or-restart` after a new
            certificate is written.
          '';
        };

        postRun = mkOption {
          type = types.lines;
          default = "";
          example = literalExpression ''"echo renewed $GRAFT_CERT_CN"'';
          description = ''
            Shell script run after a new certificate is written, before
            `reloadServices`. It is stored in the Nix store, so it must not
            contain secrets.
          '';
        };
      };
    };

  mkReloadHooks =
    name: cert:
    optional (cert.postRun != "") (
      toString (
        pkgs.writeShellScript "graft-post-run-${lib.strings.sanitizeDerivationName name}" ''
          set -e
          ${cert.postRun}
        ''
      )
    )
    ++ map (
      service: "systemctl --no-block try-reload-or-restart ${escapeShellArg service}"
    ) cert.reloadServices;

  mkCertificate =
    name: cert:
    let
      hooks = mkReloadHooks name cert;
    in
    filterAttrs (_: value: value != null) {
      inherit (cert) id domain group;
      install_path = cert.installPath;
      cert_file = cert.certFile;
      key_file = cert.keyFile;
      chain_file = cert.chainFile;
      fullchain_file = cert.fullchainFile;
      private_key_mode = cert.privateKeyMode;
      cert_mode = cert.certMode;
    }
    // optionalAttrs (hooks != [ ]) { reload_hooks = hooks; };

  # World-readable in the Nix store: it references the token file and never
  # contains the token itself.
  generatedConfig = (pkgs.formats.toml { }).generate "graft.toml" {
    server_url = cfg.serverUrl;
    token_file = cfg.tokenFile;
    data_dir = cfg.dataDir;
    reload_timeout = cfg.reloadTimeout;
    defaults.cert_dir = cfg.certDir;
    certificates = lib.mapAttrsToList mkCertificate cfg.certs;
  };

  configPath = if declarative then "${generatedConfig}" else cfg.configFile;

  needsSystemctl = declarative && lib.any (cert: cert.reloadServices != [ ]) (attrValues cfg.certs);
in
{
  options.services.graft-agent = {
    enable = mkEnableOption "periodic certificate pulls with the Graft host agent";

    package = mkOption {
      type = types.package;
      default = inputs.self.packages.${pkgs.stdenv.hostPlatform.system}.graft;
      defaultText = literalExpression "graft.packages.\${system}.graft";
      description = "The graft CLI package to run.";
    };

    configFile = mkOption {
      type = types.str;
      default = "/etc/graft/graft.toml";
      description = ''
        Agent configuration, created by `graft enroll`. It contains the host
        token, so it must not be a Nix store path. Pulls are skipped until the
        file exists. Ignored when `serverUrl` is set.
      '';
    };

    serverUrl = mkOption {
      type = types.nullOr types.str;
      default = null;
      example = "https://graft.example.com";
      description = ''
        Graft server URL. Setting it enables declarative mode, where the agent
        configuration is generated from these options.
      '';
    };

    tokenFile = mkOption {
      type = types.str;
      default = "/etc/graft/token";
      description = ''
        File containing the host token, used in declarative mode. Create it with
        `graft enroll --token-file`, or provision it with agenix or sops-nix. It
        must not be a Nix store path. Pulls are skipped until the file exists.
      '';
    };

    dataDir = mkOption {
      type = types.str;
      default = "/var/lib/graft";
      description = "Agent state directory, used in declarative mode.";
    };

    certDir = mkOption {
      type = types.str;
      default = "/etc/graft/certs";
      description = "Base directory for certificates, used in declarative mode.";
    };

    reloadTimeout = mkOption {
      type = types.str;
      default = "60s";
      description = "Time limit for each reload hook, used in declarative mode.";
    };

    certs = mkOption {
      type = types.attrsOf (types.submodule certModule);
      default = { };
      example = literalExpression ''
        {
          "*.home.example.com" = {
            group = "nginx";
            reloadServices = [ "nginx.service" ];
          };
        }
      '';
      description = ''
        Local delivery settings per certificate, used in declarative mode. The
        server decides which certificates this host may read; paths,
        permissions, and reload commands are decided here. The attribute name is
        the default `domain`.
      '';
    };

    interval = mkOption {
      type = types.str;
      default = "5m";
      example = "1h";
      description = "Time between pulls, as a systemd time span.";
    };

    extraPackages = mkOption {
      type = types.listOf types.package;
      default = [ ];
      example = literalExpression "[ pkgs.nginx ]";
      description = "Additional packages on `PATH` for reload hooks.";
    };
  };

  config = mkIf cfg.enable {
    assertions = [
      {
        assertion = declarative || cfg.certs == { };
        message = "services.graft-agent.certs requires services.graft-agent.serverUrl to be set.";
      }
      {
        assertion = !declarative || !lib.hasPrefix builtins.storeDir cfg.tokenFile;
        message = "services.graft-agent.tokenFile must not be a Nix store path.";
      }
    ];

    # Needed on `PATH` for `graft enroll`.
    environment.systemPackages = [ cfg.package ];

    systemd = {
      services.graft-agent = {
        description = "Graft TLS certificate pull agent";
        documentation = [ "https://github.com/slokelabs/graft" ];
        wants = [ "network-online.target" ];
        after = [ "network-online.target" ];
        path = cfg.extraPackages ++ optional needsSystemctl pkgs.systemd;
        unitConfig.ConditionPathExists = if declarative then cfg.tokenFile else cfg.configFile;

        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${lib.getExe cfg.package} pull --config ${escapeShellArg configPath}";
          NoNewPrivileges = true;
          PrivateTmp = true;
          ProtectHome = "read-only";
        };
      };

      timers.graft-agent = {
        description = "Run the Graft certificate pull agent periodically";
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnBootSec = "1m";
          OnUnitActiveSec = cfg.interval;
          RandomizedDelaySec = "30s";
        };
      };
    };
  };
}

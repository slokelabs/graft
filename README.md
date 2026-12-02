# Graft

Graft issues and renews TLS certificates on one server and delivers the PEM files to hosts over outbound HTTPS. Hosts open the connection. The server solves ACME challenges itself.

Issuers are Let's Encrypt (production or staging), ZeroSSL, a custom ACME directory, or an internal Local CA. DNS-01 providers are Cloudflare, Route 53, AliDNS, an HTTP webhook, and manual TXT records. HTTP-01 responses are served by the central server at `/.well-known/acme-challenge/`.

## Features

| Area | Capabilities |
| --- | --- |
| **Issuers & challenges** | Let's Encrypt (prod/staging), ZeroSSL (EAB), Custom ACME, and built-in X.509 Local CA; DNS-01 (Cloudflare, Route 53, AliDNS, Webhook, Manual) and HTTP-01; ECDSA (`P-256`, `P-384`) and RSA (`2048`, `4096`) keys; wildcard and multi-SAN certificates |
| **Automated lifecycle** | Lease-based background renewal scheduler with configurable renewal window and retry backoff, manual force-renew, revocation, and full version history |
| **Zero-inbound host delivery** | Outbound-only host agent (`graft`) supporting one-shot scheduled pulls (`systemd`, `cron`, `launchd`) and real-time SSE push (`graft daemon`), `If-None-Match` (`304`) conditional pulls, SHA-256 verification, atomic PEM writes, and client-owned paths, permissions, and reload hooks |
| **Admin console** | Single-page console embedded in `graft-server` (zero Node.js runtime): 90-day expiry timeline, visual certificate chain inspector, live SSE updates, host grant & sync tracking, command palette (`⌘K`), light/dark themes, and English/Chinese UI |
| **Security & observability** | AES-256-GCM encrypted vault, SHA-256 hashed prefixed tokens (`gft_enr_`, `gft_hst_`, `gft_api_`), `admin`/`viewer` RBAC, login rate limiting, private keys isolated from the Admin API, cursor-paginated audit log, and outbound JSON webhooks |

## Architecture

One Bun process listens on one port (default `4000`). It serves the admin API, the agent API, both SSE hubs, and the built web console.

```mermaid
flowchart LR
  subgraph upstream["Upstream / External"]
    direction TB
    acme["ACME CAs: Let's Encrypt, ZeroSSL, Custom ACME"]
    dns["DNS-01 providers: Cloudflare, Route 53, AliDNS, Webhook, Manual"]
    notify["Webhook notifications"]
  end

  subgraph plane["Central control plane"]
    direction TB
    server["graft-server: one Bun process, one port"]
    web["Embedded web console, Vite SPA"]
    api["Admin and agent API, plus SSE hubs"]
    engine["Renewal scheduler and ACME / Local CA engine"]
    vault["SQLite and AES-256-GCM vault"]
  end

  subgraph hosts["Managed hosts: outbound HTTPS only, no inbound ports"]
    direction TB
    cli["graft CLI: systemd timer, cron, launchd, or daemon SSE"]
    files["Atomic PEM files at locally configured paths"]
    hooks["Local reload hooks: Nginx, Caddy, and others"]
  end

  acme --> engine
  dns --> engine
  engine --> notify
  web --> server
  api --> server
  engine --> server
  vault --> server
  cli -->|"HTTPS outbound"| api
  api -->|"SSE /api/v1/agent/events"| cli
  cli --> files
  files --> hooks

  classDef ext fill:#f4f4f5,stroke:#52525b,color:#18181b
  classDef core fill:#ecfdf5,stroke:#047857,color:#022c22
  classDef edge fill:#eff6ff,stroke:#1d4ed8,color:#172554
  class acme,dns,notify ext
  class server,web,api,engine,vault core
  class cli,files,hooks edge
```

The console is a Vite SPA built to static files and served by `graft-server`. In development, Vite listens on port `3000` and proxies `/api` to the API. The admin console follows `/api/v1/admin/events`. Agents follow `/api/v1/agent/events`. Both connections are opened by the client.

The scheduler renews certificates on the server. Issuance, renewal, revocation, and grant changes push a `sync` event to each granted host with an open agent SSE connection. Webhook notifications are a separate outbound POST from the server, for `certificate.issued`, `certificate.renewed`, `certificate.renew_failed`, `certificate.expiring`, `certificate.revoked`, `host.apply_failed`, and `host.silent`.

### Control plane and host boundary

A server grant answers one question: which host may read which certificate (optionally pinned to a version). Everything about delivery belongs to the host.

| Decided by `graft-server` | Decided by the host |
| --- | --- |
| Issuance, renewal, and revocation | Which paths the PEM files are written to |
| Host to certificate grants and version pins | File group and permissions |
| Tokens, RBAC, and audit | Reload commands, and when the host pulls |

The server never sends filesystem paths or shell commands, so access to the console or admin API does not by itself grant command execution or arbitrary file writes on managed hosts. Hosts report the exit code and output of their local reload commands back to the server for observability.

## Enrollment and delivery

An enrollment token is single-use, bound to one host, and expires after 15 minutes. Certificate grants live on the host. `graft enroll` spends `gft_enr_` and receives a persistent `gft_hst_`.

```mermaid
sequenceDiagram
  actor Admin
  participant Server as graft-server
  participant Host as graft CLI

  Admin->>Server: Create certificate grants and a single-use gft_enr_ token
  Host->>Server: graft enroll
  Server-->>Host: Consume gft_enr_ and return persistent gft_hst_

  Host->>Server: GET bundle with If-None-Match
  alt Unchanged
    Server-->>Host: 304 Not Modified
  else Updated
    Server-->>Host: 200 bundle and SHA-256 checksums
    Host->>Host: Write the private key first, then the certificate files
    Host->>Host: Run local reload hooks
    Host->>Server: Report status
  end

  Server--)Host: Renewal push on outbound SSE /api/v1/agent/events
  Note over Host: A host scheduler runs graft pull on its own tick
```

```bash
graft enroll --server https://graft.example.com --token gft_enr_...
```

`GRAFT_SERVER` and `GRAFT_ENROLL_TOKEN` are accepted in place of those flags. With `--token-file <path>`, enroll writes only the `gft_hst_` host token to that file at mode `0600`, for hosts whose configuration is managed declaratively (see [NixOS](#nix-and-nixos)). Add `--no-pull` to skip the first pull. A host that already has `gft_hst_` uses `graft register --server <url> --token gft_hst_...`.

Enroll and register write `graft.toml` at mode `0600`. The path is `--config`, then `$GRAFT_CONFIG`, then `/etc/graft/graft.toml` as root, then `~/.config/graft/config.toml`. Commands that read config use `--config`, then `$GRAFT_CONFIG`, then `/etc/graft/graft.toml` when that file exists, then `~/.config/graft/config.toml`.

As root, state goes to `/var/lib/graft` and certificates to `/etc/graft/certs`. For any other user, both live under `~/.local/share/graft`, with certificates in `certs/`.

Two ways to keep a host current:

- `graft daemon` holds the SSE connection and polls on `poll_interval` (default `5m`, override with `--interval`). `--no-push` polls only.
- `graft install systemd`, `graft install cron`, `graft install launchd`, and `graft install windows` print a one-shot `graft pull` schedule. `graft install systemd --write` installs the units.

`GET /api/v1/agent/certificates/:id/bundle` sends `If-None-Match` with the fingerprint already applied on disk. `304` leaves the disk and hooks untouched. `200` returns the PEM bundle and a SHA-256 checksum for `certificate`, `chain`, `fullchain`, and `privateKey`. Checksums are verified before any file is written. Locally configured reload commands run after that write. `POST /api/v1/agent/status` reports the result.

`GET /install.sh` (Linux and macOS) and `GET /install.ps1` (Windows) bootstrap a host with `GRAFT_ENROLL_TOKEN`: if `graft` is missing, they detect the platform, download the matching release binary, verify it against `SHA256SUMS`, install it, and run `graft enroll`. `GET /health` returns the server version.

## Deployed files

By default, each certificate is a directory under the local cert dir, named from the common name. `*.example.com` becomes `_wildcard_.example.com`.

```text
/etc/graft/certs/www.example.com/privkey.pem     0600
/etc/graft/certs/www.example.com/cert.pem        0644
/etc/graft/certs/www.example.com/chain.pem       0644
/etc/graft/certs/www.example.com/fullchain.pem   0644
```

The private key is written first. Each file is created as a temporary file in the same directory, `chmod`'d, then renamed into place.

### Local delivery settings

Each `[[certificates]]` entry in `graft.toml` selects a granted certificate by `id`, `domain`, or both, and sets how it lands on this host. Every other key is optional.

| Key | Effect |
| --- | --- |
| `install_path` | Directory for the PEM files, replacing the default one |
| `cert_file`, `key_file`, `chain_file`, `fullchain_file` | Explicit path for an individual file |
| `group` | Group name or GID that may read the private key. The certificate directory becomes `0750` for that group |
| `private_key_mode` | Defaults to `0640` when `group` is set, otherwise `0600` |
| `cert_mode` | Defaults to `0644` |
| `reload_hooks` | Local shell commands run after a new version is written |

```toml
[[certificates]]
domain = "*.example.com"
group = "nginx"
reload_hooks = [ "systemctl reload nginx" ]
```

`reload_timeout` defaults to `60s`. Install paths and reload hooks stored on server grants by earlier versions are no longer delivered; move them into the host's configuration.

### Command-line delivery

`graft pull` also takes these settings as `acme.sh`-style flags:

```bash
graft pull -d "*.example.com" \
  --cert-file /etc/nginx/ssl/example.com/cert.pem \
  --key-file /etc/nginx/ssl/example.com/privkey.pem \
  --fullchain-file /etc/nginx/ssl/example.com/fullchain.pem \
  --group nginx \
  --reload-cmd "systemctl reload nginx"
```

`--chain-file`, `--install-path`, `--key-mode`, and `--cert-mode` cover the remaining settings, and `--reload-cmd` can be repeated. For scheduled pulls, keep the settings in `graft.toml`.

### Standalone and stdin configuration

The server, host token, and agent settings can also come from flags or the environment:

| Flag | Variable | Effect |
| --- | --- | --- |
| `--server <url>` | `GRAFT_SERVER` | Server URL |
| `--token <token>` | `GRAFT_TOKEN` | Persistent `gft_hst_` host token |
| `--token-file <path>` | `GRAFT_TOKEN_FILE` | File containing the host token |
| `--data-dir <dir>` | | Directory for agent state files |
| `--cert-dir <dir>` | | Default directory for certificates |
| `--reload-timeout <duration>` | | Time limit for each reload hook |

```bash
GRAFT_SERVER=https://graft.example.com GRAFT_TOKEN_FILE=/etc/graft/token graft pull
```

`--config -`, or `GRAFT_CONFIG=-`, reads the TOML from stdin for `pull`, `daemon`, `status`, `doctor`, and `config show`:

```bash
graft pull --config - < graft.toml
```

### Web servers

Nginx:

```nginx
ssl_certificate     /etc/graft/certs/www.example.com/fullchain.pem;
ssl_certificate_key /etc/graft/certs/www.example.com/privkey.pem;
```

```toml
[[certificates]]
domain = "www.example.com"
group = "nginx"
reload_hooks = [ "systemctl reload nginx" ]
```

Caddy:

```caddy
www.example.com {
	tls /etc/graft/certs/www.example.com/fullchain.pem /etc/graft/certs/www.example.com/privkey.pem
}
```

```toml
[[certificates]]
domain = "www.example.com"
group = "caddy"
reload_hooks = [ "caddy reload --config /etc/caddy/Caddyfile" ]
```

## Security

| Control | Behavior |
| --- | --- |
| Vault | Private keys, ACME account keys, Local CA keys, and DNS credentials are AES-256-GCM under a 32-byte master key. Stored form is `v1:<iv_b64>:<tag_b64>:<ct_b64>`. |
| Master key | `GRAFT_MASTER_KEY` is 64 hex characters or standard base64 of exactly 32 bytes. If unset, the server writes `<GRAFT_DATA_DIR>/master.key` at mode `0600`. |
| Tokens | `gft_enr_`, `gft_hst_`, and `gft_api_` are stored as SHA-256 hex digests. The plaintext is returned once, at creation. |
| Sessions | Cookie `graft_sid` is hashed the same way. It is `HttpOnly`, `SameSite=Lax`, and lasts 7 days. Passwords are argon2id. |
| RBAC | User roles are `admin`, `operator`, and `viewer`. API token scopes are `admin` and `viewer`. A viewer role or scope can read; other credentials can change state. |
| Login limit | Five failed logins for an identifier lock it for 60 seconds. The counter is in memory in that process. |
| Delivery boundary | Grants authorize host to certificate access only. Paths, permissions, and reload commands come from the host's own configuration. |
| Key isolation | Admin certificate responses include certificate, chain, and fullchain PEM, and omit the private key. DNS credentials come back as a short hint. The private key is decrypted for `GET /api/v1/agent/certificates/:id/bundle` when the host token's host holds a grant for that certificate. |

## Deployment

### Docker

Multi-arch images (`linux/amd64`, `linux/arm64`) are published to GHCR on tagged releases (`ghcr.io/slokelabs/graft`).

```bash
docker run -d --name graft \
  -p 4000:4000 \
  -v graft-data:/data \
  -e GRAFT_PUBLIC_URL=https://graft.example.com \
  ghcr.io/slokelabs/graft:latest
```

To build locally:

```bash
docker build -t graft:local .
```

The container runs as the non-root `bun` user, stores SQLite and the master key in `/data`, serves the built console from `/app/web`, and exposes a `HEALTHCHECK` against `/health`.

### Prebuilt binaries

Tagged releases publish standalone single-file binaries for `graft` (agent CLI) and `graft-server` (with the web console embedded) along with `SHA256SUMS` for:

- `linux-x64`, `linux-x64-musl`, `linux-arm64`, `linux-arm64-musl`
- `darwin-arm64`, `darwin-x64`
- `windows-x64`

To cross-compile locally with Bun:

```bash
bun run release:build                        # all 7 targets into dist/release/
bun run release:build --target linux-x64     # single target
```

### Nix and NixOS

The flake builds `x86_64-linux`, `aarch64-linux`, and `aarch64-darwin`.

| Attribute | Contents |
| --- | --- |
| `.#graft` | Host agent CLI |
| `.#graft-server` | API and embedded web console in one process |
| `.#default` | Both binaries |
| `nixosModules.graft-server` | `services.graft-server` |
| `nixosModules.graft-agent` | `services.graft-agent`, a `graft pull` timer |
| `nixosModules.default` | Both modules |

```bash
nix build                  # ./result/bin/graft and graft-server
nix run .#graft -- --help
nix run .#graft-server
nix profile install .
```

```nix
{
  imports = [ graft.nixosModules.default ];

  services.graft-server = {
    enable = true;
    publicUrl = "https://graft.example.com";
    enableWeb = true; # false sets GRAFT_WEB_DIR=none
    # openFirewall = true;
    environmentFile = "/run/secrets/graft-server.env"; # GRAFT_MASTER_KEY=...
  };
}
```

`services.graft-server` binds `0.0.0.0:4000` and stores data in `/var/lib/graft-server` under a dynamic user. `openFirewall` defaults to false.

#### Host agent

Setting `serverUrl` configures the agent declaratively, much like `security.acme`:

```nix
{
  imports = [ graft.nixosModules.graft-agent ];

  services.graft-agent = {
    enable = true;
    serverUrl = "https://graft.example.com";
    tokenFile = "/etc/graft/token"; # secret, outside the Nix store
    certs."*.example.com" = {
      group = "nginx";
      reloadServices = [ "nginx.service" ];
    };
  };

  services.nginx.virtualHosts."www.example.com" = {
    onlySSL = true;
    sslCertificate = "/etc/graft/certs/_wildcard_.example.com/fullchain.pem";
    sslCertificateKey = "/etc/graft/certs/_wildcard_.example.com/privkey.pem";
  };
}
```

Grant the certificate to the host in the console, then enroll once to create the token file:

```bash
sudo graft enroll --server https://graft.example.com --token gft_enr_... --token-file /etc/graft/token
sudo systemctl start graft-agent
```

Services that read these files can only start once they exist, so complete the first pull before relying on them. agenix or sops-nix can provide `tokenFile` instead. The generated `graft.toml` lives in the Nix store and holds no secrets.

| Option | Default |
| --- | --- |
| `serverUrl` | `null` |
| `tokenFile` | `/etc/graft/token` |
| `dataDir` | `/var/lib/graft` |
| `certDir` | `/etc/graft/certs` |
| `reloadTimeout` | `60s` |
| `certs.<name>` | `domain` (the attribute name unless `id` is set), `id`, `installPath`, `certFile`, `keyFile`, `chainFile`, `fullchainFile`, `group`, `privateKeyMode`, `certMode`, `reloadServices`, `postRun` |

`reloadServices` runs `systemctl try-reload-or-restart` for each unit, after any `postRun` script. Put other binaries used by `postRun` on the agent path with `extraPackages`.

Without `serverUrl`, the agent reads the mutable `configFile` (default `/etc/graft/graft.toml`) written by `graft enroll`.

The agent timer waits 1 minute after boot, then repeats on `interval` (default `5m`) with up to 30 seconds of jitter. It runs only when the token file, or `configFile` without `serverUrl`, exists. The unit is `graft pull`. `graft daemon` is a separate long-running process.

The Nix package serves the console from `share/graft-server/web`. Set `GRAFT_WEB_DIR=none` or `enableWeb = false` to serve the API alone.

Offline `node_modules` hashes live in `develop/lib/node-modules.nix` and have to be updated when `bun.lock` changes.

### From source

Install [Bun](https://bun.sh), then:

```bash
bun install
bun run dev       # API on :4000, Vite on :3000
bun test
bun run build     # contract, acme, cli, and apps/web/dist
```

`bun run typecheck` and `bun run lint` cover the workspace. `bun run dev:server` and `bun run dev:web` start either side alone. Vite proxies `/api`, `/install.sh`, and `/.well-known` to `GRAFT_SERVER_URL`, which defaults to `http://127.0.0.1:4000`.

After `bun run build`, `bun run --cwd apps/server start` serves the API and `apps/web/dist` on port `4000`.

## Environment variables

### Server

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `4000` | Listen port |
| `HOST` | `0.0.0.0` | Bind address |
| `GRAFT_DATA_DIR` | `./data` | Directory for the database and the generated master key |
| `GRAFT_DB_PATH` | `<GRAFT_DATA_DIR>/graft.db` | SQLite path. `:memory:` is accepted |
| `GRAFT_MASTER_KEY` | file `<GRAFT_DATA_DIR>/master.key` | 32-byte key as 64 hex characters or standard base64 |
| `GRAFT_WEB_DIR` | first `index.html` found (or embedded assets) | Console directory. `none`, `false`, `0`, or empty disables it (including embedded assets). Search order: `../share/graft-server/web` and `web` next to the binary, `apps/web/dist`, then embedded assets in compiled releases |
| `GRAFT_ADMIN_USER` | | Bootstrap admin username, applied only when the database has no users |
| `GRAFT_ADMIN_EMAIL` | | Bootstrap admin email. Required together with user and password |
| `GRAFT_ADMIN_PASSWORD` | | Bootstrap admin password |
| `GRAFT_PUBLIC_URL` | | Public base URL, stored in settings at startup |

### CLI

| Variable | Default | Description |
| --- | --- | --- |
| `GRAFT_CONFIG` | | Config file path. Overrides the root and user defaults for reads and writes. `-` reads TOML from stdin |
| `GRAFT_SERVER` | | Server URL, for `graft enroll` and standalone use. Same as `--server` |
| `GRAFT_TOKEN` | | Persistent `gft_hst_` host token. Same as `--token` |
| `GRAFT_TOKEN_FILE` | | File containing the host token. Same as `--token-file` |
| `GRAFT_ENROLL_TOKEN` | | Enrollment token for `graft enroll`. Same as `--token` |

## Workspace

| Path | Package | Role |
| --- | --- | --- |
| `apps/server` | `@graft/server` | Hono server on `bun:sqlite`: admin, agent, and auth routes, renewal scheduler, ACME and Local CA orchestration, SSE hubs, static console |
| `apps/web` | `@graft/web` | Vite and React console. `bun run build` writes `apps/web/dist` |
| `packages/cli` | `@graft/cli` | `graft` agent: enroll, register, pull, daemon, status, doctor, install |
| `packages/acme` | `@graft/acme` | ACME client, DNS-01 providers, HTTP-01 challenge store, Local CA via `@peculiar/x509` |
| `packages/contract` | `@graft/contract` | Zod schemas, token prefixes, and shared certificate and sync helpers |

# Configuration Reference

## Server environment variables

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

The Docker image sets `GRAFT_DATA_DIR=/data` and `GRAFT_WEB_DIR=/app/web`.

## CLI environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `GRAFT_CONFIG` | | Config file path. Overrides the root and user defaults for reads and writes. `-` reads TOML from stdin |
| `GRAFT_SERVER` | | Server URL, for `graft enroll` and standalone use. Same as `--server` |
| `GRAFT_TOKEN` | | Persistent `gft_hst_` host token. Same as `--token` |
| `GRAFT_TOKEN_FILE` | | File containing the host token. Same as `--token-file` |
| `GRAFT_ENROLL_TOKEN` | | Enrollment token for `graft enroll`. Same as `--token` |

On Windows, the default config is `%APPDATA%\graft\config.toml`, and state and certificates default to `%LOCALAPPDATA%\graft\{data,certs}`.

## `graft.toml` reference

Either `token` or `token_file` is required. Use `token_file` when managing `graft.toml` declaratively so no secret is stored in the config file itself.

```toml
# Control plane base URL (required)
server_url = "https://graft.example.com"

# Persistent host token (gft_hst_...). Use either `token` or `token_file`.
# token = "gft_hst_..."
token_file = "/etc/graft/token"

# Optional host metadata written by `graft enroll`
host_id = "hst_01J..."
host_name = "web-01.example.com"

# Agent state directory (defaults to /var/lib/graft as root, ~/.local/share/graft otherwise)
data_dir = "/var/lib/graft"

# Fallback polling interval for `graft daemon` (default: "5m")
poll_interval = "5m"

# Timeout applied to each local reload hook (default: "60s")
reload_timeout = "60s"

[defaults]
# Base directory for certificate folders (defaults to /etc/graft/certs as root)
cert_dir = "/etc/graft/certs"
# Default octal mode for privkey.pem ("0640" when a group is set, otherwise "0600")
private_key_mode = "0600"
# Default octal mode for cert.pem, chain.pem, and fullchain.pem
cert_mode = "0644"
# Optional default group name or GID allowed to read private keys
# group = "ssl-cert"

# Per-certificate local delivery overrides (match by `id`, `domain`, or both)
[[certificates]]
domain = "*.example.com"
group = "nginx"
reload_hooks = [ "systemctl reload nginx" ]

[[certificates]]
# You can match by certificate ID and/or override individual file paths
id = "crt_01J..."
domain = "api.example.org"
install_path = "/etc/nginx/ssl/api.example.org"
# Or specify explicit per-file paths instead of install_path:
# cert_file = "/etc/nginx/ssl/api.example.org/cert.pem"
# key_file = "/etc/nginx/ssl/api.example.org/privkey.pem"
# chain_file = "/etc/nginx/ssl/api.example.org/chain.pem"
# fullchain_file = "/etc/nginx/ssl/api.example.org/fullchain.pem"
group = "nginx"
private_key_mode = "0640"
cert_mode = "0644"
reload_hooks = [
  "nginx -t",
  "systemctl reload nginx",
]
```

## Workspace layout

| Path | Package | Role |
| --- | --- | --- |
| `apps/server` | `@graft/server` | Hono server on `bun:sqlite`: admin, agent, and auth routes, renewal scheduler, ACME and Local CA orchestration, SSE hubs, static console |
| `apps/web` | `@graft/web` | Vite and React console. `bun run build` writes `apps/web/dist` |
| `packages/cli` | `@graft/cli` | `graft` agent: enroll, register, pull, daemon, status, doctor, install |
| `packages/acme` | `@graft/acme` | ACME client, DNS-01 providers, HTTP-01 challenge store, Local CA via `@peculiar/x509` |
| `packages/contract` | `@graft/contract` | Zod schemas, token prefixes, and shared certificate and sync helpers |

---

Back to [README](../README.md) · Previous: [Host Agent & Delivery](agent.md)

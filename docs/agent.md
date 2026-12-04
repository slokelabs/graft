# Host Agent & Delivery

The `graft` CLI enrolls a host, fetches granted certificates over outbound HTTPS, verifies checksums, writes PEM files atomically, and runs locally configured reload hooks.

![Managed hosts and grant sync view in the Graft admin console](assets/hosts.png)

## Enrollment and delivery flow

An enrollment token is single-use, bound to one host, and expires after 15 minutes. Certificate grants are managed on `graft-server`. The host only controls local delivery paths, permissions, and reload hooks. `graft enroll` spends `gft_enr_` and receives a persistent `gft_hst_`.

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

`GET /api/v1/agent/certificates/:id/bundle` sends `If-None-Match` with the fingerprint already applied on disk. `304` leaves the disk and hooks untouched. `200` returns the PEM bundle and a SHA-256 checksum for `certificate`, `chain`, `fullchain`, and `privateKey`. Checksums are verified before any file is written. Locally configured reload commands run after that write. `POST /api/v1/agent/status` reports the result.

`GET /install.sh` (Linux and macOS) and `GET /install.ps1` (Windows) bootstrap a host with `GRAFT_ENROLL_TOKEN`: if `graft` is missing, they detect the platform, download the matching release binary, verify it against `SHA256SUMS`, install it, and run `graft enroll`. `GET /health` returns the server version.

## Enrolling and registering a host

### `graft enroll`

```bash
graft enroll --server https://graft.example.com --token gft_enr_...
```

- `GRAFT_SERVER` and `GRAFT_ENROLL_TOKEN` are accepted in place of `--server` and `--token`.
- `--token-file <path>` writes only the `gft_hst_` host token to that file at mode `0600`, for hosts whose configuration is managed declaratively (see [NixOS](deployment.md#nixos-host-agent-servicesgraft-agent)).
- `--no-pull` skips the initial certificate pull.

### `graft register`

A host that already holds a persistent `gft_hst_` token can write its configuration directly without consuming an enrollment token:

```bash
graft register --server https://graft.example.com --token gft_hst_...
```

### Config and state paths

`graft enroll` and `graft register` write `graft.toml` at mode `0600`.

- **Write precedence**: `--config`, then `$GRAFT_CONFIG`, then `/etc/graft/graft.toml` as root, then `~/.config/graft/config.toml`.
- **Read precedence**: `--config`, then `$GRAFT_CONFIG`, then `/etc/graft/graft.toml` when that file exists, then `~/.config/graft/config.toml`.

Default directories:

- **As root**: state goes to `/var/lib/graft` and certificates to `/etc/graft/certs`.
- **As any other user**: both live under `~/.local/share/graft`, with certificates in `certs/`.
- **On Windows**: config is `%APPDATA%\graft\config.toml`, state is `%LOCALAPPDATA%\graft\data`, and certificates are `%LOCALAPPDATA%\graft\certs`. `graft install windows` defaults its scheduled task to `%ProgramData%\graft\graft.toml`.

## Keeping certificates current

Two ways to keep a host current:

- **Daemon (`graft daemon`)**: holds the outbound SSE connection to `/api/v1/agent/events` for instant push syncs and polls on `poll_interval` (default `5m`, override with `--interval`). Pass `--no-push` to poll only.
- **Scheduled one-shot pulls**: `graft install systemd`, `graft install cron`, `graft install launchd`, and `graft install windows` print a one-shot `graft pull` schedule for the target platform. `graft install systemd --write` installs the unit and timer files directly.

## Deployed files

By default, each certificate is stored in a directory under the local cert dir, named from the common name. Wildcards such as `*.example.com` become `_wildcard_.example.com`.

```text
/etc/graft/certs/www.example.com/privkey.pem     0600
/etc/graft/certs/www.example.com/cert.pem        0644
/etc/graft/certs/www.example.com/chain.pem       0644
/etc/graft/certs/www.example.com/fullchain.pem   0644
```

The private key is written first. Each file is created as a temporary file in the same directory, `chmod`'d, then atomically renamed into place.

## Local delivery settings (`graft.toml`)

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

## Command-line delivery (`graft pull`)

`graft pull` also takes delivery settings as `acme.sh`-style flags:

```bash
graft pull -d "*.example.com" \
  --cert-file /etc/nginx/ssl/example.com/cert.pem \
  --key-file /etc/nginx/ssl/example.com/privkey.pem \
  --fullchain-file /etc/nginx/ssl/example.com/fullchain.pem \
  --group nginx \
  --reload-cmd "systemctl reload nginx"
```

`--chain-file`, `--install-path`, `--key-mode`, and `--cert-mode` cover the remaining settings, and `--reload-cmd` can be repeated. For scheduled pulls, keep the settings in `graft.toml`.

## Standalone and stdin configuration

The server, host token, and agent settings can also come from flags or the environment without a config file:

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

## Web server integration

### Nginx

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

### Caddy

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

---

Back to [README](../README.md) · Next: [Configuration Reference](configuration.md)

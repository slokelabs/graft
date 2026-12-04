# Graft

**Issue TLS certificates in one place. Pull them from everywhere else.**

If you run more than a couple of servers, juggling `certbot` or `acme.sh` across every box gets old fast — especially when you end up scattering Cloudflare or Route 53 API tokens onto machines that have no business holding them.

Graft puts ACME issuance and renewal on one small server (`graft-server`) and lets your hosts pull their own PEM files over outbound HTTPS using the `graft` CLI. No inbound ports on managed hosts, and no remote-execution backdoor from the control plane.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png">
  <img alt="Graft admin console overview" src="docs/assets/overview-light.png">
</picture>

## Why Graft?

- **One place for your DNS keys** — Solve Let's Encrypt, ZeroSSL, custom ACME, or built-in Local CA challenges centrally (Cloudflare, Route 53, AliDNS, Webhook, Manual, or HTTP-01) instead of copying credentials to every host.
- **Strict security boundary** — The server only decides *who can read which certificate*. Every host owns its own file paths, group/permissions, pull schedule, and reload commands. Even if `graft-server` is compromised, it cannot run commands or write arbitrary paths on your hosts.
- **Zero inbound ports** — Hosts only open outbound HTTPS connections (one-shot pulls via `systemd`/`cron`/`launchd`/Task Scheduler, or instant updates over SSE with `graft daemon`).
- **Simple to run anywhere** — One single-file binary with the web console embedded (Linux glibc/musl, macOS, Windows), multi-arch Docker image, or declarative NixOS modules.

## How it works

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

See [Architecture & Security](docs/architecture.md) for the full topology and security model.

## Console Preview

![Graft admin console walkthrough](docs/assets/demo.gif)

<table>
  <tr>
    <td>
      <img alt="Visual X.509 certificate chain inspector and wildcard hostname matcher" src="docs/assets/certificate-detail.png">
      <p align="center"><sub>Visual X.509 chain inspector &amp; live wildcard matcher</sub></p>
    </td>
    <td>
      <img alt="Multi-platform host fleet across Linux, macOS, and Windows" src="docs/assets/hosts.png">
      <p align="center"><sub>Multi-platform host fleet &amp; sync telemetry</sub></p>
    </td>
  </tr>
</table>

## Quick Start

**1. Start the server** (or grab a [standalone binary](docs/deployment.md#prebuilt-binaries)):

```bash
docker run -d --name graft \
  -p 127.0.0.1:4000:4000 \
  -v graft-data:/data \
  -e GRAFT_PUBLIC_URL=https://graft.example.com \
  ghcr.io/slokelabs/graft:latest
```

Replace `GRAFT_PUBLIC_URL` with your real URL, or omit it for local `http://localhost:4000` testing.

**2. Create a certificate & host token** — Open `http://localhost:4000`, finish admin setup, issue a certificate, add a host, and grab its single-use `gft_enr_` enrollment token.

**3. Enroll a host** — Installs `graft` (SHA-256 verified), registers the host, and pulls its certs:

```bash
# Linux & macOS
curl -fsSL https://graft.example.com/install.sh \
  | sudo env GRAFT_ENROLL_TOKEN=gft_enr_... sh
```

```powershell
# Windows (PowerShell)
$env:GRAFT_ENROLL_TOKEN = "gft_enr_..."
irm https://graft.example.com/install.ps1 | iex
```

Need custom paths, group permissions, or `nginx -s reload`? Configure them locally on the host with `graft pull` flags, `graft.toml`, or NixOS — see [Host Agent & Delivery](docs/agent.md).

## Docs

- [Architecture & Security](docs/architecture.md) — How the control plane, SSE, vault encryption, and host trust boundary fit together
- [Deployment](docs/deployment.md) — Docker Compose, reverse proxies, prebuilt binaries, Nix / NixOS modules, and building from source
- [Host Agent & Delivery](docs/agent.md) — `enroll`, `pull`, `daemon`, `acme.sh`-style flags, scheduling, and Nginx/Caddy snippets
- [Configuration Reference](docs/configuration.md) — Environment variables, `graft.toml` options, and workspace layout

## License

Licensed under the [Apache License 2.0](LICENSE).

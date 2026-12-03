# Graft

**Centralized TLS certificate issuance with zero-inbound host delivery.**

Graft issues and renews TLS certificates on one server and delivers the PEM files to hosts over outbound HTTPS. Hosts open the connection; the server solves ACME challenges (Let's Encrypt, ZeroSSL, custom ACME, or an internal Local CA) using DNS-01 (Cloudflare, Route 53, AliDNS, Webhook, Manual) or HTTP-01 (`/.well-known/acme-challenge/`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/overview-light.png">
  <img alt="Graft admin console overview" src="docs/assets/overview-light.png">
</picture>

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

## Features

| Area | Capabilities |
| --- | --- |
| **Issuers & challenges** | Let's Encrypt (prod/staging), ZeroSSL (EAB), Custom ACME, and built-in X.509 Local CA; DNS-01 (Cloudflare, Route 53, AliDNS, Webhook, Manual) and HTTP-01; ECDSA (`P-256`, `P-384`) and RSA (`2048`, `4096`) keys; wildcard and multi-SAN certificates |
| **Automated lifecycle** | Lease-based background renewal scheduler with configurable renewal window and retry backoff, manual force-renew, revocation, and full version history |
| **Zero-inbound host delivery** | Outbound-only `graft` agent with scheduled pulls (`systemd`, `cron`, `launchd`, Windows) and real-time SSE push (`graft daemon`), `If-None-Match` (`304`) conditional pulls, SHA-256 verification, atomic PEM writes, and host-owned paths, permissions, and reload hooks |
| **Admin console** | Single-page console embedded in `graft-server` (zero Node.js runtime): 90-day expiry timeline, visual certificate chain inspector, live SSE updates, host grant & sync tracking, command palette (`⌘K`), light/dark themes, and English/Chinese UI |
| **Security & observability** | AES-256-GCM encrypted vault, SHA-256 hashed prefixed tokens (`gft_enr_`, `gft_hst_`, `gft_api_`), `admin`/`operator`/`viewer` RBAC, login rate limiting, private keys isolated from the Admin API, cursor-paginated audit log, and outbound JSON webhooks |

## Quick Start

### 1. Run `graft-server`

Start the server with Docker (or grab a [prebuilt single-file binary](docs/deployment.md#prebuilt-binaries)):

```bash
docker run -d --name graft \
  -p 4000:4000 \
  -v graft-data:/data \
  -e GRAFT_PUBLIC_URL=https://graft.example.com \
  ghcr.io/slokelabs/graft:latest
```

### 2. Issue a certificate and create a host enrollment token

Open `http://localhost:4000` (or your `GRAFT_PUBLIC_URL`), finish initial admin setup, issue a certificate, add a host, grant that certificate to the host, and generate a single-use `gft_enr_` enrollment token.

### 3. Enroll a host

Run the bootstrap script served by your Graft instance to install `graft` (verified against `SHA256SUMS`), enroll the host, and pull its granted certificates:

```bash
# Linux and macOS
curl -fsSL https://graft.example.com/install.sh \
  | sudo env GRAFT_ENROLL_TOKEN=gft_enr_... sh
```

```powershell
# Windows (PowerShell)
$env:GRAFT_ENROLL_TOKEN = "gft_enr_..."
irm https://graft.example.com/install.ps1 | iex
```

Keep certificates fresh with `graft daemon` (real-time SSE push + polling) or a scheduled pull (`graft install systemd --write`). See [Host Agent & Delivery](docs/agent.md) for local paths, permissions, and reload hooks.

## Architecture

One Bun process listens on one port (default `4000`), serving the admin API, agent API, both SSE hubs, and the embedded web console.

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

### Control plane vs host boundary

| Decided by `graft-server` | Decided by the host |
| --- | --- |
| Issuance, renewal, and revocation | Filesystem paths where PEM files are written |
| Host-to-certificate grants and version pins | File group ownership and permissions |
| Tokens, RBAC, and audit log | Reload commands and pull schedule |

## Documentation

- [Architecture & Security](docs/architecture.md) — Process topology, SSE & webhook lifecycle, trust boundary, and vault/RBAC security model
- [Deployment (Docker, Binaries, NixOS)](docs/deployment.md) — Docker Compose, reverse proxies, prebuilt binaries, NixOS server & agent modules, and building from source
- [Host Agent & Delivery](docs/agent.md) — Enrollment flow, CLI flags, deployed file layout, scheduling, and Nginx/Caddy integration
- [Configuration Reference](docs/configuration.md) — Server & CLI environment variables, annotated `graft.toml`, and workspace layout

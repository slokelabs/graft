# Architecture & Security

Graft separates centralized certificate issuance from host-side file delivery. One `graft-server` process handles ACME challenges, Local CA signing, storage, and access control; lightweight `graft` agents on managed hosts open outbound HTTPS connections to pull only the certificates they are granted.

## Process topology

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

Issuers are Let's Encrypt (production or staging), ZeroSSL (EAB), a custom ACME directory, or an internal X.509 Local CA. DNS-01 providers are Cloudflare, Route 53, AliDNS, an HTTP webhook, and manual TXT records. HTTP-01 responses are served by the central server at `/.well-known/acme-challenge/`.

The console is a Vite SPA built to static files and served by `graft-server`. In development, Vite listens on port `3000` and proxies `/api` to the API.

![Certificate detail and chain inspector in the Graft admin console](assets/certificate-detail.png)

## SSE & webhook lifecycle

Both SSE streams are opened outbound by the client:

- **Admin console**: subscribes to `/api/v1/admin/events` for live UI updates.
- **Host agents**: `graft daemon` subscribes to `/api/v1/agent/events`.

The lease-based background scheduler renews certificates on the server with a configurable renewal window and retry backoff. Issuance, renewal, revocation, and grant changes push a `sync` event to each granted host with an open agent SSE connection.

Webhook notifications are a separate outbound JSON `POST` from the server for the following events:

- `certificate.issued`
- `certificate.renewed`
- `certificate.renew_failed`
- `certificate.expiring`
- `certificate.revoked`
- `host.apply_failed`
- `host.silent`

## Control plane vs host boundary

A server grant answers one question: which host may read which certificate (optionally pinned to a version). Everything about delivery belongs to the host.

| Decided by `graft-server` | Decided by the host |
| --- | --- |
| Issuance, renewal, and revocation | Which paths the PEM files are written to |
| Host-to-certificate grants and version pins | File group and permissions |
| Tokens, RBAC, and audit | Reload commands, and when the host pulls |

The server never sends filesystem paths or shell commands, so access to the console or admin API does not by itself grant command execution or arbitrary file writes on managed hosts. Hosts report the exit code and output of their local reload commands back to the server for observability.

## Security model

| Control | Behavior |
| --- | --- |
| **Vault** | Private keys, ACME account keys, Local CA keys, and DNS credentials are encrypted with AES-256-GCM under a 32-byte master key. Stored form is `v1:<iv_b64>:<tag_b64>:<ct_b64>`. |
| **Master key** | `GRAFT_MASTER_KEY` is 64 hex characters or standard base64 of exactly 32 bytes. If unset, the server writes `<GRAFT_DATA_DIR>/master.key` at mode `0600`. |
| **Tokens** | Prefixed tokens (`gft_enr_` enrollment, `gft_hst_` host, `gft_api_` API) are stored as SHA-256 hex digests. The plaintext is returned once, at creation. |
| **Sessions** | Cookie `graft_sid` is hashed with SHA-256 the same way. It is `HttpOnly`, `SameSite=Lax`, and lasts 7 days. Passwords are hashed with argon2id. |
| **RBAC** | User roles are `admin`, `operator`, and `viewer`. API token scopes are `admin` and `viewer`. A `viewer` role or scope can read; other credentials can change state. |
| **Login limit** | Five failed logins for an identifier lock it for 60 seconds. The counter is kept in memory in that process. |
| **Delivery boundary** | Grants authorize host-to-certificate access only. Paths, permissions, and reload commands come from the host's own configuration, preventing server-side compromise from becoming remote code execution on hosts. |
| **Key isolation** | Admin certificate responses include certificate, chain, and fullchain PEM, and omit the private key. DNS credentials come back as a short hint. The private key is decrypted only for `GET /api/v1/agent/certificates/:id/bundle` when the host token's host holds a grant for that certificate. |

---

Back to [README](../README.md) · Next: [Deployment](deployment.md)

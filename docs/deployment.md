# Deployment

Graft ships as a multi-arch container image, standalone single-file binaries for 7 platforms, and a Nix flake with NixOS modules for both the control plane and host agents.

## Docker

Multi-arch images (`linux/amd64`, `linux/arm64`) are published to GHCR on tagged releases (`ghcr.io/slokelabs/graft`).

```bash
docker run -d --name graft \
  -p 127.0.0.1:4000:4000 \
  -v graft-data:/data \
  -e GRAFT_PUBLIC_URL=https://graft.example.com \
  ghcr.io/slokelabs/graft:latest
```

The container runs as the non-root `bun` user, stores SQLite and the master key in `/data`, serves the built console from `/app/web`, and exposes a `HEALTHCHECK` against `/health`.

### Docker Compose

```yaml
services:
  graft:
    image: ghcr.io/slokelabs/graft:latest
    container_name: graft
    restart: unless-stopped
    ports:
      - '127.0.0.1:4000:4000'
    environment:
      GRAFT_PUBLIC_URL: https://graft.example.com
      # Optional: supply an explicit 32-byte key (64 hex chars or base64)
      # GRAFT_MASTER_KEY: ""
    volumes:
      - graft-data:/data

volumes:
  graft-data:
```

To build the image locally:

```bash
docker build -t graft:local .
```

### Reverse proxy

Terminate TLS in front of `graft-server` and forward traffic to port `4000`. Disable response buffering on SSE endpoints so admin and agent push events stream immediately. Let's Encrypt HTTP-01 always connects on port 80, so proxy `/.well-known/acme-challenge/` there and redirect every other path to HTTPS.

Nginx example:

```nginx
server {
    listen 80;
    server_name graft.example.com;

    location /.well-known/acme-challenge/ {
        proxy_pass http://127.0.0.1:4000;
    }

    location / {
        return 301 https://$host$request_uri;
    }
}

server {
    listen 443 ssl http2;
    server_name graft.example.com;

    location / {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location ~ ^/api/v1/(admin|agent)/events$ {
        proxy_pass http://127.0.0.1:4000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 1h;
    }
}
```

Caddy example:

```caddy
graft.example.com {
	reverse_proxy 127.0.0.1:4000 {
		flush_interval -1
	}
}
```

## Prebuilt binaries

Tagged releases publish standalone single-file binaries for `graft` (agent CLI) and `graft-server` (with the web console embedded) along with `SHA256SUMS` for:

- `linux-x64`, `linux-x64-musl`, `linux-arm64`, `linux-arm64-musl`
- `darwin-arm64`, `darwin-x64`
- `windows-x64`

To cross-compile locally with Bun:

```bash
bun run release:build                        # all 7 targets into dist/release/
bun run release:build --target linux-x64     # single target
```

## Nix and NixOS

The flake builds `x86_64-linux`, `aarch64-linux`, and `aarch64-darwin`.

| Attribute | Contents |
| --- | --- |
| `.#graft` | Host agent CLI |
| `.#graft-server` | API and embedded web console in one process |
| `.#default` | Both binaries |
| `nixosModules.graft-server` | `services.graft-server` |
| `nixosModules.graft-agent` | `services.graft-agent`, a `graft pull` timer |
| `nixosModules.default` | Both modules |

Build or run directly from the flake:

```bash
nix build                  # ./result/bin/graft and graft-server
nix run .#graft -- --help
nix run .#graft-server
nix profile install .
```

### NixOS server (`services.graft-server`)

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

`services.graft-server` binds `0.0.0.0:4000` and stores data in `/var/lib/graft-server` under a dynamic user. `openFirewall` defaults to `false`.

The Nix package serves the console from `share/graft-server/web`. Set `GRAFT_WEB_DIR=none` or `enableWeb = false` to serve the API alone.

### NixOS host agent (`services.graft-agent`)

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

Services that read these files can only start once they exist, so complete the first pull before relying on them. `agenix` or `sops-nix` can provide `tokenFile` instead. The generated `graft.toml` lives in the Nix store and holds no secrets.

| Option | Default |
| --- | --- |
| `serverUrl` | `null` |
| `tokenFile` | `/etc/graft/token` |
| `dataDir` | `/var/lib/graft` |
| `certDir` | `/etc/graft/certs` |
| `reloadTimeout` | `60s` |
| `certs.<name>` | `domain` (the attribute name unless `id` is set), `id`, `installPath`, `certFile`, `keyFile`, `chainFile`, `fullchainFile`, `group`, `privateKeyMode`, `certMode`, `reloadServices`, `postRun` |

`reloadServices` runs `systemctl --no-block try-reload-or-restart` for each unit, after any `postRun` script. Put other binaries used by `postRun` on the agent path with `extraPackages`.

Without `serverUrl`, the agent reads the mutable `configFile` (default `/etc/graft/graft.toml`) written by `graft enroll`.

The agent timer waits 1 minute after boot, then repeats on `interval` (default `5m`) with up to 30 seconds of jitter. It runs only when the token file, or `configFile` without `serverUrl`, exists. The unit runs `graft pull`; `graft daemon` is a separate long-running process.

Offline `node_modules` hashes live in `develop/lib/node-modules.nix` and have to be updated when `bun.lock` changes.

## Building from source

Install [Bun](https://bun.sh), then:

```bash
bun install
bun run dev       # API on :4000, Vite on :3000
bun test
bun run build     # contract, acme, cli, and apps/web/dist
```

`bun run typecheck` and `bun run lint` cover the workspace. `bun run dev:server` and `bun run dev:web` start either side alone. Vite proxies `/api`, `/install.sh`, and `/.well-known` to `GRAFT_SERVER_URL`, which defaults to `http://127.0.0.1:4000`.

After `bun run build`, `bun run --cwd apps/server start` serves the API and `apps/web/dist` on port `4000`.

---

Back to [README](../README.md) · Next: [Host Agent & Delivery](agent.md)

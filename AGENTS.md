# AGENTS.md

Guidance for AI coding agents working in `slokelabs/graft`.

## Core security boundary (non-negotiable)

Graft enforces a strict separation between the control plane and managed hosts:

- **`graft-server` decides**: issuance, renewal, revocation, host-to-certificate grants, version pins, tokens, RBAC, and audit logs.
- **Each host decides**: filesystem paths, group ownership, file permissions, reload commands, and pull schedules.

Never add server-pushed filesystem paths (`installPath`) or shell commands (`reloadHooks`) to the contract, database, API, or web UI. Compromising `graft-server` must never grant arbitrary file writes or remote command execution on managed hosts. Hosts may only report reload hook telemetry (exit code / output) back to the server.

## Workspace layout

| Path | Responsibility |
| --- | --- |
| `packages/contract` | Shared Zod schemas, token prefixes (`gft_enr_`, `gft_hst_`, `gft_api_`), SAN/domain helpers |
| `packages/acme` | ACME client, DNS-01 providers, HTTP-01 store, Local CA (`@peculiar/x509`) |
| `packages/cli` | Cross-platform `graft` host agent CLI (`enroll`, `register`, `pull`, `daemon`, `status`, `doctor`, `install`) |
| `apps/server` | `graft-server` Hono API on `bun:sqlite`, AES-256-GCM vault, renewal scheduler, SSE hubs, embedded web UI |
| `apps/web` | Vite + React admin console (`apps/web/messages/{en,zh}.json`) |
| `develop/` | Nix flake packages, NixOS `graft-server`/`graft-agent` modules, dev shell, pre-commit hooks |
| `scripts/` | Cross-platform standalone release builder (`scripts/build-release.ts`) |

## Verification commands

Run these before committing or opening a pull request:

```bash
bun run typecheck
bun run lint
bun run test
bun run build
```

When touching `flake.nix`, `flake.lock`, `develop/**`, or `bun.lock`, also verify with Nix (register new files with `git add -N` first so Nix flakes can see them):

```bash
nix flake check
nix build --no-link .#default
```

## Repo invariants & gotchas

- **Translations**: keep `apps/web/messages/en.json` and `apps/web/messages/zh.json` strictly in sync whenever UI strings change.
- **Nix `node_modules` FOD**: `develop/lib/node-modules.nix` prunes `.cache` and `.bin` for deterministic hashes across machines. If you modify `bun.lock`, refresh all three target hashes (`x86_64-linux`, `aarch64-linux`, `aarch64-darwin`).
- **Cross-platform runtime**:
  - Guard POSIX `chmod`/`chown` calls on `win32`; use `readFileSync(0, 'utf8')` (stripping BOM) instead of `Bun.stdin.text()` when reading stdin in compiled CLI binaries so Windows PowerShell pipes do not exit early.
  - Keep `idleTimeout: 0` and graceful `SIGTERM`/`SIGINT` shutdown in `apps/server/src/index.ts`.
  - Keep `/install.sh` POSIX `sh`-compatible (Debian `dash`, Alpine BusyBox `ash`, macOS) and `/install.ps1` compatible with PowerShell 5.1+.
- **Test & doc fixtures**: use only RFC 2606 domains (`example.com`, `example.org`, `example.net`, `.test`) and RFC 5737 documentation IPs (`192.0.2.0/24`, `198.51.100.0/24`, `203.0.113.0/24`). Never commit real domains, personal emails, or secrets.

## Git & PR workflow

- **Read before submitting**: before committing or opening a PR, read `CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE.md` and satisfy every applicable check in the PR template.
- **Branch & PR only**: always create a feature branch and open a pull request into `main`. Do not push directly to `main`.
- **Commits & hooks**: use Conventional Commits (`feat:`, `fix:`, `docs:`, `ci:`, `refactor:`, `test:`) and never skip pre-commit hooks (`--no-verify`).

# Contributing to Graft

Contributions are welcome — bug fixes, new DNS providers, docs, and improvements big or small.

## Local development

Install [Bun](https://bun.sh) (or run `nix develop` if you use Nix), then start the server and web console:

```bash
bun install
bun run dev
```

- API server: `http://127.0.0.1:4000`
- Web console (Vite): `http://127.0.0.1:3000`
- Run the CLI from source: `bun run cli -- <args>`

## Before opening a PR

```bash
bun run typecheck
bun run lint
bun run test
```

A few quick notes:

- **Security boundary**: `graft-server` only authorizes certificate grants — it must never push filesystem paths or shell commands to managed hosts.
- **UI translations**: if you change text in `apps/web`, update both `apps/web/messages/en.json` and `apps/web/messages/zh.json`.
- **Nix dependencies**: if you change `bun.lock`, refresh the hashes in `develop/lib/node-modules.nix` (or let us help in the PR).
- **Test domains**: use `example.com` / `example.org` in tests and docs.

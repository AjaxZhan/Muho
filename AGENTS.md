# Muho Repository Guide (`AGENTS.md`)

- **Current Release Target**: `v1.0`
- **Canonical Vocabulary**: Read [GLOSSARY.md](./GLOSSARY.md) before introducing or renaming domain terms.
- **Documentation Hub**: Start at [docs/README.md](./docs/README.md).

## Code ↔ Design Map

Before editing a subsystem, read its corresponding `v1.0` architecture document:

| Path | Required Design Spec |
| :--- | :--- |
| `packages/shared/` | [docs/architecture/01-domain-and-data.md](./docs/architecture/01-domain-and-data.md) |
| `packages/hc-client/` | [docs/architecture/02-hc-bridge-and-reconcile.md](./docs/architecture/02-hc-bridge-and-reconcile.md) |
| `packages/core/` (comm, delivery & tunnel) | [docs/architecture/03-comm-mcp-and-tunnel.md](./docs/architecture/03-comm-mcp-and-tunnel.md) |
| `packages/cli/` (unified `muho` CLI & thin client) | [docs/architecture/07-cli-spec.md](./docs/architecture/07-cli-spec.md) |
| `packages/core/` (harnesses & skill sync) | [docs/architecture/04-harness-and-muho-skill.md](./docs/architecture/04-harness-and-muho-skill.md) |
| `packages/core/` (shared & kanban) | [docs/architecture/05-shared-and-kanban.md](./docs/architecture/05-shared-and-kanban.md) |
| `apps/web/` & daemon HTTP/WS | [docs/architecture/06-web-api-and-security.md](./docs/architecture/06-web-api-and-security.md) |

## Architectural Guardrails

- **Respect ADRs**: Never re-introduce ACP, FUSE mounts, `CODEX_HOME` overrides, single-file `tasks.yaml`, or a v1.0 built-in MCP server without writing a superseding ADR in `docs/adr/`.
- **Keep Living Docs Synced**: When changing schemas, RPC contracts, or `muho` CLI/REST endpoints, update the matching file in `docs/architecture/` in the same change.
- **Commit Every Completed Task**: After finishing and verifying (typecheck/build/tests) any feature, refactor, or bug fix, immediately create a clean, atomic git commit using Conventional Commits (`feat(...)`, `fix(...)`, `refactor(...)`, `docs(...)`). Never leave completed work uncommitted across tasks.

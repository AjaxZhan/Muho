# Muho Repository Guide (`AGENTS.md`)

- **Current Release Target**: `v1.1+`
- **Canonical Vocabulary**: Read [docs/GLOSSARY.md](./docs/GLOSSARY.md) before introducing or renaming domain terms.
- **Engineering Lessons & Guardrails**: **MUST READ** [docs/LESSONS_LEARNED.md](./docs/LESSONS_LEARNED.md) before modifying frontend state, Desktop/Tauri proxy & packaging, disk/credential/symlink writes, or CI/release workflows.
- **Documentation Hub**: Start at [docs/README.md](./docs/README.md).
- **Working Documents**: Keep interim research, drafts, and their diagrams together in the Git-ignored `docs/local/` directory.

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
- **Keep Skill, Protocol & CLI `--help` Synced**: Whenever adding, renaming, or changing `muho` CLI commands, flags, enum values, or Node/Operator permission boundaries, ALWAYS audit and update `GLOBAL_MUHO_SKILL_MD` & `GLOBAL_AGENTS_MD` in `packages/core/src/storage/mission-store.ts`, the mode-aware & per-subcommand `--help` text in `packages/cli/src/runner.ts`, and `docs/architecture/07-cli-spec.md` in the same commit so agent instructions never lag behind the CLI.
- **Respect Engineering Lessons & Prevent Regressions**: Before editing `apps/web/`, `apps/desktop/`, disk/config writers, or `.github/workflows/`, review [docs/LESSONS_LEARNED.md](./docs/LESSONS_LEARNED.md). Never disable `noUncheckedIndexedAccess` in `apps/web/tsconfig.app.json`, never create symlinks pointing into `Muho.app`, never wipe configs on parse/RPC errors, and always keep empty-state SSR smoke tests (`apps/web/src/emptyStateRender.test.tsx`) passing via `bun run test`.
- **Commit Every Completed Task**: After finishing and verifying (`bun run typecheck`, `bun run test`, `bun run build`, and `cargo test` when touching `apps/desktop/`) any feature, refactor, or bug fix, immediately create a clean, atomic git commit using Conventional Commits (`feat(...)`, `fix(...)`, `refactor(...)`, `docs(...)`). Never leave completed work uncommitted across tasks.

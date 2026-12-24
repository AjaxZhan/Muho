<!-- Please select dev as the base branch for contributions. The repository owner handles releases from main. -->

## Summary

<!-- What does this change do, and why? -->

Closes #

## Type of change

- [ ] Bug fix
- [ ] New feature
- [ ] New or changed harness adapter (`codex`, `claude`, `opencode`, `kimi`, `agy`, `pi`)
- [ ] Contract change (`mission.yaml`, SQLite schema, REST/WS API, or CLI flags)
- [ ] Documentation or website (`docs/`, `apps/site/`)
- [ ] Refactor, tooling, or CI

## How it was tested

<!-- Commands you ran and what you checked by hand (e.g., Desktop, Web Workbench, remote SSH machine). -->

## Checklist

- [ ] `bun run typecheck`, `bun run test`, and `bun run build` pass locally (with `noUncheckedIndexedAccess` intact).
- [ ] `bun run lint` passes (if touching `packages/`).
- [ ] `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` passes (if touching `apps/desktop/`).
- [ ] Behavioral tests cover new functionality and meaningful failure or empty-state cases.
- [ ] Changes respect existing ADRs and [docs/LESSONS_LEARNED.md](./docs/LESSONS_LEARNED.md) (atomic writes, no `CODEX_HOME` override, no symlinks into `Muho.app`, Tauri ACL updated for new IPC commands).
- [ ] No live credentials, tokens, or raw private logs are included.
- [ ] Docs, `GLOBAL_MUHO_SKILL_MD`, and `muho --help` are updated where behavior or CLI contracts changed.

## Contract and compatibility impact

<!-- Only for schema, CLI, or boundary changes: describe backward-compatibility impact and link any updated spec in `docs/architecture/` or ADR in `docs/adr/`. -->

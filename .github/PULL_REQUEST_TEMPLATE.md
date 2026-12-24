## Summary

<!-- Briefly describe what this PR changes and why. -->

## Linked Issue / ADR

<!-- e.g., Closes #123, Implements ADR-0015 -->

## Verification Checklist

- [ ] `bun run typecheck` passes (with `noUncheckedIndexedAccess` intact in `apps/web/tsconfig.app.json`)
- [ ] `bun run test` passes (including `apps/web/src/emptyStateRender.test.tsx`)
- [ ] `bun run build` passes
- [ ] `bun run lint` passes (if touching `packages/`)
- [ ] `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml` passes (if touching `apps/desktop/`)
- [ ] `cargo test` / `cargo clippy` & `flutter analyze && flutter test` pass (if touching `crates/muho-client-core/` or `apps/mobile/`)

## Guardrails & Documentation Sync

- [ ] Checked [AGENTS.md](https://github.com/AjaxZhan/muho/blob/main/AGENTS.md) and [docs/LESSONS_LEARNED.md](https://github.com/AjaxZhan/muho/blob/main/docs/LESSONS_LEARNED.md) for affected subsystems (atomic writes, no symlinks into `Muho.app`, Tauri ACL `muho-commands.toml` for new IPC commands, empty-state safety)
- [ ] Updated matching living spec in `docs/architecture/` (if changing schemas, REST/WS contracts, or CLI commands)
- [ ] Synced `GLOBAL_MUHO_SKILL_MD`, `GLOBAL_AGENTS_MD`, and `muho --help` (if changing CLI flags, commands, enums, or Node/Operator permission boundaries)

# Contributing to Muho

Thank you for your interest in contributing to **Muho**! Whether you are fixing a bug, improving documentation, adding a harness adapter, or proposing an architecture change, this guide will help you get set up and ship changes cleanly.

Before starting, please review our [Code of Conduct](./CODE_OF_CONDUCT.md) and these three repository references:

- **[AGENTS.md](./AGENTS.md)** — Subsystem-to-design-doc map, architectural guardrails, and doc/skill sync rules.
- **[docs/GLOSSARY.md](./docs/GLOSSARY.md)** — Canonical domain terminology (`Mission`, `Node`, `Muho Server`, `Execution Machine`, `SuperAgent`, `Live Attention`, etc.).
- **[docs/LESSONS_LEARNED.md](./docs/LESSONS_LEARNED.md)** — Hard-won engineering guardrails covering frontend empty states, Desktop/Tauri ACLs, atomic disk writes, and CI caching.

## Prerequisites

| Component | Required Tools |
| :--- | :--- |
| **Core, CLI & Web Workbench** | [Bun](https://bun.sh/) `1.4+` |
| **Live Agent / Terminal Runtime** | [Herdr Core](https://herdr.dev/core/) (`hc`) on the Server host, plus any coding CLI you want to test (`codex`, `claude`, `opencode`, `kimi`, `agy`, `pi`) |
| **Muho Desktop (`apps/desktop`)** | Rust (`rustup`, stable toolchain) + Cargo; on Linux also `webkit2gtk-4.1`, `gtk-3`, `ayatana-appindicator3`, `librsvg`, `libssl`, `lld` (see [`.github/workflows/ci.yml`](./.github/workflows/ci.yml)) |
| **Muho Mobile Beta (`apps/mobile`, `crates/muho-client-core`)** | Rust (stable + `clippy`) and Flutter (stable, Dart SDK `>=3.5.0`) |

## Monorepo Layout

```text
muho/
├── apps/
│   ├── web/                  # React + Vite Web Workbench
│   ├── desktop/              # Tauri v2 desktop app (LoopbackProxy, SSH tunnels, bundled sidecar)
│   ├── mobile/               # Flutter mobile companion app (Beta, FFI via flutter_rust_bridge)
│   └── site/                 # Project website & user documentation
├── crates/
│   └── muho-client-core/     # Shared Rust client core (Direct + russh SSH tunnel)
├── packages/
│   ├── shared/               # Domain types, schemas, and protocol contracts
│   ├── hc-client/            # Framed JSON-RPC + credit flow-control client for hc-core
│   ├── core/                 # Muho Server engine (SQLite WAL, delivery, reconcile, harnesses, Kanban, SuperAgent, files, tunnels)
│   └── cli/                  # Unified `muho` CLI (Operator & Node modes + remote Thin Client)
├── docs/
│   ├── architecture/         # Living subsystem specifications (00–07)
│   ├── adr/                  # Immutable Architecture Decision Records
│   ├── GLOSSARY.md           # Canonical vocabulary
│   └── LESSONS_LEARNED.md    # Regression guardrails
└── scripts/                  # Installer and release automation
```

Before modifying a subsystem, read its matching architecture spec in [`docs/README.md`](./docs/README.md) (also mapped in [`AGENTS.md`](./AGENTS.md)).

## Local Development

Clone the repository and install workspace dependencies:

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
```

### Web Workbench (Demo & Live Server)

```sh
# Start Vite dev server (loads the sample cross-machine demo Mission if no local Server is running)
bun run dev:web

# In a second terminal, run a live Muho Server from source
bun run packages/cli/src/bin.ts serve
```

Open the URL printed by Vite and, for live sessions, enter the one-time login code printed by `muho serve`.

### Muho Desktop (Tauri v2)

```sh
bun run dev:desktop
```

### Muho Mobile (Beta)

```sh
# Shared Rust client core & FFI crate
cargo test --manifest-path crates/muho-client-core/Cargo.toml
cargo test --manifest-path apps/mobile/rust/Cargo.toml

# Flutter app
cd apps/mobile
flutter pub get
flutter analyze
flutter test
```

## Verification Gates

Run all relevant checks before opening a pull request. CI enforces these gates on every PR:

```sh
# Typecheck packages and apps/web (strictly enforces noUncheckedIndexedAccess)
bun run typecheck

# Run all TypeScript unit tests + apps/web empty-state SSR smoke tests
bun run test

# Build the Web Workbench
bun run build

# Lint & format check (Biome, covering packages/)
bun run lint
```

When touching **Muho Desktop** (`apps/desktop/`), also run:

```sh
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

When touching **Mobile / Shared Rust Core** (`crates/muho-client-core/` or `apps/mobile/`), also run:

```sh
cargo test --manifest-path crates/muho-client-core/Cargo.toml
cargo clippy --manifest-path crates/muho-client-core/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path apps/mobile/rust/Cargo.toml
cargo clippy --manifest-path apps/mobile/rust/Cargo.toml --all-targets -- -D warnings
(cd apps/mobile && flutter analyze && flutter test)
```

### Formatting & Linting

Muho uses [Biome](https://biomejs.dev/) (`biome.json`) for TypeScript packages (`2`-space indentation, single quotes, semicolons, `100`-char line width):

```sh
bun run lint       # Check packages/
bun run lint:fix   # Auto-fix safe lint & formatting issues
bun run format     # Format packages/
```

## Engineering & Documentation Guardrails

Please keep these invariants intact:

1. **Respect ADRs**: Do not re-introduce ACP, FUSE mounts, `CODEX_HOME` overrides, single-file `tasks.yaml`, or a built-in MCP server without an accepted superseding ADR in `docs/adr/`.
2. **Keep Living Specs, Skills & `--help` Synced**: When changing schemas, REST/WS endpoints, or `muho` CLI commands/flags/permissions, update in the same PR:
   - the matching spec in `docs/architecture/` (including `07-cli-spec.md`),
   - `GLOBAL_MUHO_SKILL_MD` and `GLOBAL_AGENTS_MD` in `packages/core/src/storage/mission-store.ts`,
   - mode-aware and per-subcommand `--help` output in `packages/cli/src/runner.ts`.
3. **Never Break Empty States**: Keep `"noUncheckedIndexedAccess": true` enabled in `apps/web/tsconfig.app.json` and cover new top-level views/modals/tabs in `apps/web/src/emptyStateRender.test.tsx`.
4. **Safe Disk Writes & Tauri ACLs**: Always use atomic temp-file + `chmod` + `rename` writes (never write through symlinks or create symlinks into `Muho.app`), never wipe config/credential files on transient parse/RPC errors, and register every new `#[tauri::command]` in `apps/desktop/src-tauri/permissions/muho-commands.toml`.

## Commit & Pull Request Guidelines

- Use **[Conventional Commits](https://www.conventionalcommits.org/)**:
  - `feat(scope): ...` — new user-facing capability
  - `fix(scope): ...` — bug fix
  - `refactor(scope): ...` — code restructuring without behavior change
  - `perf(scope): ...` — performance improvement
  - `docs(scope): ...` — documentation updates
  - `test(scope): ...` — test additions or fixes
  - `ci(scope): ...` / `chore(scope): ...` — build, CI, or maintenance tasks
- Keep PRs focused and atomic. Large architectural proposals should start with an issue or a draft ADR in `docs/adr/`.
- Fill out the [Pull Request Template](./.github/PULL_REQUEST_TEMPLATE.md) and confirm all applicable verification checks pass.

## Need Help or Found a Security Issue?

- **Questions & Bugs**: Open a [GitHub Issue](https://github.com/AjaxZhan/muho/issues) using the appropriate template.
- **Security Vulnerabilities**: Do **not** open a public issue. Follow our private disclosure process in [SECURITY.md](./SECURITY.md).

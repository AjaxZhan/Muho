# Contributing to Muho

Thanks for wanting to help build Muho. Bug fixes, docs improvements, new harness adapters, and workflow ideas are all welcome.

Before diving into a subsystem, skim [AGENTS.md](./AGENTS.md) (code-to-design map), [docs/GLOSSARY.md](./docs/GLOSSARY.md) (domain terms), and [docs/LESSONS_LEARNED.md](./docs/LESSONS_LEARNED.md) (hard-won guardrails).

## Setup

You need [Bun](https://bun.sh/) `1.4+`. To test live sessions, install [Herdr Core](https://herdr.dev/core/) (`hc`) and at least one coding CLI. For Desktop work, install Rust (`rustup`).

```sh
git clone https://github.com/AjaxZhan/muho.git
cd muho
bun install
```

Run the Web Workbench (falls back to a multi-machine demo Mission if no Server is running):

```sh
bun run dev:web
```

To connect to a live Server from source, start it in a second terminal:

```sh
bun run packages/cli/src/bin.ts serve
```

Other handy scripts:

- `bun run dev:desktop` — launch Muho Desktop (Tauri v2)
- `bun run dev:site` — preview the website & docs portal locally

## Before Opening a PR

Create your topic branch from `dev` and choose **dev** as the base of your pull request (`gh pr create --base dev`). The repository owner reviews and merges contributions, promotes changes to `main`, and publishes releases.

```sh
bun run typecheck
bun run test
bun run build
bun run lint
```

If you changed `apps/desktop/`, also run `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`.
If you changed `crates/muho-client-core/` or `apps/mobile/`, run `cargo test` and `flutter analyze && flutter test`.

## A Few Ground Rules

- **Respect existing ADRs**: don't re-introduce ACP, FUSE mounts, `CODEX_HOME` overrides, single-file `tasks.yaml`, or an embedded MCP server without an accepted superseding ADR in `docs/adr/`.
- **Keep CLI, skills, and docs in sync**: if you change `muho` commands, flags, or schemas, update `packages/cli/src/runner.ts` (`--help`), `packages/core/src/storage/mission-store.ts`, and the matching spec in `docs/architecture/`.
- **Keep empty states safe**: never disable `noUncheckedIndexedAccess` in `apps/web/tsconfig.app.json`, and keep `apps/web/src/emptyStateRender.test.tsx` passing.
- **Write safely to disk**: use atomic temp-file + `rename` writes, never wipe configs on transient parse/RPC errors, and register new Tauri commands in `apps/desktop/src-tauri/permissions/muho-commands.toml`.
- **Use Conventional Commits** (`feat(...)`, `fix(...)`, `docs(...)`, `refactor(...)`) and keep PRs focused.

For security issues, please report privately via [SECURITY.md](./SECURITY.md) instead of opening a public issue.

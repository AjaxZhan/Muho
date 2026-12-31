# Supported CLIs

Muho runs eight coding CLIs plus **Pure Terminal Nodes** natively through your existing local and remote logins—no wrapper protocol, no rewritten agent loops.

> [!IMPORTANT]
> **Default No-Approval Mode**: Managed coding CLIs launch without interactive confirmation prompts (`--yolo`, `--dangerously-skip-permissions`, `--auto`, etc.) so multi-agent runs don't stall. Start with trusted repos, or restrict a node via `approval_policy`, `permission_mode`, `sandbox`, or `mode: plan` in `node.agent.config`.

## Compatibility Matrix

| Harness (`--client`) | Default No-Approval | Native Resume | Rule Injection | Skill Path(s) |
| :--- | :--- | :--- | :--- | :--- |
| **`codex`** (`0.175+`) | `--yolo` | `codex <flags> resume <id>` | `-c developer_instructions=...` | `~/.agents/skills/<id>` |
| **`claude`** (`2.1+`) | `--dangerously-skip-permissions` | `claude --resume <id>` | `--append-system-prompt` | `~/.agents/skills/<id>`, `~/.claude/skills/<id>` |
| **`opencode`** | `OPENCODE_PERMISSION='{"*":"allow"}'` | `opencode --session <id>` | `OPENCODE_CONFIG_CONTENT` | `~/.agents/skills/<id>`, `~/.config/opencode/skills/<id>` |
| **`kimi`** (`2.9+`) | `--auto` | `kimi --session <id>` | `SessionStart` hook | `~/.agents/skills/<id>`, `~/.kimi-code/skills/<id>` |
| **`agy`** (`1.5+`) | `--dangerously-skip-permissions` | `agy --conversation <id>` | `SessionStart` hook | `~/.agents/skills/<id>`, `~/.gemini/config/skills/<id>` |
| **`pi`** (`pi-coding-agent`) | Native default | `pi --session <id_or_path>` | `--append-system-prompt` | `~/.agents/skills/<id>`, `~/.pi/agent/skills/<id>` |
| **`omp`** (`oh-my-pi`) | `--yolo` | `omp --session <id_or_path>` | `--append-system-prompt` | `~/.agents/skills/<id>`, `~/.omp/agent/skills/<id>` |
| **`mcode`** (`MiniMax Code`) | `PermissionRequest` hook (`ordinary_only`) | `mcode --session <id>` | `--append-system-prompt-file` | `~/.agents/skills/<id>`, `~/.minimax/skills/<id>` |
| **Pure Terminal** (`none`) | N/A (`agent: null`) | Re-runs persisted `--cmd` | None | N/A |

Full launch flags and hook contracts: [`04-harness-and-muho-skill.md`](../../architecture/04-harness-and-muho-skill.md).

## Non-Destructive Integration

- **Never overrides `CODEX_HOME`**: Uses your normal `~/.codex` profile and merges gated hooks without touching your own hooks.
- **Scoped workspace trust & gated first delivery**: Managed launches pre-trust only the node's actual workspace (via `-c projects=...` on Codex and merged `--settings` on AGY—never overwriting your disk config or overriding explicit denials), confirm known first-run workspace trust menus for Claude, Kimi, and Pi (session-only on Pi; strict repo/worktree validation on Claude and Kimi), and wait until the input prompt is ready before delivering the first message. Unknown dialogs or permission warnings are always left to you.
- **Env-gated hooks & anti-bypass**: Managed hooks check `MUHO_NODE_TOKEN` (instant no-op outside Muho), while `PreToolUse` hooks block raw `hc` writes (`send`, `run`, `keys`, `interrupt`, `kill`) and Server credential reads (`daemon.json`, `auth.json`, `feishu.json`).
- **Login shell & safe Skill symlinks**: Nodes source `~/.zshrc` / `~/.bashrc` for proxies, API keys, and `PATH`, prepend `~/.muho/bin`, and symlink `~/.muho/skills/<id>/` without overwriting unmanaged local folders.

## Native Resume, Models & Upgrades

Every Agent Node binds 1:1 to a native session ID. Restoring on the same machine and CLI uses native resume; moving across machines or switching CLIs falls back to **Context-Bootstrap** from the mirrored `sessions/<session_id>.jsonl` transcript. Detached idle `codex`, `agy`, and `claude` nodes are also released after 2 hours of inactivity (**Sleeping**) and natively resumed on demand when opened or messaged.

Register reusable model presets in `$MUHO_HOME/models.yaml` (inheriting your provider logins) and check or upgrade local CLI binaries anytime from **Settings → System** (corner update banners notify you only about Muho releases):

```sh
muho models ls
muho models add fast-codex --client codex --model gpt-5.4 --effort low --desc "Quick read-only checks"
```

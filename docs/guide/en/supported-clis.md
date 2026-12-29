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
- **Env-gated hooks & anti-bypass**: Managed hooks check `MUHO_NODE_TOKEN` (instant no-op outside Muho), while `PreToolUse` hooks block raw `hc` writes (`send`, `run`, `keys`, `interrupt`, `kill`) and Server credential reads (`daemon.json`, `auth.json`, `feishu.json`).
- **Login shell & safe Skill symlinks**: Nodes source `~/.zshrc` / `~/.bashrc` for proxies, API keys, and `PATH`, prepend `~/.muho/bin`, and symlink `~/.muho/skills/<id>/` without overwriting unmanaged local folders.

## Native Resume, Models & Upgrades

Every Agent Node binds 1:1 to a native session ID. Restoring on the same machine and CLI uses native resume; moving across machines or switching CLIs falls back to **Context-Bootstrap** from the mirrored `sessions/<session_id>.jsonl` transcript.

Register reusable model presets in `$MUHO_HOME/models.yaml` (inheriting your provider logins) and check or upgrade local CLI binaries from **Settings → System**:

```sh
muho models ls
muho models add fast-codex --client codex --model gpt-5.4 --effort low --desc "Quick read-only checks"
```

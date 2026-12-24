# Supported CLIs

Muho natively runs six coding CLIs plus **Pure Terminal Nodes** through a unified `HarnessAdapter` layer—reusing your existing local and remote CLI logins with zero vendor lock-in and zero rewritten agent loops.

> [!IMPORTANT]
> **Safety & Default No-Approval Mode**: By default, Muho launches managed coding CLIs without interactive confirmation prompts (for example `--yolo` on Codex, `--dangerously-skip-permissions` on Claude Code and Antigravity, and `--auto` on Kimi Code) so multi-agent runs do not stall on routine edits. Always start with trusted repositories. To restrict a node, explicitly configure `approval_policy`, `permission_mode`, `sandbox`, or `mode: plan` in `node.agent.config`.

## Compatibility Matrix

| Harness (`--client`) | Default No-Approval Flag | Native Launch Summary | Native Resume Syntax | Rule Injection | Skill Path(s) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`codex`** (`0.175+`) | `--yolo` | `codex --no-daemon --dangerously-bypass-hook-trust --yolo [-c model=...] [-c model_reasoning_effort=...] [--add-dir <sockDir>]` | `codex <flags...> resume <id>` | `-c developer_instructions=...` | `~/.agents/skills/<id>` |
| **`claude`** (`2.1+`) | `--dangerously-skip-permissions` | `claude [--model <m>] [--effort <lvl>] --dangerously-skip-permissions [--append-system-prompt <txt>] [--add-dir <sockDir>]` | `claude --resume <id> <flags...>` | `--append-system-prompt` | `~/.agents/skills/<id>` + `~/.claude/skills/<id>` |
| **`opencode`** | `OPENCODE_PERMISSION='{"*":"allow"}'` | `opencode [--model <provider/model>] [--variant <lvl>] [--agent <name>]` | `opencode --session <id> <flags...>` | `OPENCODE_CONFIG_CONTENT={"instructions":[<file>]}` | `~/.agents/skills/<id>` + `~/.config/opencode/skills/<id>` |
| **`kimi`** (`2.9+`) | `--auto` *(Never Ask)* | `kimi [--model <alias>] --auto [--add-dir <sockDir>]` *(effort via `KIMI_MODEL_THINKING_EFFORT`)* | `kimi --session <id> <flags...>` | `SessionStart` hook (`additionalContext`) | `~/.agents/skills/<id>` + `~/.kimi-code/skills/<id>` |
| **`agy`** (`1.5+`) | `--dangerously-skip-permissions` | `agy [--model <m>] [--effort <lvl>] --dangerously-skip-permissions [--add-dir <sockDir>]` | `agy --conversation <id> <flags...>` | `SessionStart` hook (`injectSteps`) | `~/.agents/skills/<id>` + `~/.gemini/config/skills/<id>` |
| **`pi`** (`pi-coding-agent`) | Native default (no extra flag) | `pi [--model <m>] [--thinking <lvl>] [--append-system-prompt <txt>] [--skill <path>]` | `pi --session <id_or_path> <flags...>` | `--append-system-prompt` | `~/.agents/skills/<id>` + `~/.pi/agent/skills/<id>` |
| **Pure Terminal** (`none`) | N/A (`agent: null`) | Plain shell or persisted `--cmd` | Re-runs persisted `--cmd` on restart | None (raw shell) | N/A |

## Non-Destructive Integration Principles

Muho is designed to respect your existing CLI installations and personal configurations:

- **Never overrides `CODEX_HOME`**: Codex runs against your normal `~/.codex` profile and authentication. Muho passes instructions via `-c developer_instructions=...` and merges gated hooks into `~/.codex/hooks.json` without discarding your own third-party hooks.
- **Env-gated hooks**: Managed `SessionStart` and `PreToolUse` hooks guard themselves with `[ -n "${MUHO_NODE_TOKEN-}" ]`. Whenever you run `codex`, `claude`, `agy`, or `kimi` manually outside Muho, those hooks become instant no-ops.
- **Anti-bypass guardrails**: Inside a managed node, `PreToolUse` hooks block destructive raw `hc` commands (`hc send`, `hc run`, `hc keys`, `hc interrupt`, `hc kill`) and attempts to read Muho Server credentials (`daemon.json`, `auth.json`, `feishu.json`), while allowing read-only `hc` probes.
- **Login shell profile reload**: Managed nodes launch through a login shell wrapper that sources `~/.zshrc` (or `~/.bashrc`) to pick up proxy variables (`http_proxy` / `https_proxy`), API keys, and `PATH`, prepends `~/.muho/bin`, and replaces itself in-place with `exec "$@"`.
- **Safe Skill symlinks**: Synced global skills live under `~/.muho/skills/<id>/` and symlink into each installed harness's skill directory. Existing unmanaged local directories are never overwritten (`local_unmanaged`) unless you explicitly opt in.

## Native Resume & Context-Bootstrap Fallback

Every Agent Node binds 1:1 to a native session ID (captured deterministically via `SessionStart` hooks, with harness-specific fallback discovery such as `~/.codex/state_5.sqlite` `threads` or project JSONL logs).

- **Same machine + same CLI**: `muho node resume` and `muho archive restore` invoke the CLI's native resume syntax directly.
- **Cross-machine or switching CLIs**: When restoring an archived session onto a different Execution Machine or changing clients (for example from `codex` to `claude`), Muho automatically uses **Context-Bootstrap Fallback**—starting a fresh native session seeded with a structured summary of the mirrored `sessions/<session_id>.jsonl` transcript and original workspace pointers.

## Managing Model Profiles & Harness Updates

Register reusable model profiles in `$MUHO_HOME/models.yaml` (inheriting your native provider logins):

```sh
muho models ls
muho models add fast-codex --client codex --model gpt-5.4 --effort low --desc "Quick read-only checks"
```

In **Settings → System**, you can also check installed local CLI versions across all six harnesses, trigger in-place upgrades (`npm`, `pnpm`, `bun`, `brew`, `uv`, or native installers), and track running nodes still on older binaries for one-click refresh.

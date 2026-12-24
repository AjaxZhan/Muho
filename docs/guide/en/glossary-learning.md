# Terminal Glossary Learning

When you watch coding agents run experiments, debug kernels, or summarize papers across terminals, unfamiliar acronyms, CLI flags, and domain terms pop up constantly. **Terminal Glossary Learning** lets you capture them without breaking flow, batch-explain them grounded in your Mission's context, and build a shared glossary that both you and your agents can query.

## How the Workflow Works

1. **Capture in Context**: Hold your configured modifier key and select any unfamiliar term inside a live terminal. Muho captures the selected term together with surrounding terminal lines (`context_snippet`), source node, CLI client, and workspace.
2. **Collect in the Glossary Basket**: Captured terms queue up quietly in your **Glossary Basket** (`status: queued`) while you keep reading or working—no disruptive popups.
3. **Batch-Explain in Read-Only Mode**: When ready, click **Explain Basket** (or run `muho glossary explain`). Muho runs a single read-only explanation pass grounded in your Mission's background and the captured terminal snippets, populating:
   - **`summary`**: Concise definition
   - **`context_meaning`**: What the term means specifically in your terminal snippet / project
   - **`example`**: Practical usage or concrete example
   - **`tags` & `aliases`**: Searchable labels
4. **Edit & Reuse Everywhere**: Refine any entry manually (`user_edited`) in the Glossary panel. Every completed Mission-scoped entry automatically syncs to `shared/glossary.md` and becomes searchable by all agents in that Mission.

## Configuring Trigger & Explanation Model

Open **Settings → Glossary** (stored in `$MUHO_HOME/models.yaml` under `glossary_defaults`) to configure:

| Setting | Default | Options / Notes |
| :--- | :--- | :--- |
| **`enabled`** | `false` | Toggle terminal modifier-selection capture on or off |
| **`trigger_modifier`** | `meta` (`Cmd` on macOS) | `meta`, `alt`, `shift`, or `meta+alt` |
| **`context_lines`** | `8` | Number of surrounding terminal lines captured with each term (`0–30`) |
| **`default_scope`** | `mission` | Save captured terms to the active `mission` or to your `global` personal glossary |
| **`client` / `model` / `effort`** | `codex` | Independent Harness, model, and reasoning effort used for read-only batch explanation |
| **`custom_instructions`** | *(optional)* | Extra guidance (up to 1000 chars), such as preferred explanation language or depth |

> [!TIP]
> Picking a fast model for `glossary_defaults` keeps batch explanations snappy while your primary Agent Nodes continue using heavier coding models.

## Mission Scope vs. Global Scope

Muho supports two glossary scopes so project jargon never clutters your personal knowledge base:

- **Mission Glossary (`mission_id` set)**: Ideal for paper-specific metrics, internal service codenames, or repo-specific flags. Automatically mirrored to `.muho/missions/<id>/shared/glossary.md` so any agent (or human browsing Files) sees consistent definitions.
- **Global Glossary (`mission_id: null`)**: Ideal for general concepts (CUDA flags, distributed systems terms, compiler options) that you want available across all Missions.

## Using `muho glossary` from the CLI

### Operator Commands (Read + Write + Batch Explain)

```sh
# Add a term to the active Mission basket (or pass --global for your personal glossary)
muho glossary add "FlashAttention-3" -m icse27 \
  --context "Enabled warp-specialized async GEMM with FP8 block scaling" \
  --note "Check hardware requirement on A100 vs H100"

# Add a pre-defined term directly as done
muho glossary add "Reconcile" -m icse27 \
  --summary "Aligning mission.yaml desired topology against live hc-core terminals" \
  --tag architecture

# Batch-explain queued basket terms in read-only mode
muho glossary explain -m icse27
muho glossary explain -m icse27 --client claude --effort low

# List or search terms
muho glossary ls -m icse27 --scope all --status all
muho glossary search "attention" -m icse27
muho glossary get "FlashAttention-3" -m icse27
```

### Managed Node Commands (Read-Only)

Managed Agent Nodes automatically have read-only access to the Mission and Global glossary (in addition to `shared/glossary.md`), ensuring consistent terminology across papers, docs, and code reviews:

```sh
muho glossary search "reconcile" --limit 10
muho glossary ls --mission-only
muho glossary get "Reconcile"
```

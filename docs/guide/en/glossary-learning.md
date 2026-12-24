# Terminal Glossary Learning

Unfamiliar acronyms, flags, and domain terms fly past constantly while watching agents work. **Terminal Glossary Learning** lets you grab them straight from terminal output, batch-explain them in Mission context, and share the definitions across your team.

## How It Works

1. **Capture in place**: Hold your modifier key (`Cmd` by default on macOS) and select a term in any live terminal. Muho saves the term, surrounding lines (`context_snippet`), node, and workspace into your **Glossary Basket**—no disruptive popups.
2. **Batch-explain**: Click **Explain Basket** (or run `muho glossary explain`) for one read-only pass grounded in your Mission's background, filling in `summary`, `context_meaning`, `example`, `tags`, and `aliases`.
3. **Edit & reuse**: Refine entries anytime in the Glossary panel. Completed Mission-scoped entries auto-sync to `shared/glossary.md` so every agent uses consistent terminology.

## Settings & Scopes

Configure defaults in **Settings → Glossary** (`$MUHO_HOME/models.yaml` → `glossary_defaults`):

| Setting | Default | Notes |
| :--- | :--- | :--- |
| **`enabled`** | `false` | Toggle modifier-selection capture in terminals |
| **`trigger_modifier`** | `meta` | `meta`, `alt`, `shift`, or `meta+alt` |
| **`context_lines`** | `8` | Surrounding lines captured per term (`0–30`) |
| **`default_scope`** | `mission` | **`mission`** syncs to `shared/glossary.md`; **`global`** follows you across all Missions |
| **`client` / `model` / `effort`** | `codex` | Independent harness for batch explanations (pick a fast model to keep it snappy) |
| **`custom_instructions`** | *(optional)* | Extra guidance up to 1000 chars (e.g. explanation language or depth) |

## CLI Usage

**Operators** can add, explain, list, and search terms:

```sh
muho glossary add "FlashAttention-3" -m icse27 \
  --context "Enabled warp-specialized async GEMM with FP8 block scaling" \
  --note "Check hardware requirement on A100 vs H100"
muho glossary add "Reconcile" -m icse27 --summary "Aligning mission.yaml against live hc-core terminals" --tag architecture
muho glossary explain -m icse27 --client claude --effort low
muho glossary ls -m icse27 --scope all --status all
muho glossary search "attention" -m icse27
```

**Managed Nodes** have read-only access to both the Mission and Global glossary (plus `shared/glossary.md`):

```sh
muho glossary search "reconcile" --limit 10
muho glossary ls --mission-only
muho glossary get "Reconcile"
```

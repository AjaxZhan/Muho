# Research Workflow

A reviewer asks for one more ablation. Use a Research Mission to run it on a GPU host, pass the results to a writing Agent, and review the revised table in a PDF before syncing the paper.

This example runs experiments on a connected machine called `gpu`. The paper lives on `local`, the machine running Muho Server.

## 1. Create a Research Mission & Link the Paper

In **Muho Desktop / Web**, click **New Mission** (`⌘N`):

1. Choose **Research** and name the Mission `ICSE paper revision`. Expand **Mission ID & More Options** and set the ID to `icse-revision`. Add any background and references there.
2. Toggle **Link an Overleaf project** (optional—you can also link later from **Edit Mission**):
   - **Project URL**: Paste the standard editor URL (`https://www.overleaf.com/project/<24-hex-id>` or the matching `/project/<24-hex-id>` HTTPS URL on a self-hosted instance; loopback HTTP is also allowed locally). Share/invite links (`/read/...`, `/edit/...`, `/join/...`) are rejected.
   - **Execution machine & Paper directory**: Select the target Execution Machine (default `local`) and directory (default `~/Research/icse-revision/paper`).
   - **Verify & sign in**: Click **Verify**. Muho first checks existing `olcli` credentials on that Execution Machine without touching your daily Chrome profile. On a local desktop machine without an active session, click **Sign in to Overleaf** to authenticate in an isolated temporary browser window. On a remote or headless SSH machine, sign in with `olcli` on that host first, then click **Verify** in Muho. Verification also preflights the directory and reports any existing local changes that will be preserved (`Keeping N local changes`).
   - **Sync settings** *(optional)*: Customize the **Maintainer node ID** (default `ol-maintainer`), set **Check remote** to **Check manually** or every `5` / `15` / `30` / `60` minutes, and optionally enable **Allow scheduled sync for approved versions**.
3. Click **Create Mission**. Muho pulls the initial paper snapshot, creates and starts the `ol-maintainer` node, and opens it once ready.

> [!NOTE]
> From the CLI, you can create or switch templates with `muho mission create icse-revision --name "ICSE paper revision" --template research` or `muho mission edit -m icse-revision --template research`. Linking and verifying an external paper project happens in the Workbench while connected to a live **Muho Server**.

## 2. Coordinate Experiments & Writing Together

A Research Mission shares the same Node Tree, `shared/` space, and Kanban board as any Mission. For `icse-revision`, you might run:

- **`ablation` (on `gpu`, with `--worktree`)**: runs reviewer-requested ablations and writes summary tables to `shared/ablation-results.md`.
- **`gpu-logs` (on `gpu`, Pure Terminal)**: tails `nvidia-smi -l 5` or training logs.
- **`ol-maintainer` (on `local`, paper maintainer)**: stays in the paper directory and updates `sections/experiments.tex`.

The experiment Node can run `muho shared write ablation-results.md -` to submit results from standard input. Once the run finishes, enter this request in the `ol-maintainer` terminal.

```text
Run muho shared read ablation-results.md and verify the numbers. Update Table 2 and the discussion in sections/experiments.tex. Leave the changes as a local draft.
```

Review the changes in the Workbench and confirm when you are ready to sync.

## 3. Edit, Compile & Preview with SyncTeX

Selecting `ol-maintainer` opens the integrated **Paper Workspace** around its live terminal. The terminal stays mounted when you switch modes, so running agents are never interrupted:

| View Mode | Best For |
| :--- | :--- |
| **Terminal** | Full terminal focus for directing `ol-maintainer` |
| **Source** | Editing `.tex` files with the left **Files** tree and **Outline** (`\section` / `\subsection` and included files) |
| **Split** | Side-by-side Source and PDF review (drag divider to resize; double-click to reset) |
| **Term + PDF** | Prompting the agent while watching the rendered PDF beside it |
| **PDF** | Full-pane preview with zoom, fit width/page, pagination, and **Download PDF** |

### Concurrent Editing Protection

- Use `⌘S` / `Ctrl+S` to save and `⌘F` / `Ctrl+F` to search inside a file. The **More actions** menu provides **Soft wrap**, **Reload from disk**, and **Set as main TeX**.
- If an agent modifies a `.tex` file on disk while you have unsaved edits in the editor, Muho preserves your unsaved draft and shows a conflict banner so you can **Compare**, **Reload disk**, or **Overwrite**.

### Local vs. Cloud Compile & SyncTeX

Click **Compile** (or press `⌘↵` / `Ctrl+Enter`) and choose the compile source from the dropdown:

- **Local** *(default)*: compiles your current local draft (including unpushed edits, after auto-saving clean non-conflicted buffers) using **Tectonic** inside an OS sandbox. Supports **bidirectional SyncTeX**: `⌘`/`Ctrl`-click a source line (or click the crosshair button) to jump to the PDF, and **double-click** the PDF page to jump back to the exact `.tex` line.
- **Cloud** *(Cloud synced)*: renders the PDF built by Overleaf for the **last synced revision only** (does not include unpushed local drafts, and SyncTeX is unavailable). Useful when local Tectonic is not installed or your manuscript uses a non-XeTeX engine.

If a build fails, the last valid PDF stays visible (labeled **Last valid**), and the **Diagnostics** panel opens with clickable file/line issues and the full **Build log**.

## 4. Review Diffs, Resolve Conflicts & Schedule Sync

When `ol-maintainer` finishes a turn that modifies paper files, a compact bar appears at the bottom of the workspace (**N paper changes · Review & sync**, or **Later**). You can also open **Review Sync** anytime from the top-right **Sync** / **Check** button.

> [!TIP]
> Save any unsaved editor drafts first—Muho blocks both sync and history restore while the editor has unsaved changes.

### Safe Default Selection & Conflict Resolution

Muho compares local files, baseline snapshots, and remote documents, preselecting only low-risk text changes:

| Change Kind | Preselected | How to Handle |
| :--- | :---: | :--- |
| **Modified** / **Added** *(version-protected text)* | Yes | Inspect line diffs and confirm |
| **Merged** *(non-overlapping 3-way merge)* | No | Review the merged preview and check confirmation before syncing |
| **Conflict** *(overlapping edits on both sides)* | No | Compare **Base → Remote** and **Base → Local**, choose **Use Local**, **Use Remote**, or edit **Merged Content (Editable)**, then click **Confirm Resolution** (conflict drafts persist if you switch tabs) |
| **Remote** *(updated remotely only)* | No | Select explicitly to pull remote edits locally |
| **Binary** / **Deleted** / renamed | No | Compare the two copies. Handle cloud deletions, renames, and unprotected binary overwrites manually. |

### Immediate vs. Scheduled Sync

- **Confirm Sync** / **Publish Merged**: pushes selected files with version-checked OT writes and independently reads back the remote state to verify every file.
- **Schedule Next Sync**: available when periodic checking and **Allow scheduled sync for approved versions** are enabled, and only for clean modified, added, or reviewed merged files (never conflicts). Approvals bind to the reviewed revision—any subsequent local edit, remote drift, conflict, or connection error cancels the scheduled push automatically so stale drafts are never uploaded. You can also click **Cancel schedule** in the status popover anytime.

## 5. History Restore & Failure Recovery

### Restoring a Local Draft from History

Click the clock icon in the top-right sync controls to open **Sync History**, which keeps up to the last 100 recorded checkpoints (local edits, agent completions, pulls, publishes, and restores, capped around 8 MiB):

1. Pick an entry to inspect per-file diffs.
2. Click **Restore Local Draft**. Restoring **writes to local files only** and never pushes to Overleaf automatically, so you can compile and review before syncing.

### Connection States & Lost-Receipt Recovery

The cloud status indicator next to **Sync** tracks live health:

- **Connected**: ready to check and sync; click to inspect last check time, run **Check now**, or **Cancel schedule**.
- **Offline** · If the cloud is unavailable, you can still edit files in an accessible paper directory. If the machine hosting the files is offline, reconnect it first and click **Refresh**.
- **Session expired / account mismatch / permission denied**: click the status icon (or **Sign in again** / **Reconnect**) to jump to **Edit Mission** and re-verify without losing local drafts or nodes. If the authenticated account differs from the original binding, Muho pauses and alerts rather than syncing under the wrong account.
- **Verify required**: if a network drop loses a write receipt, Muho **never blindly replays the write**. After reconnecting, click **Refresh**—Muho reads back the remote state first, checks whether the write landed, preserves any newer local edits, and lets you decide next steps.

### Pausing, Unlinking & Switching Templates

- **Paused Missions**: you cannot modify a paper binding while a Mission is `paused`; resume it to `active` first.
- **Unlinking or switching to General**: turning off **Link an Overleaf project** or switching the template back to **General** in **Edit Mission** pauses sync while keeping all local drafts, history, and the `ol-maintainer` node intact.

## 6. Current Limits & Practical Notes

- **Local compile prerequisites**: local compilation requires **Tectonic** with an existing local package cache and an OS sandbox (`sandbox-exec` on macOS, `bwrap` on Linux). Builds time out after 60 seconds, symlinks inside the paper directory are rejected, and projects must be Tectonic/XeTeX-compatible (for `% !TEX program = pdflatex` or uncached packages, sync and use **Cloud** preview).
- **SyncTeX availability**: works for **Local** builds only; **Cloud** previews do not include SyncTeX data.
- **Remote Execution Machines**: isolated remote sync and builds run on connected Linux/macOS (`arm64` / `x64`) hosts, but the UI **Sign in to Overleaf** browser flow is only available on non-headless `local` machines—authenticate `olcli` directly on remote or headless hosts first.
- **Exclusive bindings**: an Overleaf project or overlapping paper directory cannot be bound by two active Research Missions at the same time, and the paper directory cannot overlap another node's workspace on the same machine.
- **Synced file scope & size caps**: only recognized paper source and asset extensions participate (build directories, dotfiles, `output.pdf`, `AGENTS.md`/`CLAUDE.md`/`GEMINI.md`, and credential-like names are excluded automatically). Limits: 512 KiB per text diff/merge file, 16 MiB per file, and 64 MiB / 4,000 files per synced tree.
- **Packaged Servers** · To work on a paper hosted on another machine, set `MUHO_PAPER_WORKER_DIR` before starting Muho Server. Point it to a trusted directory containing the matching worker, such as `paper-worker-linux-x64` for a Linux x64 host. You can also keep the paper on `local` while experiments run remotely.

Next: [Missions & Shared Context](./missions-and-context.md) · [Node Tree & Reconcile](./node-tree-and-reconcile.md) · [Remote Machines & Servers](./remote-machines-and-servers.md) · [Overleaf Adapter & Recovery Spec](../../architecture/08-overleaf-olcli-adapter.md).

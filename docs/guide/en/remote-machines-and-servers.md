# Remote Machines & Servers

Muho separates **Execution Machines** (hosts running agents), **Muho Servers** (the control plane), and **Muho Clients** (Desktop, Web, CLI). Orchestrate remote GPUs from your laptop, or keep a headless Muho Server running 24/7 on a Mac Mini or Linux workstation.

## Open remote Missions over SSH in Desktop

Start Muho Server on the remote host. Expand the sidebar in Muho Desktop and click **Connect SSH** next to **Local**. Enter a Server ID, an SSH alias or `user@host`, and the remote port (default `3721`). Once connected, you can continue the Missions and sessions on that Server. Click the Server name at the top left to switch connections.

Under the remote Server name, Desktop updates connection statistics every two seconds. **ms** shows the round-trip time from this device to Muho Server. **↑** shows uploads to the Server and **↓** shows downloads from it. Both rates measure actual workbench traffic and can approach zero when idle. If typing feels slow, check for a rise in latency or a timeout.

To run an Agent on another host within the current Mission, add that host under **Machines** and select it when creating the Node.

## Attach local files to an Agent

In Desktop or the browser, open an Agent Node and drag one or more files into the center terminal, or click the paperclip in its toolbar. The drop target shows the destination machine. Muho uploads the files to a temporary directory on the Node’s execution machine and inserts absolute paths at the cursor. Add your question and press Enter to send.

Each regular file can be up to 16 MiB. Wait for the paths to appear before switching sessions. If one upload fails, earlier copies stay in temporary storage. Select the files again to insert the full batch.

## Execution Machines & Global Skills

Execution Machines live in the top-level **Machines** domain and are shared across all Missions on a Server. Wherever you pick a machine or remote path (creating nodes, forwarding ports, installing memory plugins, or binding a Research paper folder), Muho provides a searchable machine selector and remote directory browser:

```sh
muho machine add gpu-box --name gpu1 --install   # Add SSH host & install hc-core
muho machine ls --refresh                        # Online state, harnesses, skill sync
muho machine info gpu1 --refresh                 # CPU, GPU, memory, disk, top processes
muho machine connect gpu1                        # Reconnect / rename / update-hc
```

### Pause & Resume SSH Connections Manually

Need to cut SSH traffic to a flaky host or shut down a GPU box without deleting its nodes?

1. Open **Machines**, locate the SSH Execution Machine (card or detail view), and click **Disable connection**.
2. Muho stops the SSH session, reverse callback tunnels, retry timers, and active port forwards for that machine—while keeping the machine entry and all its Mission nodes intact.
3. Automatic reconnection stays paused **across Muho restarts** until you explicitly click **Enable connection** to restore it (existing nodes keep their original terminal addresses).
4. If Muho could not confirm that SSH disconnected cleanly, the machine shows **Disconnect unconfirmed**—click **Retry disconnect** to finish cleanup before re-enabling.

Manage reusable agent Skills once on the Server and sync them incrementally to every online machine (without overwriting your own unmanaged local folders):

```sh
muho skill add https://github.com/org/my-skills --subpath skills/review --name review
muho skill sync
```

## Zero-Install Thin Client & 3-Mode Callback Tunnel

Remote Execution Machines don't need Bun, Node.js, or a manual `muho` install. During setup or `muho reconcile`, Muho Server verifies checksums and pushes a single-file POSIX `muho` Thin Client to `~/.muho/bin/muho`. When remote nodes call back with a scoped `MUHO_NODE_TOKEN`, Muho picks the right transport automatically:

| Mode | When Used | How It Works |
| :--- | :--- | :--- |
| **`direct`** | Tailscale or reachable LAN | Connects straight to `MUHO_HUB_URL`. |
| **`ssh-reverse`** *(default)* | Standard SSH hosts | Supervised reverse SSH tunnel—TCP or Unix socket (works even inside no-network sandboxes). |
| **`hc-relay`** *(fallback)* | Non-standard `--via` or forwarding disabled | Relays through `hc-core` channels with no extra sockets. |

## Always-On Headless Server & Pure Clients

To keep Missions running when your laptop sleeps, run a headless Muho Server on an always-on host:

```sh
muho serve --headless --display-name "Lab Mac Mini"
muho server install-service --write   # Optional: launchd / systemd user service
```

Connect from any laptop or desktop—profiles are stored in `$MUHO_HOME/servers.yaml` and shared by Desktop and CLI:

- **Zero-exposure `ssh -L` tunnel (recommended)**:
  ```sh
  muho server add lab-mini --ssh-host mini.tailnet --remote-port 3721 --name "Lab Mac Mini" --use
  ```
- **HTTPS pairing (`muho-pair://`)**: Generate a single-use 5-minute pairing URI on the Server (`muho server pair --public-url https://muho.example.ts.net`), then pair with `muho server add lab-mini --pair "muho-pair://..." --use`. Revoke client tokens anytime via `muho server token ls` and `muho server token revoke <token_id>`.

Target a specific Server per command with `-S <profile>`, or open multiple Muho Desktop windows side by side—each window isolates its Server behind its own loopback proxy and cookie jar.

## Client Port Forwarding

Preview TensorBoard, Jupyter, or web servers running on a remote Muho Server or downstream SSH Execution Machine right on `http://localhost:<port>`:

```sh
muho port listening --machine gpu1
muho port forward 6006 --machine gpu1 --local 6006
```

In Muho Desktop, enter the remote port in **Ports**, open **Advanced port settings**, enable **Forward on startup**, and click **Forward**. The switch is off by default. On the next launch, Muho tries your preferred local port first. If it’s busy, the panel shows the alternative port.

Use the pin next to an active forward to turn startup forwarding on or off. Turning it off keeps the current forward running until you stop it or quit. Stopping a forward also removes its startup preference.

Port forwarding requires Operator/`client_token` auth (never `MUHO_NODE_TOKEN`) and only dials loopback ports.

Deep specs: [`03-comm-mcp-and-tunnel.md`](../../architecture/03-comm-mcp-and-tunnel.md) and [`06-web-api-and-security.md`](../../architecture/06-web-api-and-security.md).

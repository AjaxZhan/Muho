# Remote Machines & Servers

Muho separates **Execution Machines** (Layer 3 hosts that run agents and shells) from **Muho Servers** (Layer 2 control planes) and **Muho Clients** (Layer 1 Desktop/Web/CLI surfaces). This lets you orchestrate GPU clusters from your laptop, or keep an always-on headless Muho Server running on a Mac Mini or Linux workstation.

## Managing Execution Machines (`muho machine`)

Execution Machines live in the top-level **Machines** domain—shared across all Missions on a Muho Server:

```sh
# List machines, online status, installed harnesses, and skill sync summary
muho machine ls --refresh

# Add an SSH host and install Herdr Core remotely if needed
muho machine add gpu-box --name gpu1 --install

# Inspect live hardware, GPU utilization, memory, disk, and top processes
muho machine info gpu1 --refresh

# Reconnect, rename (updating Mission & Skill references), or push hc updates
muho machine connect gpu1
muho machine rename gpu1 gpu-a100
muho machine update-hc gpu-a100
```

### Curated Global Skill Sync

Manage reusable agent skills once on your Server and sync them incrementally to every online Execution Machine (`~/.muho/skills/<id>/` + symlinks into installed harness skill directories without overwriting your own unmanaged local skills):

```sh
muho skill add https://github.com/org/my-skills --subpath skills/review --name review
muho skill ls
muho skill sync
```

## Auto-Pushed Thin Client & 3-Mode Callback Tunnel

Remote Execution Machines do **not** need Bun, Node.js, SQLite, or a manual `muho` installation.

1. **Zero-Dep POSIX `muho` Thin Client**: During machine setup or `muho reconcile` / `muho sync`, Muho Server checks SHA-256 hashes and atomically pushes a single-file POSIX `muho` Thin Client to `~/.muho/bin/muho` on the remote host, prepending it to managed terminal `PATH`.
2. **3-Mode Adaptive Callback Tunnel (`TunnelManager`)**: When a remote node runs `muho send`, `muho shared`, or `muho kanban`, it calls back to Muho Server using a scoped `MUHO_NODE_TOKEN` over whichever transport fits the network:

| Mode | When Used | How It Works |
| :--- | :--- | :--- |
| **`direct`** | Tailscale or reachable LAN | Connects directly to `MUHO_HUB_URL` over the private network. |
| **`ssh-reverse`** (Default for SSH) | Standard SSH Execution Machines | Muho Server supervises a reverse SSH tunnel—either TCP (`-R 127.0.0.1:<rport>:127.0.0.1:3721`) or a **Unix Domain Socket** (`-R /tmp/muho-<m>.sock:...`, paired with Codex `--add-dir` to work even inside strict no-network sandboxes). |
| **`hc-relay`** (Fallback) | Non-standard `--via` transports or hosts disabling SSH port forwarding | Relays requests through `hc-core` document & event channels with zero extra sockets. |

## Multi-Server Pure Client Architecture

Instead of running Muho Server on your laptop (which sleeps when you close the lid), you can run an always-on headless Muho Server on a Mac Mini or Linux workstation and connect from multiple laptops or desktops as pure clients.

### 1. Start a Headless Muho Server

On your always-on host:

```sh
muho serve --headless --display-name "Lab Mac Mini"
```

Optionally install it as a user service (`launchd` / `systemd`):

```sh
muho server install-service --write
```

### 2. Connect via Zero-Exposure SSH Tunnel (Recommended)

Add a **Server Profile** (stored in `$MUHO_HOME/servers.yaml`, shared by Muho Desktop and `muho` CLI) that tunnels over `ssh -L` without exposing any public port:

```sh
muho server add lab-mini --ssh-host mini.tailnet --remote-port 3721 --name "Lab Mac Mini" --use
muho server ls
```

### 3. Connect via Revocable `muho-pair://` HTTPS Pairing

If your Muho Server is reachable over HTTPS (or Tailscale Serve), generate a single-use, 5-minute-TTL pairing URI on the Server:

```sh
# On the Server host
muho server pair --public-url https://muho.example.ts.net
```

Then pair your client:

```sh
# On your laptop
muho server add lab-mini --pair "muho-pair://..." --use
```

Pairing exchanges the high-entropy code for a revocable **`client_token`**. Manage and revoke client tokens at any time (revoking immediately disconnects all active WebSockets for that token with close code `4001`):

```sh
muho server token ls
muho server token revoke <token_id>
```

Switch Servers per command with `--server` / `-S`, or open separate Muho Desktop windows for different Servers side by side—each window is isolated behind its own `LoopbackProxy` port (`47200–48199`) with strict `Host`, `Origin`, and per-port cookie isolation.

## Client Port Forwarding

Preview web apps, TensorBoard, Jupyter, or API servers running on a remote Muho Server (**Layer 2**) or even on a downstream SSH Execution Machine (**Layer 3**) right on `http://localhost:<port>`—tunnelled securely over authenticated raw TCP-over-WebSocket (`WS /ws/ports/tunnel`):

```sh
# Discover loopback listening ports on the Muho Server host (or a downstream machine)
muho port listening
muho port listening --machine gpu1

# Forward remote port 6006 (e.g., TensorBoard on gpu1) to localhost:6006
muho port forward 6006 --machine gpu1 --local 6006
```

You can also toggle port forwards directly from the **Ports** panel in Muho Desktop.

> [!IMPORTANT]
> Port forwarding only accepts authenticated Operator / `client_token` credentials (never `MUHO_NODE_TOKEN`), rejects browser `Origin` headers to prevent CSWSH, and only dials loopback ports—never arbitrary third-party hosts.

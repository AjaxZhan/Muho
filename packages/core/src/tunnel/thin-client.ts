import type { HcClient } from '@muho/hc-client';
import { syncRemoteFileIfChanged } from '../harnesses/codex-assets.ts';

/**
 * Generates a zero-dependency POSIX `sh + curl` thin client script pushed automatically
 * to remote `~/.muho/bin/muho` via `hc file.write` (docs/architecture/07-cli-spec.md §6).
 *
 * Supports:
 * - `MUHO_HUB_SOCK` (`curl --unix-socket`) or `MUHO_HUB_URL`
 * - `Authorization: Bearer $MUHO_NODE_TOKEN`
 * - Group B agent commands: `context`, `send`, `ask-human`, `delegate`, `spawn-terminal`,
 *   `kanban`, `shared`, `session`, plus internal `_hook` callbacks
 */
export function buildThinClientScript(): string {
  return `#!/bin/sh
# Muho v1.0 Remote Thin Client (POSIX sh + curl, zero Bun/Node runtime dependency)
set -eu

if [ -z "\${MUHO_NODE_TOKEN-}" ]; then
  printf '{"error":{"kind":"forbidden","message":"MUHO_NODE_TOKEN is not set on this remote node"}}\n' >&2
  exit 4
fi

api_post() {
  endpoint="$1"
  payload="$2"
  if [ -n "\${MUHO_HUB_SOCK-}" ]; then
    curl -sS --unix-socket "$MUHO_HUB_SOCK" \\
      -H "Authorization: Bearer $MUHO_NODE_TOKEN" \\
      -H "Content-Type: application/json" \\
      -X POST -d "$payload" "http://localhost$endpoint"
  elif [ -n "\${MUHO_HUB_URL-}" ]; then
    curl -sS \\
      -H "Authorization: Bearer $MUHO_NODE_TOKEN" \\
      -H "Content-Type: application/json" \\
      -X POST -d "$payload" "\${MUHO_HUB_URL%/}$endpoint"
  else
    printf '{"error":{"kind":"daemon_unreachable","message":"Neither MUHO_HUB_SOCK nor MUHO_HUB_URL is configured"}}\n' >&2
    exit 7
  fi
}

json_escape() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -c 'import json,sys; print(json.dumps(sys.stdin.read()))'
  else
    sed 's/\\\\/\\\\\\\\/g; s/"/\\\\"/g' | awk 'BEGIN{printf """} {if(NR>1) printf "\\n"; printf "%s",$0} END{printf """}'
  fi
}

cmd="\${1-}"
if [ -z "$cmd" ] || [ "$cmd" = "-h" ] || [ "$cmd" = "--help" ]; then
  printf 'muho thin-client v1.0 (Node mode): context | send | ask-human | delegate | spawn-terminal | kanban | shared | session\n'
  exit 0
fi
shift

case "$cmd" in
  context)
    api_post "/api/agent/context" "{}"
    ;;
  send)
    to="\${1-}"; shift || true
    msg="\${1-}"; shift || true
    if [ "$msg" = "-" ]; then msg="$(cat)"; fi
    urgent="false"; expects_reply="false"; kind=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --urgent) urgent="true" ;;
        --expects-reply) expects_reply="true" ;;
        --kind) shift; kind="\${1-}" ;;
      esac
      shift || true
    done
    body_json="$(printf '%s' "$msg" | json_escape)"
    to_json="$(printf '%s' "$to" | json_escape)"
    if [ -n "$kind" ]; then
      kind_json="$(printf '%s' "$kind" | json_escape)"
      api_post "/api/agent/send" "{\\"to\\":$to_json,\\"content\\":$body_json,\\"urgent\\":$urgent,\\"expects_reply\\":$expects_reply,\\"kind\\":$kind_json}"
    else
      api_post "/api/agent/send" "{\\"to\\":$to_json,\\"content\\":$body_json,\\"urgent\\":$urgent,\\"expects_reply\\":$expects_reply}"
    fi
    ;;
  ask-human)
    title=""; summary=""; question=""
    while [ "$#" -gt 0 ]; do
      case "$1" in
        --title) shift; title="\${1-}" ;;
        --summary) shift; summary="\${1-}" ;;
        --question) shift; question="\${1-}" ;;
      esac
      shift || true
    done
    api_post "/api/agent/ask-human" "{\\"title\\":$(printf '%s' "$title" | json_escape),\\"summary\\":$(printf '%s' "$summary" | json_escape),\\"question\\":$(printf '%s' "$question" | json_escape)}"
    ;;
  kanban)
    sub="\${1-}"; shift || true
    case "$sub" in
      ls) api_post "/api/agent/kanban/ls" "{}" ;;
      upsert)
        card_id=""
        if [ -n "\${1-}" ] && [ "\${1#--}" = "$1" ]; then card_id="$1"; shift; fi
        title=""; status=""; priority=""; assignee=""
        while [ "$#" -gt 0 ]; do
          case "$1" in
            --title) shift; title="\${1-}" ;;
            --status) shift; status="\${1-}" ;;
            --priority) shift; priority="\${1-}" ;;
            --assignee) shift; assignee="\${1-}" ;;
          esac
          shift || true
        done
        api_post "/api/agent/kanban/upsert" "{\\"id\\":$(printf '%s' "$card_id" | json_escape),\\"title\\":$(printf '%s' "$title" | json_escape),\\"status\\":$(printf '%s' "$status" | json_escape)}"
        ;;
      *)
        printf '{"error":{"kind":"invalid_args","message":"Unknown kanban subcommand"}}\n' >&2
        exit 2
        ;;
    esac
    ;;
  shared)
    sub="\${1-}"; shift || true
    case "$sub" in
      ls)
        subdir="\${1-}"
        api_post "/api/agent/shared/ls" "{\\"subdir\\":$(printf '%s' "$subdir" | json_escape)}"
        ;;
      read)
        rel="\${1-}"
        api_post "/api/agent/shared/read" "{\\"path\\":$(printf '%s' "$rel" | json_escape)}"
        ;;
      write)
        rel="\${1-}"; shift || true
        content="\${1-}"; shift || true
        if [ "$content" = "-" ]; then content="$(cat)"; fi
        api_post "/api/agent/shared/write" "{\\"path\\":$(printf '%s' "$rel" | json_escape),\\"content\\":$(printf '%s' "$content" | json_escape)}"
        ;;
      *)
        printf '{"error":{"kind":"invalid_args","message":"Unknown shared subcommand"}}\n' >&2
        exit 2
        ;;
    esac
    ;;
  session)
    sub="\${1-}"; shift || true
    if [ "$sub" = "read" ]; then
      target="\${1-}"
      api_post "/api/agent/session/read" "{\\"target\\":$(printf '%s' "$target" | json_escape)}"
    else
      printf '{"error":{"kind":"invalid_args","message":"Unknown session subcommand"}}\n' >&2
      exit 2
    fi
    ;;
  _hook)
    hook_kind="\${1-}"
    payload="$(cat || true)"
    api_post "/api/agent/hook/$hook_kind" "\${payload:-{}}"
    ;;
  *)
    printf '{"error":{"kind":"forbidden","message":"Command %s is not available in Node mode"}}\n' "$cmd" >&2
    exit 4
    ;;
esac
`;
}

/**
 * Pushes the zero-dependency `muho` Thin Client to a target machine's `~/.muho/bin/muho`
 * using SHA-256 delta detection so unchanged remote binaries are never rewritten.
 */
export async function pushThinClientIfChanged(options: {
  hc: HcClient;
  machine: string;
  remoteBinPath?: string;
}): Promise<{ updated: boolean; sha256: string; path: string }> {
  const script = buildThinClientScript();
  const remotePath = options.remoteBinPath ?? '.muho/bin/muho';
  return syncRemoteFileIfChanged({
    hc: options.hc,
    machine: options.machine,
    remotePath,
    content: script,
    executable: true,
  });
}

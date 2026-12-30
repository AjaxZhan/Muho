/**
 * Hooks may have a shell between them and the CLI, and the managed PID may
 * be an npm or shell launcher. Reject a second CLI in the chain or a separate
 * process tree (e.g. a teammate pane). Keep older launches and unavailable ps
 * working. Read only process names and parent IDs, leaving hook stdin intact.
 * Kimi embeds this script in a single-quoted sh -c argument.
 */
export function posixSessionStartCommand(
  client: 'codex' | 'claude' | 'kimi',
  marker: string,
  resolveBin: string,
): string {
  return `${marker}
muho_primary_session() {
  case "\${MUHO_HARNESS_PID-}" in ""|0*|1|*[!0-9]*) return 0 ;; esac
  muho_pid=\${PPID-}
  muho_seen_cli=
  for muho_depth in 1 2 3 4 5 6 7 8; do
    case "$muho_pid" in ""|*[!0-9]*) return 0 ;; 0|1) return 1 ;; esac
    if [ "$muho_pid" = "$MUHO_HARNESS_PID" ] && [ -z "$muho_seen_cli" ]; then
      return 0
    fi
    muho_row=$(ps -p "$muho_pid" -o ppid= -o comm= 2>/dev/null) || return 0
    read -r muho_parent muho_name <<MUHO_PS
$muho_row
MUHO_PS
    case "\${muho_name##*/}" in
      sh|bash|dash|zsh|ksh) ;;
      codex|claude|kimi|kimi-code)
        [ -z "$muho_seen_cli" ] || return 1
        muho_seen_cli=1 ;;
      *) muho_seen_cli=1 ;;
    esac
    [ "$muho_pid" = "$MUHO_HARNESS_PID" ] && return 0
    muho_pid=$muho_parent
  done
  return 0
}
if [ -n "\${MUHO_NODE_TOKEN-}" ] && muho_primary_session; then
  ${resolveBin}
  [ -x "$MUHO_BIN" ] && MUHO_HOOK_CLIENT=${client} "$MUHO_BIN" _hook session-start || true
fi`;
}

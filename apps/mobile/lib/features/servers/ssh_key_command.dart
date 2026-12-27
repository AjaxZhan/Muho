// Only the device's OpenSSH public line may appear in the pasted command.
String? sshKeyInstallCommand(String publicKey) {
  final key = publicKey.trim();
  if (!RegExp(r'^ssh-ed25519 [A-Za-z0-9+/]+={0,2}( [A-Za-z0-9_.@-]+)?$')
      .hasMatch(key)) {
    return null;
  }

  // Run in a subshell so neither cd nor umask changes the user's session.
  // Match the key data even if the existing comment or key options differ.
  return "(set -eu; umask 077; key='$key'; "
      r'cd "$HOME"; test ! -L .ssh; mkdir -p .ssh; chmod 700 .ssh; cd .ssh; '
      r'f=authorized_keys; test ! -L "$f"; '
      r'if command -v flock >/dev/null; then exec 9<.; flock 9; fi; '
      r'tmp=$(mktemp .authorized_keys.XXXXXXXX); '
      r'''trap 'rm -f "$tmp"' EXIT; '''
      r'src=/dev/null; if test -e "$f"; then test -f "$f"; src=$f; fi; '
      r'''awk -v key="$key" 'BEGIN {split(key,k)} {print} '''
      r'''/^[[:space:]]*#/ {next} {for(i=2;i<=NF;i++) if($(i-1)==k[1] && $i==k[2]) found=1} '''
      r'''END {if(!found) print key}' "$src" > "$tmp"; '''
      r'chmod 600 "$tmp"; mv -f "$tmp" "$f")';
}

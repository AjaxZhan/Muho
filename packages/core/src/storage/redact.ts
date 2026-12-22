/**
 * Redacts Bearer tokens, Muho node tokens, and common API keys before persisting
 * audit logs (`events.jsonl`) or mirrored session transcripts (`sessions/*.jsonl`).
 * See docs/architecture/06-web-api-and-security.md §1.
 */
const REDACTION_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [REDACTED]'],
  [
    /\b(MUHO_NODE_TOKEN|MUHO_UI_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'`]+)/g,
    '$1=[REDACTED]',
  ],
  [
    /\b(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
    '[REDACTED_KEY]',
  ],
  [
    /("(?:token|nodeToken|apiKey|api_key|authorization|secret|app_?secret|tenant_access_token|app_access_token|password)"\s*:\s*")[^"]+(")/gi,
    '$1[REDACTED]$2',
  ],
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

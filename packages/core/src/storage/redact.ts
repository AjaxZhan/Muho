/**
 * Redacts Bearer tokens, Muho credentials (node/client/superagent tokens, pairing URIs,
 * session cookies, bootstrap codes), and common third-party API keys before persisting
 * audit logs (`events.jsonl`), mirrored session transcripts (`sessions/*.jsonl`), or
 * external sinks (OpenViking, Feishu).
 * See docs/architecture/06-web-api-and-security.md §1.
 */
const REDACTION_PATTERNS: Array<[RegExp, string]> = [
  [/Bearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi, 'Bearer [REDACTED]'],
  [/Basic\s+[A-Za-z0-9+/=]{8,}/gi, 'Basic [REDACTED]'],
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]'],
  [/\b(?:mct1|msa1)_[0-9a-f]{32,}\b/gi, '[REDACTED_MUHO_TOKEN]'],
  [/\bmn[12]\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_NODE_TOKEN]'],
  [/muho-pair:\/\/[A-Za-z0-9._~-]{8,}/gi, 'muho-pair://[REDACTED]'],
  [
    /\b(muho_session|__muho_p_\d+|overleaf_session2|overleaf\.sid|sharelatex\.sid)=([^;\s"'`]+)/gi,
    '$1=[REDACTED]',
  ],
  [/([?&](?:bootstrap|__muho_pboot|code)=)([^&#\s"'`]+)/gi, '$1[REDACTED]'],
  [
    /\b(MUHO_NODE_TOKEN|MUHO_UI_TOKEN|MUHO_CLIENT_TOKEN|MUHO_SUPERAGENT_TOKEN|OVERLEAF_SESSION|OVERLEAF_PASSWORD|OPENVIKING_API_KEY|OPENVIKING_BEARER_TOKEN|OPENAI_API_KEY|ANTHROPIC_API_KEY|GEMINI_API_KEY|DEEPSEEK_API_KEY|MINIMAX_API_KEY|FEISHU_APP_SECRET|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|MUHO_GITHUB_TOKEN)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'`]+)/g,
    '$1=[REDACTED]',
  ],
  [
    /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g,
    '[REDACTED_KEY]',
  ],
  [
    /("(?:token|nodeToken|uiToken|cookieSecret|sessionCookie|bootstrapCode|client_?token|superagentToken|pairing_?uri|apiKey|api_key|authorization|secret|app_?secret|tenant_access_token|app_access_token|refresh_?token|access_?token|password)"\s*:\s*")[^"]+(")/gi,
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

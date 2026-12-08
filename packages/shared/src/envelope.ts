import type { MessageKind, MessageRelation } from './schemas.ts';

export interface MuhoMessageEnvelope {
  id: string;
  mission: string;
  from: string;
  relation: MessageRelation;
  kind: MessageKind;
  reply: string; // 'none' or e.g. 'muho send exp_manager "<reply>"'
  body: string;
}

const CLOSING_TAG_PATTERN = /<\/(muho_msg|muho_inbox)\s*>/gi;

/**
 * Escape closing envelope tags inside message bodies to prevent prompt injection
 * via premature tag termination (see docs/architecture/03-comm-mcp-and-tunnel.md §4.3).
 */
export function sanitizeMessageBody(body: string): string {
  return body.replace(CLOSING_TAG_PATTERN, '&lt;/$1&gt;').trim();
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatSingleMessage(msg: MuhoMessageEnvelope): string {
  const attrs = [
    `id="${escapeAttr(msg.id)}"`,
    `mission="${escapeAttr(msg.mission)}"`,
    `from="${escapeAttr(msg.from)}"`,
    `relation="${escapeAttr(msg.relation)}"`,
    `kind="${escapeAttr(msg.kind)}"`,
    `reply="${escapeAttr(msg.reply)}"`,
  ].join(' ');

  return `<muho_msg ${attrs}>\n${sanitizeMessageBody(msg.body)}\n</muho_msg>`;
}

/**
 * Format 1 or N queued messages for delivery.
 * - 1 message -> single <muho_msg>
 * - >=2 messages -> coalesced <muho_inbox> batch for single terminal.send flush
 */
export function formatDeliveryPayload(mission: string, messages: MuhoMessageEnvelope[]): string {
  if (messages.length === 0) {
    throw new Error('Cannot format an empty delivery batch');
  }
  if (messages.length === 1) {
    return formatSingleMessage(messages[0]);
  }
  const inner = messages
    .map((m) => {
      const attrs = [
        `id="${escapeAttr(m.id)}"`,
        `from="${escapeAttr(m.from)}"`,
        `relation="${escapeAttr(m.relation)}"`,
        `kind="${escapeAttr(m.kind)}"`,
        `reply="${escapeAttr(m.reply)}"`,
      ].join(' ');
      return `<muho_msg ${attrs}>\n${sanitizeMessageBody(m.body)}\n</muho_msg>`;
    })
    .join('\n');

  return `<muho_inbox mission="${escapeAttr(mission)}" count="${messages.length}">\n${inner}\n</muho_inbox>`;
}

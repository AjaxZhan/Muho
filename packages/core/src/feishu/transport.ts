import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HttpInstance } from '@larksuiteoapi/node-sdk';
import { z } from 'zod';
import { redactSecrets } from '../storage/redact.ts';

const id = z
  .string()
  .max(200)
  .regex(/^[a-zA-Z0-9_-]+$/);
const config = z
  .object({
    enabled: z.literal(true),
    // Match WSClient.start's application ID check before opening a socket.
    app_id: z.string().regex(/^cli_[0-9a-fA-F]{16}$/),
    app_secret: z.string().min(8).max(512).regex(/^\S+$/),
    tenant_key: id,
    open_id: id.startsWith('ou_').min(4),
  })
  .strict();
export type FeishuConfig = z.infer<typeof config>;

// Only the Server reads this file. In particular, never use inherited environment variables.
export function readBinding(home: string): FeishuConfig | null {
  let fd: number;
  try {
    fd = openSync(
      join(home, 'feishu.json'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('Cannot open Feishu configuration');
  }
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 8192 ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid?.()
    ) {
      throw new Error();
    }
    const raw = JSON.parse(readFileSync(fd, 'utf8'));
    return raw?.enabled === false ? null : config.parse(raw);
  } catch {
    throw new Error('Invalid Feishu configuration or permissions');
  } finally {
    closeSync(fd);
  }
}

const eventName = 'im.message.receive_v1';
const eventSchema = z.object({
  event_type: z.literal(eventName),
  app_id: id,
  tenant_key: id,
  sender: z.object({
    sender_type: z.literal('user'),
    tenant_key: id,
    sender_id: z.object({ open_id: id }),
  }),
  message: z.object({
    chat_type: z.literal('p2p'),
    message_type: z.literal('text'),
    chat_id: id.startsWith('oc_').min(4),
    message_id: id.startsWith('om_').min(4),
    parent_id: id.startsWith('om_').min(4).optional(),
    root_id: id.startsWith('om_').min(4).optional(),
    content: z.string().max(65536),
  }),
});

export function parseMessage(binding: FeishuConfig, raw: unknown) {
  const parsed = eventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const { app_id, tenant_key, sender, message } = parsed.data;
  if (
    app_id !== binding.app_id ||
    tenant_key !== binding.tenant_key ||
    sender.tenant_key !== tenant_key ||
    sender.sender_id.open_id !== binding.open_id
  )
    return null;
  try {
    const content = JSON.parse(message.content);
    if (typeof content?.text !== 'string' || !content.text.trim()) return null;
    const text = redactSecrets(content.text.replaceAll(binding.app_secret, '[REDACTED]')).trim();
    return {
      chat: message.chat_id,
      id: message.message_id,
      parent: message.parent_id ?? message.root_id,
      text,
    };
  } catch {
    return null;
  }
}

export type Connection = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'failed';
export interface FeishuTransport {
  start(receive: (event: unknown) => Promise<void>): void;
  state(): Connection;
  reply(parent: string, text: string, uuid: string): Promise<{ id: string; chat: string }>;
  close(): void;
}

// SDK diagnostics can include request bodies, tokens, WS URLs or raw events.
const discard = () => {};
const logger = { trace: discard, debug: discard, info: discard, warn: discard, error: discard };

export async function sdkTransport(binding: FeishuConfig): Promise<FeishuTransport> {
  const { Client, EventDispatcher, WSClient, defaultHttpInstance } = await import(
    '@larksuiteoapi/node-sdk'
  );
  const abort = new AbortController();
  const httpInstance = defaultHttpInstance.create({
    timeout: 15000,
    signal: abort.signal,
    maxRedirects: 0,
  });
  httpInstance.interceptors.response.use((response) => response.data);
  // The response interceptor unwraps AxiosResponse into the SDK's expected result type.
  const options = {
    appId: binding.app_id,
    appSecret: binding.app_secret,
    logger,
    httpInstance: httpInstance as HttpInstance,
  };
  const client = new Client(options);
  const socket = new WSClient({
    ...options,
    autoReconnect: true,
    handshakeTimeoutMs: 15000,
    wsConfig: { pingTimeout: 15 },
  });
  let failed = false;
  return {
    start(receive) {
      const eventDispatcher = new EventDispatcher({ logger }).register({ [eventName]: receive });
      void socket.start({ eventDispatcher }).catch(() => {
        failed = true;
      });
    },
    state: () => (failed ? 'failed' : socket.getConnectionStatus().state),
    async reply(parent, text, uuid) {
      const { code, data } = await client.im.message.reply({
        path: { message_id: parent },
        data: { msg_type: 'text', content: JSON.stringify({ text }), uuid },
      });
      if (
        code !== 0 ||
        !data?.message_id ||
        !data.chat_id ||
        (data.parent_id && data.parent_id !== parent)
      ) {
        throw new Error('Missing Feishu reply confirmation');
      }
      return { id: data.message_id, chat: data.chat_id };
    },
    close() {
      abort.abort();
      socket.close({ force: true });
    },
  };
}

import type { Database } from 'bun:sqlite';
import type { SubscriptionAndInboxService } from '../comm/subscriptions.ts';
import type { SuperAgentService } from '../superagent/superagent-service.ts';
import { FeishuLedger } from './ledger.ts';
import { type FeishuTransport, readBinding, sdkTransport } from './transport.ts';

export class FeishuService {
  ledger?: FeishuLedger;
  private transport?: FeishuTransport;
  private timer?: ReturnType<typeof setInterval>;
  private sending?: Promise<void>;
  private started = false;
  private stopped = false;
  private failure?: 'invalid_config' | 'failed';

  constructor(
    private readonly home: string,
    private readonly db: Database,
    private readonly router: SuperAgentService,
    private readonly inbox: SubscriptionAndInboxService,
    private readonly testTransport?: FeishuTransport,
  ) {}

  status() {
    return {
      state: this.failure ?? this.transport?.state() ?? 'disabled',
      ...this.ledger?.counts(),
    };
  }

  async start(background = true) {
    if (!background && !this.testTransport) return;
    if (this.started || this.stopped) return;
    this.started = true;
    let binding: ReturnType<typeof readBinding>;
    try {
      binding = readBinding(this.home);
    } catch {
      this.failure = 'invalid_config';
      return;
    }
    if (!binding) return;
    const ledger = new FeishuLedger(this.db, binding, this.router, this.inbox);
    this.ledger = ledger;
    try {
      const transport = this.testTransport ?? (await sdkTransport(binding));
      if (this.stopped) {
        transport.close();
        return;
      }
      this.transport = transport;
      transport.start(async (raw) => {
        if (this.stopped) return;
        await ledger.receive(raw);
      });
      if (!this.testTransport) {
        this.timer = setInterval(() => void this.flush(), 250);
        this.timer.unref();
      }
    } catch {
      this.failure = 'failed';
      this.transport?.close();
    }
  }

  flush() {
    if (this.stopped || this.failure || !this.ledger || this.transport?.state() !== 'connected')
      return;
    if (!this.sending) {
      this.sending = this.ledger
        .sendNext(this.transport)
        .catch(() => {
          this.failure = 'failed';
        })
        .finally(() => {
          this.sending = undefined;
        });
    }
    return this.sending;
  }

  async stop() {
    if (this.stopped) return this.sending;
    this.stopped = true;
    clearInterval(this.timer);
    this.transport?.close();
    await this.sending;
  }
}

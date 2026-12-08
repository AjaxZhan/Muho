/**
 * CREDIT flow-control controller for hc 0.1.23 stream channels (`terminal.attach` & `events.subscribe`).
 *
 * Each channel starts with a 256 KiB window. Once consumed bytes reach 50% of the window
 * (128 KiB), the controller immediately emits a `CREDIT` replenishment unless paused for
 * downstream backpressure (e.g. a slow browser WebSocket consumer).
 */
export const DEFAULT_CREDIT_WINDOW = 256 * 1024;
export const DEFAULT_CREDIT_THRESHOLD_RATIO = 0.5;

export interface CreditControllerOptions {
  windowBytes?: number;
  thresholdRatio?: number;
  onReplenish: (bytes: number) => void;
}

export class CreditController {
  readonly windowBytes: number;
  readonly thresholdBytes: number;
  private readonly onReplenish: (bytes: number) => void;
  private pendingConsumed = 0;
  private totalConsumed = 0;
  private totalReplenished = 0;
  private paused = false;

  constructor(options: CreditControllerOptions) {
    this.windowBytes = Math.max(1, options.windowBytes ?? DEFAULT_CREDIT_WINDOW);
    const ratio = options.thresholdRatio ?? DEFAULT_CREDIT_THRESHOLD_RATIO;
    this.thresholdBytes = Math.max(1, Math.floor(this.windowBytes * ratio));
    this.onReplenish = options.onReplenish;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get pendingBytes(): number {
    return this.pendingConsumed;
  }

  get stats(): { consumed: number; replenished: number; pending: number; paused: boolean } {
    return {
      consumed: this.totalConsumed,
      replenished: this.totalReplenished,
      pending: this.pendingConsumed,
      paused: this.paused,
    };
  }

  /** Records bytes consumed by downstream and triggers replenishment if >= 50% threshold. */
  consume(bytes: number): void {
    if (bytes <= 0) return;
    this.totalConsumed += bytes;
    this.pendingConsumed += bytes;
    if (!this.paused && this.pendingConsumed >= this.thresholdBytes) {
      this.flush();
    }
  }

  /** Pauses CREDIT replenishment to exert backpressure on hc-core. */
  pause(): void {
    this.paused = true;
  }

  /** Resumes CREDIT replenishment and immediately flushes held credit if any accumulated. */
  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    if (this.pendingConsumed > 0) {
      this.flush();
    }
  }

  /** Immediately sends any pending consumed credit. */
  flush(): void {
    if (this.pendingConsumed <= 0) return;
    const toSend = this.pendingConsumed;
    this.pendingConsumed = 0;
    this.totalReplenished += toSend;
    this.onReplenish(toSend);
  }
}

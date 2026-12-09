export interface RateLimiterOptions {
  minDelayMs?: number;
  jitterMs?: number;
}

/**
 * Per-source concurrency-1 polite rate limiter with randomized jitter.
 */
export class PoliteRateLimiter {
  private readonly minDelayMs: number;
  private readonly jitterMs: number;
  private chain: Promise<void> = Promise.resolve();
  private lastFinishedAt = 0;

  constructor(options: RateLimiterOptions = {}) {
    this.minDelayMs = Math.max(0, options.minDelayMs ?? 600);
    this.jitterMs = Math.max(0, options.jitterMs ?? 450);
  }

  async schedule<T>(fn: () => Promise<T>): Promise<T> {
    const run = async (): Promise<T> => {
      if (this.lastFinishedAt > 0) {
        const elapsed = Date.now() - this.lastFinishedAt;
        const jitter = this.jitterMs > 0 ? Math.floor(Math.random() * this.jitterMs) : 0;
        const targetWait = this.minDelayMs + jitter - elapsed;
        if (targetWait > 0) {
          await sleep(targetWait);
        }
      }
      try {
        return await fn();
      } finally {
        this.lastFinishedAt = Date.now();
      }
    };

    const resultPromise = this.chain.then(run, run);
    this.chain = resultPromise.then(
      () => undefined,
      () => undefined,
    );
    return resultPromise;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface RateLimitState {
  remaining: number | null;
  limit: number | null;
  resetAtEpochMs: number | null;
  retryAfterMs: number | null;
}

export class GitHubRateLimitError extends Error {
  readonly retryAfterMs: number;
  readonly isSecondary: boolean;

  constructor(message: string, retryAfterMs: number, isSecondary = false) {
    super(message);
    this.name = 'GitHubRateLimitError';
    this.retryAfterMs = retryAfterMs;
    this.isSecondary = isSecondary;
  }
}

export class GitHubRateLimiter {
  private readonly maxConcurrent: number;
  private activeCount = 0;
  private readonly waiters: Array<() => void> = [];
  private state: RateLimitState = {
    remaining: null,
    limit: null,
    resetAtEpochMs: null,
    retryAfterMs: null,
  };

  constructor(maxConcurrent = 2) {
    this.maxConcurrent = maxConcurrent;
  }

  getState(): RateLimitState {
    return { ...this.state };
  }

  updateFromHeaders(headers: Headers, status: number): void {
    const rem = headers.get('x-ratelimit-remaining');
    const lim = headers.get('x-ratelimit-limit');
    const reset = headers.get('x-ratelimit-reset');
    const retryAfter = headers.get('retry-after');

    if (rem !== null && Number.isFinite(Number(rem))) {
      this.state.remaining = Number(rem);
    }
    if (lim !== null && Number.isFinite(Number(lim))) {
      this.state.limit = Number(lim);
    }
    if (reset !== null && Number.isFinite(Number(reset))) {
      this.state.resetAtEpochMs = Number(reset) * 1000;
    }
    if (retryAfter !== null && Number.isFinite(Number(retryAfter))) {
      this.state.retryAfterMs = Number(retryAfter) * 1000;
    } else if (status === 429 || (status === 403 && this.state.remaining === 0)) {
      const waitMs =
        this.state.resetAtEpochMs !== null
          ? Math.max(0, this.state.resetAtEpochMs - Date.now())
          : 60_000;
      this.state.retryAfterMs = waitMs;
    }
  }

  async acquire(): Promise<void> {
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.activeCount++;
  }

  release(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
}

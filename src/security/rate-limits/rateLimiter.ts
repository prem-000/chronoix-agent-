export interface RateLimitRule {
  windowMs: number;
  maxRequests: number;
}

export class RateLimitExceededError extends Error {
  readonly statusCode = 429;
  readonly retryAfterSeconds: number;
  constructor(message: string, retryAfterSeconds: number) {
    super(message);
    this.name = 'RateLimitExceededError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class SlidingWindowRateLimiter {
  private readonly buckets = new Map<string, number[]>();

  consume(key: string, rule: RateLimitRule, nowMs = Date.now()): void {
    const windowStart = nowMs - rule.windowMs;
    const timestamps = (this.buckets.get(key) ?? []).filter((t) => t > windowStart);

    if (timestamps.length >= rule.maxRequests) {
      const oldest = timestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + rule.windowMs - nowMs) / 1000),
      );
      this.buckets.set(key, timestamps);
      throw new RateLimitExceededError(
        `Rate limit exceeded for ${key} (${rule.maxRequests} per ${rule.windowMs}ms)`,
        retryAfterSeconds,
      );
    }

    timestamps.push(nowMs);
    this.buckets.set(key, timestamps);
  }

  reset(): void {
    this.buckets.clear();
  }
}

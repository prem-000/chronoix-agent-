export type LLMErrorCategory =
  | 'timeout'
  | 'rate_limit'
  | 'auth'
  | 'invalid_request'
  | 'server_error'
  | 'malformed_response'
  | 'cancelled'
  | 'unknown';

export class LLMProviderError extends Error {
  readonly category: LLMErrorCategory;
  readonly providerId: string;
  readonly statusCode?: number;

  constructor(
    category: LLMErrorCategory,
    providerId: string,
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = 'LLMProviderError';
    this.category = category;
    this.providerId = providerId;
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

export function classifyHttpStatus(status: number): LLMErrorCategory {
  if (status === 401 || status === 403) return 'auth';
  if (status === 400 || status === 422) return 'invalid_request';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server_error';
  return 'unknown';
}

export function classifyError(err: unknown, providerId: string): LLMProviderError {
  if (err instanceof LLMProviderError) return err;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.message.toLowerCase().includes('abort')) {
      return new LLMProviderError('cancelled', providerId, 'Request was cancelled');
    }
    if (err.name === 'TimeoutError' || err.message.toLowerCase().includes('timeout')) {
      return new LLMProviderError('timeout', providerId, 'Provider request timed out');
    }
    return new LLMProviderError('unknown', providerId, err.message);
  }
  return new LLMProviderError('unknown', providerId, 'Unknown provider error');
}

export function isRetryableCategory(cat: LLMErrorCategory): boolean {
  return cat === 'timeout' || cat === 'rate_limit' || cat === 'server_error';
}

export function shouldFallbackCategory(cat: LLMErrorCategory): boolean {
  return cat !== 'invalid_request' && cat !== 'cancelled';
}

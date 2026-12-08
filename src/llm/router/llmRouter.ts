import type { AuditLogger } from '../../audit/auditLogger.js';
import type { LLMRequest, LLMResponse } from '../../types/contracts.js';
import type {
  LLMProvider,
  LLMStreamChunk,
  ProviderHealth,
} from '../providers/provider.interface.js';
import {
  LLMProviderError,
  classifyError,
  isRetryableCategory,
  shouldFallbackCategory,
} from './errorClassifier.js';

export type ExecutionMode = 'auto' | 'opencode_cli' | 'direct_api';

export const DEFAULT_MAX_LLM_OUTPUT_TOKENS = 8192;

export interface LLMRouterOptions {
  providers: LLMProvider[];
  audit?: AuditLogger;
  backoffBaseMs?: number;
  maxOutputTokens?: number;
  executionMode?: ExecutionMode;
  fallbackOnAuthError?: boolean;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });
}

export class LLMRouter {
  private readonly providers: LLMProvider[];
  private readonly audit: AuditLogger | undefined;
  private readonly backoffBaseMs: number;
  private readonly maxOutputTokens: number;
  private executionMode: ExecutionMode;
  private fallbackOnAuthError: boolean;

  constructor(options: LLMRouterOptions) {
    this.providers = [...options.providers].sort(
      (a, b) => (a.config.priority ?? 100) - (b.config.priority ?? 100),
    );
    this.audit = options.audit;
    this.backoffBaseMs = options.backoffBaseMs ?? 50;
    this.maxOutputTokens = options.maxOutputTokens ?? DEFAULT_MAX_LLM_OUTPUT_TOKENS;
    this.executionMode = options.executionMode ?? 'auto';
    this.fallbackOnAuthError =
      options.fallbackOnAuthError ?? (this.executionMode === 'opencode_cli' ? false : true);
  }

  getExecutionMode(): ExecutionMode {
    return this.executionMode;
  }

  setExecutionMode(mode: ExecutionMode): void {
    this.executionMode = mode;
    if (mode === 'opencode_cli') {
      this.fallbackOnAuthError = false;
    }
  }

  selectModel(providerId: string, model: string): boolean {
    const found = this.providers.find((p) => p.id === providerId);
    if (!found) return false;
    found.config.model = model;
    return true;
  }

  private normalizeRequest(request: LLMRequest): LLMRequest {
    if (request.max_tokens !== undefined && request.max_tokens <= 0) {
      throw new LLMProviderError(
        'invalid_request',
        'router',
        `Invalid max_tokens=${request.max_tokens}; must be positive`,
      );
    }
    const capped = Math.min(
      request.max_tokens ?? this.maxOutputTokens,
      this.maxOutputTokens,
    );
    return {
      ...request,
      max_tokens: capped,
    };
  }

  listProviders(): LLMProvider[] {
    return this.providers.filter((p) => {
      if (!p.config.enabled) return false;
      if (this.executionMode === 'opencode_cli') return p.isCliProvider === true;
      if (this.executionMode === 'direct_api') return !p.isCliProvider;
      return true;
    });
  }

  async healthCheckAll(): Promise<ProviderHealth[]> {
    return Promise.all(this.providers.map((p) => p.healthCheck()));
  }

  async generate(
    request: LLMRequest,
    signal?: AbortSignal,
  ): Promise<LLMResponse> {
    const normalizedRequest = this.normalizeRequest(request);
    const enabled = this.listProviders();
    if (enabled.length === 0) {
      throw new LLMProviderError(
        'unknown',
        'router',
        'No enabled LLM providers configured',
      );
    }

    const attempted: string[] = [];
    let lastError: LLMProviderError | null = null;

    for (const provider of enabled) {
      attempted.push(provider.id);
      const maxRetries = provider.config.max_retries ?? 1;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const response = await provider.generate(normalizedRequest, signal);
          const finalResponse: LLMResponse = {
            ...response,
            attempted_providers: attempted,
          };

          this.audit?.append({
            trace_id: request.trace_id ?? 'task_llm_router',
            actor: { type: 'system', id: 'llm_router' },
            action: 'llm.request',
            target: `${provider.id}:${finalResponse.model}`,
            outcome: 'allowed',
            details: {
              latency_ms: finalResponse.latency_ms,
              tokens_in: finalResponse.usage.tokens_in,
              tokens_out: finalResponse.usage.tokens_out,
              attempted_providers: attempted,
            },
          });

          return finalResponse;
        } catch (err) {
          const classified = classifyError(err, provider.id);
          lastError = classified;

          if (classified.category === 'cancelled') {
            throw classified;
          }
          if (classified.category === 'invalid_request') {
            // Never retry or fallback invalid request payloads
            throw classified;
          }
          if (classified.category === 'auth' && !this.fallbackOnAuthError) {
            // Do not silently switch providers after authentication/permission failures
            throw classified;
          }

          if (isRetryableCategory(classified.category) && attempt < maxRetries) {
            await sleep(this.backoffBaseMs * 2 ** attempt, signal);
            continue;
          }

          // Bounded retries exhausted or non-retryable (auth/malformed) -> fallback
          break;
        }
      }

      if (lastError && !shouldFallbackCategory(lastError.category)) {
        break;
      }
    }

    this.audit?.append({
      trace_id: request.trace_id ?? 'task_llm_router',
      actor: { type: 'system', id: 'llm_router' },
      action: 'llm.request',
      target: attempted.join(',') || 'none',
      outcome: 'error',
      details: {
        error: lastError?.message ?? 'All providers failed',
        category: lastError?.category ?? 'unknown',
        attempted_providers: attempted,
      },
    });

    throw (
      lastError ??
      new LLMProviderError('unknown', 'router', 'All LLM providers failed')
    );
  }

  async *stream(
    request: LLMRequest,
    signal?: AbortSignal,
  ): AsyncIterable<LLMStreamChunk & { interrupted_attempt?: boolean }> {
    const normalizedRequest = this.normalizeRequest(request);
    const enabled = this.listProviders();
    if (enabled.length === 0) {
      throw new LLMProviderError(
        'unknown',
        'router',
        'No enabled LLM providers configured',
      );
    }

    let lastError: LLMProviderError | null = null;
    for (const provider of enabled) {
      let emittedAny = false;
      try {
        for await (const chunk of provider.stream(normalizedRequest, signal)) {
          if (chunk.delta.length > 0) {
            emittedAny = true;
          }
          yield chunk;
        }
        return;
      } catch (err) {
        const classified = classifyError(err, provider.id);
        lastError = classified;
        if (classified.category === 'cancelled' || classified.category === 'invalid_request') {
          throw classified;
        }
        if (classified.category === 'auth' && !this.fallbackOnAuthError) {
          throw classified;
        }
        // Do not silently restart a partially streamed answer with another provider
        if (emittedAny) {
          yield {
            delta: '',
            done: true,
            provider_id: provider.id,
            model: provider.config.model,
            interrupted_attempt: true,
          };
          throw classified;
        }
      }
    }

    throw (
      lastError ??
      new LLMProviderError('unknown', 'router', 'All streaming providers failed')
    );
  }
}

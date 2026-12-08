import type { LLMRequest, LLMResponse, ModelConfig } from '../../types/contracts.js';
import { SCHEMA_VERSION } from '../../utils/runtime.js';
import {
  LLMProviderError,
  classifyError,
  classifyHttpStatus,
} from '../router/errorClassifier.js';
import type {
  LLMProvider,
  LLMStreamChunk,
  ProviderHealth,
} from './provider.interface.js';

export interface OpenAICompatibleOptions {
  config: ModelConfig;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

export class OpenAICompatibleProvider implements LLMProvider {
  readonly id: string;
  readonly config: ModelConfig;
  private readonly apiKey: string | undefined;
  private readonly fetchFn: typeof fetch;

  constructor(options: OpenAICompatibleOptions) {
    this.id = options.config.provider_id;
    this.config = options.config;
    this.apiKey = options.apiKey;
    this.fetchFn = options.fetchImpl ?? fetch;
  }

  private buildHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  private createTimeoutSignal(
    timeoutMs: number,
    external?: AbortSignal,
  ): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
    const controller = new AbortController();
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error('timeout'));
    }, timeoutMs);

    const onExternalAbort = () => {
      controller.abort(external?.reason ?? new Error('aborted'));
    };
    external?.addEventListener('abort', onExternalAbort, { once: true });

    return {
      signal: controller.signal,
      didTimeout: () => timedOut,
      cleanup: () => {
        clearTimeout(timer);
        external?.removeEventListener('abort', onExternalAbort);
      },
    };
  }

  async generate(request: LLMRequest, externalSignal?: AbortSignal): Promise<LLMResponse> {
    const start = Date.now();
    const timeoutMs = request.timeout_ms ?? this.config.timeout_ms ?? 15000;
    const { signal, cleanup, didTimeout } = this.createTimeoutSignal(
      timeoutMs,
      externalSignal,
    );

    try {
      const url = `${this.config.base_url.replace(/\/+$/, '')}/chat/completions`;
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal,
        body: JSON.stringify({
          model: request.model || this.config.model,
          messages: request.messages,
          temperature: request.temperature ?? 0.2,
          max_tokens: request.max_tokens ?? 1024,
          stream: false,
        }),
      });

      if (!res.ok) {
        const cat = classifyHttpStatus(res.status);
        throw new LLMProviderError(
          cat,
          this.id,
          `Provider ${this.id} returned HTTP ${res.status}`,
          res.status,
        );
      }

      const data = (await res.json().catch(() => null)) as {
        model?: string;
        choices?: Array<{
          message?: { content?: string };
          finish_reason?: string;
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
      } | null;

      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        throw new LLMProviderError(
          'malformed_response',
          this.id,
          `Provider ${this.id} returned malformed completion payload`,
        );
      }

      return {
        schema_version: SCHEMA_VERSION,
        provider_id: this.id,
        model: data?.model || request.model || this.config.model,
        content,
        finish_reason: 'stop',
        usage: {
          tokens_in: data?.usage?.prompt_tokens ?? 0,
          tokens_out: data?.usage?.completion_tokens ?? 0,
        },
        latency_ms: Date.now() - start,
        attempted_providers: [this.id],
      };
    } catch (err) {
      if (didTimeout()) {
        throw new LLMProviderError(
          'timeout',
          this.id,
          `Provider ${this.id} timed out after ${timeoutMs}ms`,
        );
      }
      throw classifyError(err, this.id);
    } finally {
      cleanup();
    }
  }

  async *stream(
    request: LLMRequest,
    externalSignal?: AbortSignal,
  ): AsyncIterable<LLMStreamChunk> {
    if (!this.config.supports_streaming) {
      const full = await this.generate(request, externalSignal);
      yield {
        delta: full.content,
        done: true,
        provider_id: this.id,
        model: full.model,
        usage: full.usage,
      };
      return;
    }

    const timeoutMs = request.timeout_ms ?? this.config.timeout_ms ?? 15000;
    const { signal, cleanup, didTimeout } = this.createTimeoutSignal(
      timeoutMs,
      externalSignal,
    );

    try {
      const url = `${this.config.base_url.replace(/\/+$/, '')}/chat/completions`;
      const res = await this.fetchFn(url, {
        method: 'POST',
        headers: this.buildHeaders(),
        signal,
        body: JSON.stringify({
          model: request.model || this.config.model,
          messages: request.messages,
          temperature: request.temperature ?? 0.2,
          max_tokens: request.max_tokens ?? 1024,
          stream: true,
        }),
      });

      if (!res.ok) {
        const cat = classifyHttpStatus(res.status);
        throw new LLMProviderError(
          cat,
          this.id,
          `Provider ${this.id} returned HTTP ${res.status}`,
          res.status,
        );
      }

      if (!res.body) {
        throw new LLMProviderError(
          'malformed_response',
          this.id,
          `Provider ${this.id} returned empty stream body`,
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const modelName = request.model || this.config.model;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === '[DONE]') {
            yield {
              delta: '',
              done: true,
              provider_id: this.id,
              model: modelName,
            };
            return;
          }
          try {
            const parsed = JSON.parse(payload) as {
              choices?: Array<{ delta?: { content?: string } }>;
            };
            const delta = parsed.choices?.[0]?.delta?.content;
            if (typeof delta === 'string' && delta.length > 0) {
              yield {
                delta,
                done: false,
                provider_id: this.id,
                model: modelName,
              };
            }
          } catch {
            // Ignore malformed SSE keepalive comments
          }
        }
      }

      yield {
        delta: '',
        done: true,
        provider_id: this.id,
        model: modelName,
      };
    } catch (err) {
      if (didTimeout()) {
        throw new LLMProviderError(
          'timeout',
          this.id,
          `Provider ${this.id} stream timed out after ${timeoutMs}ms`,
        );
      }
      throw classifyError(err, this.id);
    } finally {
      cleanup();
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.config.enabled) {
      return {
        provider_id: this.id,
        status: 'unavailable',
        reason: 'Provider disabled in configuration',
      };
    }
    return {
      provider_id: this.id,
      status: this.apiKey ? 'healthy' : 'degraded',
      ...(this.apiKey ? {} : { reason: 'No API key configured' }),
    };
  }
}

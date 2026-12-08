import type { LLMRequest, LLMResponse, ModelConfig } from '../../types/contracts.js';

export interface LLMStreamChunk {
  delta: string;
  done: boolean;
  provider_id: string;
  model: string;
  usage?: {
    tokens_in: number;
    tokens_out: number;
  };
}

export interface ProviderHealth {
  provider_id: string;
  status: 'healthy' | 'degraded' | 'unavailable';
  latency_ms?: number;
  reason?: string;
}

export interface LLMProvider {
  readonly id: string;
  readonly config: ModelConfig;
  readonly isCliProvider?: boolean;
  generate(request: LLMRequest, signal?: AbortSignal): Promise<LLMResponse>;
  stream(request: LLMRequest, signal?: AbortSignal): AsyncIterable<LLMStreamChunk>;
  healthCheck(): Promise<ProviderHealth>;
}

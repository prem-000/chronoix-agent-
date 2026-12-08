import type { ModelConfig } from '../../types/contracts.js';
import { SCHEMA_VERSION } from '../../utils/runtime.js';

export const BIG_PICKLE_MODEL_ID = 'opencode/big-pickle';

export const BIG_PICKLE_SPECS = {
  provider: 'opencode',
  model_id: BIG_PICKLE_MODEL_ID,
  context_window: 200_000,
  max_output_tokens: 32_000,
  supports_streaming: true,
  supports_tool_calling: true,
} as const;

export function createBigPickleOpenCodeConfig(
  overrides: Partial<ModelConfig> = {},
): ModelConfig {
  return {
    schema_version: SCHEMA_VERSION,
    provider_id: overrides.provider_id ?? 'opencode-cli',
    model: overrides.model ?? BIG_PICKLE_MODEL_ID,
    // Contract Url placeholder representing local OpenCode CLI execution (not a direct HTTP API)
    base_url: overrides.base_url ?? 'https://opencode.ai/cli',
    enabled: overrides.enabled ?? true,
    priority: overrides.priority ?? 1,
    timeout_ms: overrides.timeout_ms ?? 60_000,
    max_retries: overrides.max_retries ?? 0,
    supports_streaming: overrides.supports_streaming ?? true,
  };
}

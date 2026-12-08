import { describe, expect, it } from 'vitest';
import {
  BIG_PICKLE_MODEL_ID,
  createBigPickleOpenCodeConfig,
} from '../src/llm/providers/bigPickle.config.js';
import { OpenCodeCliProvider } from '../src/llm/providers/opencodeCli.provider.js';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

/**
 * Real OpenCode CLI integration test.
 * Separated from mocked unit tests in tests/phase9.opencode.mocked.test.ts.
 * Live inference only runs when the real `opencode` CLI is installed and
 * `opencode/big-pickle` is available.
 */
const realCli = new OpenCodeCliProvider({
  config: createBigPickleOpenCodeConfig(),
  ...(process.env.OPENCODE_BIN ? { binaryPath: process.env.OPENCODE_BIN } : {}),
});

const precheck = await realCli.detectCli();
const modelCheck = precheck.installed
  ? await realCli.checkModelAvailability(BIG_PICKLE_MODEL_ID)
  : { available: false, models: [], reason: 'OpenCode CLI not installed' };

describe('Phase 9 (Real CLI Integration) — OpenCode CLI & Big Pickle', () => {
  it('accurately detects whether real OpenCode CLI is installed on the host', async () => {
    const detection = await realCli.detectCli();
    expect(typeof detection.installed).toBe('boolean');
    if (!detection.installed) {
      expect(detection.version).toBeNull();
    } else {
      expect(detection.version).toBeTruthy();
    }
  });

  it.skipIf(!precheck.installed || !modelCheck.available)(
    'executes a real request against opencode/big-pickle via the installed OpenCode CLI',
    async () => {
      const response = await realCli.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'Reply with exactly: CHRONIX_OK' }],
        timeout_ms: 30_000,
      });
      expect(response.provider_id).toBe('opencode-cli');
      expect(response.model).toBe(BIG_PICKLE_MODEL_ID);
      expect(response.content.length).toBeGreaterThan(0);
    },
    60_000,
  );
});

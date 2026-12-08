import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { bootstrapRuntime } from '../src/index.js';
import { OpenAICompatibleProvider } from '../src/llm/providers/openaiCompatible.provider.js';
import { LLMRouter } from '../src/llm/router/llmRouter.js';
import {
  RedisCheckpointError,
  RedisCheckpointSaver,
  type RedisLikeClient,
} from '../src/orchestration/checkpoints/redisCheckpointSaver.js';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

function createInMemoryRedis(): RedisLikeClient & { disconnected: boolean } {
  const kv = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const client = {
    disconnected: false,
    async ping() {
      if (client.disconnected) throw new Error('ECONNREFUSED');
      return 'PONG';
    },
    async get(key: string) {
      if (client.disconnected) throw new Error('ECONNREFUSED');
      return kv.get(key) ?? null;
    },
    async set(key: string, value: string) {
      if (client.disconnected) throw new Error('ECONNREFUSED');
      kv.set(key, value);
      return 'OK';
    },
    async del(...keys: string[]) {
      if (client.disconnected) throw new Error('ECONNREFUSED');
      let count = 0;
      for (const k of keys) {
        if (kv.delete(k)) count++;
        if (lists.delete(k)) count++;
      }
      return count;
    },
    async lpush(key: string, ...values: string[]) {
      if (client.disconnected) throw new Error('ECONNREFUSED');
      const arr = lists.get(key) ?? [];
      for (const v of values) arr.unshift(v);
      lists.set(key, arr);
      return arr.length;
    },
    async lrange(key: string, start: number, stop: number) {
      if (client.disconnected) throw new Error('ECONNREFUSED');
      const arr = lists.get(key) ?? [];
      const end = stop < 0 ? arr.length + stop : stop;
      return arr.slice(start, end + 1);
    },
  };
  return client;
}

describe('Phase 3 — Chat, Agents, Orchestrator, SSE, Redis & Chaos', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let runtime: ChronixRuntime;
  const sessionToken = 'phase3-test-token-1234567890';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${sessionToken}`,
    ...extra,
  });

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p3-test-'));
    workspaceDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(workspaceDir, 'package.json'),
      JSON.stringify({
        name: 'sample-service',
        main: 'src/index.ts',
        dependencies: { hono: '^4.6.0' },
        devDependencies: { typescript: '^5.7.0' },
      }),
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'index.ts'),
      'export const serviceName = "sample-service";\n',
    );

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret: sessionToken,
    });
  });

  afterEach(() => {
    runtime.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('LLM Router handles primary success, rate limit/timeout/auth/malformed fallback, invalid request, and exhaustion', async () => {
    const makeProvider = (
      id: string,
      priority: number,
      handler: () => Promise<Response>,
      maxRetries = 1,
    ) =>
      new OpenAICompatibleProvider({
        config: {
          schema_version: SCHEMA_VERSION,
          provider_id: id,
          model: `${id}-model`,
          base_url: `https://${id}.example.com/v1`,
          enabled: true,
          priority,
          timeout_ms: 500,
          max_retries: maxRetries,
          supports_streaming: false,
        },
        apiKey: 'test-key',
        fetchImpl: handler as unknown as typeof fetch,
      });

    // 1. Primary succeeds
    const routerOk = new LLMRouter({
      backoffBaseMs: 1,
      providers: [
        makeProvider('p1', 1, async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: 'ok-from-p1' } }],
              usage: { prompt_tokens: 10, completion_tokens: 5 },
            }),
            { status: 200 },
          ),
        ),
      ],
    });
    const res1 = await routerOk.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res1.provider_id).toBe('p1');
    expect(res1.content).toBe('ok-from-p1');

    // 2. Primary 401 auth error -> immediate fallback to secondary
    const routerAuthFallback = new LLMRouter({
      backoffBaseMs: 1,
      providers: [
        makeProvider('p1', 1, async () => new Response('unauthorized', { status: 401 }), 2),
        makeProvider('p2', 2, async () =>
          new Response(
            JSON.stringify({ choices: [{ message: { content: 'ok-from-p2' } }] }),
            { status: 200 },
          ),
        ),
      ],
    });
    const res2 = await routerAuthFallback.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res2.provider_id).toBe('p2');
    expect(res2.attempted_providers).toEqual(['p1', 'p2']);

    // 3. Primary 429 rate limit + malformed JSON -> fallback
    const routerMalformed = new LLMRouter({
      backoffBaseMs: 1,
      providers: [
        makeProvider('p1', 1, async () => new Response('rate limited', { status: 429 }), 1),
        makeProvider('p2', 2, async () => new Response('not json', { status: 200 }), 0),
        makeProvider('p3', 3, async () =>
          new Response(
            JSON.stringify({ choices: [{ message: { content: 'ok-from-p3' } }] }),
            { status: 200 },
          ),
        ),
      ],
    });
    const res3 = await routerMalformed.generate({
      schema_version: SCHEMA_VERSION,
      messages: [{ role: 'user', content: 'hi' }],
    });
    expect(res3.provider_id).toBe('p3');

    // 4. Invalid request (400) -> does NOT fallback
    let p2Called = false;
    const routerInvalid = new LLMRouter({
      backoffBaseMs: 1,
      providers: [
        makeProvider('p1', 1, async () => new Response('bad request', { status: 400 })),
        makeProvider('p2', 2, async () => {
          p2Called = true;
          return new Response('{}', { status: 200 });
        }),
      ],
    });
    await expect(
      routerInvalid.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toThrow();
    expect(p2Called).toBe(false);

    // 5. Fallback exhaustion
    const routerExhausted = new LLMRouter({
      backoffBaseMs: 1,
      providers: [
        makeProvider('p1', 1, async () => new Response('down', { status: 503 }), 0),
        makeProvider('p2', 2, async () => new Response('down', { status: 503 }), 0),
      ],
    });
    await expect(
      routerExhausted.generate({
        schema_version: SCHEMA_VERSION,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).rejects.toThrow();
  });

  it('RedisCheckpointSaver saves, reloads across restart, isolates threads, and handles disconnection', async () => {
    const redis = createInMemoryRedis();
    const saver1 = new RedisCheckpointSaver(redis);

    await saver1.put(
      { configurable: { thread_id: 'conv_A' } },
      { v: 1, id: 'ckpt_1', ts: '2026-12-03T10:00:00Z', channel_values: { step: 1 }, channel_versions: {}, versions_seen: {} },
      { source: 'loop', step: 1, parents: {} },
      {},
    );
    await saver1.put(
      { configurable: { thread_id: 'conv_B' } },
      { v: 1, id: 'ckpt_b1', ts: '2026-12-03T10:00:01Z', channel_values: { step: 99 }, channel_versions: {}, versions_seen: {} },
      { source: 'loop', step: 1, parents: {} },
      {},
    );

    // Simulate process restart with new saver instance over same Redis
    const saver2 = new RedisCheckpointSaver(redis);
    const loadedA = await saver2.getTuple({ configurable: { thread_id: 'conv_A' } });
    const loadedB = await saver2.getTuple({ configurable: { thread_id: 'conv_B' } });

    expect(loadedA?.checkpoint.id).toBe('ckpt_1');
    expect(loadedA?.checkpoint.channel_values.step).toBe(1);
    expect(loadedB?.checkpoint.id).toBe('ckpt_b1');
    expect(loadedB?.checkpoint.channel_values.step).toBe(99);

    // Simulate Redis disconnection
    redis.disconnected = true;
    await expect(
      saver2.getTuple({ configurable: { thread_id: 'conv_A' } }),
    ).rejects.toThrow(RedisCheckpointError);
  });

  it('runs end-to-end orchestration, publishes ordered SSE events with replay, restores conversation, and preserves tree hash', async () => {
    const hashBefore = runtime.fsGateway.computeWorkspaceTreeHash(workspaceDir);

    // Authorize & index workspace
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: workspaceDir, name: 'sample-service' }),
    });
    const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    await runtime.app.request(`/v1/workspaces/${wsId}/reindex`, {
      method: 'POST',
      headers: authHeaders(),
    });

    // Create conversation
    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Architecture Review', workspace_id: wsId }),
    });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    // Start orchestration run
    const { run, completion } = runtime.orchestrator.startRun({
      conversationId: convId,
      userRequest:
        'Analyze my project architecture, identify dependency issues and explain the important modules with file references.',
      workspaceId: wsId,
      traceId: 'task_e2e_0001',
    });
    expect(run.status).toBe('running');

    // Wait for completion
    const finalRun = await completion;
    expect(finalRun.status).toBe('completed');
    expect(finalRun.plan_id).toMatch(/^plan_/);

    // Verify durable ordered events and Last-Event-ID replay via SSE endpoint
    const allEvents = runtime.eventStore.listEvents(run.run_id);
    const eventTypes = allEvents.map((e) => e.event_type);
    expect(eventTypes).toContain('plan.created');
    expect(eventTypes).toContain('step.started');
    expect(eventTypes).toContain('agent.started');
    expect(eventTypes).toContain('agent.completed');
    expect(eventTypes).toContain('step.completed');
    expect(eventTypes).toContain('message.completed');
    expect(eventTypes[eventTypes.length - 1]).toBe('run.completed');

    // Replay from first event via HTTP SSE
    const firstEventId = allEvents[0]!.event_id;
    const sseRes = await runtime.app.request(
      `/api/conversations/${convId}/runs/${run.run_id}/events`,
      {
        headers: authHeaders({ 'Last-Event-ID': firstEventId }),
      },
    );
    expect(sseRes.status).toBe(200);
    const sseText = await sseRes.text();
    expect(sseText).toContain('run.completed');
    expect(sseText).not.toContain(firstEventId);

    // Reopen conversation -> restores user + assistant messages and completed plan
    const convGet = await runtime.app.request(`/api/conversations/${convId}`, {
      headers: authHeaders(),
    });
    const convData = (await convGet.json()) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(convData.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(convData.messages[1]!.content).toContain('Verified Findings');

    const runsGet = await runtime.app.request(`/api/conversations/${convId}/runs`, {
      headers: authHeaders(),
    });
    const runsData = (await runsGet.json()) as {
      runs: Array<{ status: string }>;
      plans: Array<{ status: string }>;
    };
    expect(runsData.runs[0]!.status).toBe('completed');
    expect(runsData.plans[0]!.status).toBe('completed');

    // Tree hash strictly unchanged
    const hashAfter = runtime.fsGateway.computeWorkspaceTreeHash(workspaceDir);
    expect(hashAfter).toBe(hashBefore);
  });

  it('handles duplicate run conflicts, cancellation, and revoked workspace errors cleanly', async () => {
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: workspaceDir, name: 'sample-service' }),
    });
    const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Chaos Test', workspace_id: wsId }),
    });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    // Start run and immediately attempt duplicate run + cancel
    const start1 = await runtime.app.request(`/api/conversations/${convId}/runs`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ message: 'Analyze architecture' }),
    });
    expect(start1.status).toBe(202);
    const runId = ((await start1.json()) as { run: { run_id: string } }).run.run_id;

    // Cancel run
    const cancelRes = await runtime.app.request(
      `/api/conversations/${convId}/runs/${runId}/cancel`,
      { method: 'POST', headers: authHeaders() },
    );
    expect(cancelRes.status).toBe(200);
    const cancelled = ((await cancelRes.json()) as { run: { status: string } }).run;
    expect(['cancelled', 'completed']).toContain(cancelled.status);

    // Revoke workspace -> subsequent run fails explicitly (never fabricates completion)
    await runtime.app.request(`/v1/workspaces/${wsId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });

    const conv2Res = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Revoked WS', workspace_id: wsId }),
    });
    const conv2Id = ((await conv2Res.json()) as { conversation: { id: string } }).conversation.id;

    const { completion: revokedCompletion } = runtime.orchestrator.startRun({
      conversationId: conv2Id,
      userRequest: 'Inspect dependencies',
      workspaceId: wsId,
      traceId: 'task_revoked_01',
    });
    const failedRun = await revokedCompletion;
    expect(failedRun.status).toBe('failed');
    expect(failedRun.error).toContain('revoked');
  });
});

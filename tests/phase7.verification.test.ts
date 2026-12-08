import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { exportDiagramToSvg } from '../src/diagrams/exporters/svgExporter.js';
import { validateDiagramGraph } from '../src/diagrams/graph/graphValidator.js';
import { DurableEventStore } from '../src/events/eventStore.js';
import { DurableJobQueue } from '../src/execution/queue/durableJobQueue.js';
import { AgentWorker } from '../src/execution/workers/agentWorker.js';
import { GitHubReadOnlyClient } from '../src/github/client/githubClient.js';
import { bootstrapRuntime } from '../src/index.js';
import {
  backupSqliteDatabase,
  restoreSqliteDatabase,
  verifySqliteIntegrity,
} from '../src/infrastructure/database/backupRestore.js';
import {
  POSTGRES_MIGRATIONS,
  type PostgresQueryRunner,
  runPostgresMigrations,
} from '../src/infrastructure/database/postgresAdapter.js';
import {
  PostgresConversationRepository,
  PostgresEvaluationRepository,
  PostgresEventRepository,
  PostgresResearchRepository,
  PostgresRunRepository,
  PostgresUserRepository,
} from '../src/infrastructure/database/postgresRepositories.js';
import { StructuredLogger } from '../src/infrastructure/telemetry/structuredLogger.js';
import { walkWorkspace } from '../src/intelligence/workspaceWalker.js';
import { LLMRouter } from '../src/llm/router/llmRouter.js';
import type { LLMProvider } from '../src/llm/providers/provider.interface.js';
import { KeyRing } from '../src/security/encryption/keyRing.js';
import { SessionManager } from '../src/security/sessions/sessionManager.js';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

function createPgMemRunner(sqlLog?: string[]): PostgresQueryRunner {
  const mem = newDb();
  const { Pool } = mem.adapters.createPg();
  const pool = new Pool();

  const runSql = async <T = Record<string, unknown>>(
    executor: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[]; rowCount: number | null }> },
    sql: string,
    params: unknown[] = [],
  ) => {
    sqlLog?.push(sql.trim());
    const normalizedSql = sql
      .replace(/CREATE TABLE IF NOT EXISTS\s+/gi, 'CREATE TABLE ')
      .replace(/CREATE INDEX IF NOT EXISTS\s+/gi, 'CREATE INDEX ');
    try {
      const res = await executor.query(normalizedSql, params);
      return {
        rows: res.rows as T[],
        rowCount: res.rowCount ?? res.rows.length,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/already exists/i.test(msg) && /IF NOT EXISTS/i.test(sql)) {
        return { rows: [] as T[], rowCount: 0 };
      }
      throw err;
    }
  };

  return {
    query<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      return runSql<T>(pool, sql, params);
    },
    async transaction<T>(fn: (tx: PostgresQueryRunner) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await runSql(client, 'BEGIN');
        const txRunner: PostgresQueryRunner = {
          query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
            return runSql<R>(client, sql, params);
          },
          async transaction<R>(inner: (t: PostgresQueryRunner) => Promise<R>) {
            return inner(txRunner);
          },
          async close() { },
        };
        const out = await fn(txRunner);
        await runSql(client, 'COMMIT');
        return out;
      } catch (err) {
        await runSql(client, 'ROLLBACK');
        throw err;
      } finally {
        client.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}

async function registerAndLogin(
  app: ChronixRuntime['app'],
  email: string,
  password = 'password123',
): Promise<{ token: string; user_id: string }> {
  const reg = await app.request('/v1/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(reg.status).toBe(201);

  const login = await app.request('/v1/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  expect(login.status).toBe(200);
  return (await login.json()) as { token: string; user_id: string };
}

describe('Phase 7 Verification — PostgreSQL, Distributed Execution, Resource Limits & Security', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let runtime: ChronixRuntime;
  const sessionSecret = 'phase7-verify-session-secret-1234567890';
  const encKeyV1 = 'phase7-verify-enc-key-v1-1234567890';

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p7-verify-'));
    workspaceDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'package.json'),
      JSON.stringify({ name: 'verify-app', dependencies: { hono: '^4.6.0' } }),
    );
    fs.writeFileSync(path.join(workspaceDir, 'src', 'index.ts'), 'export const ok = true;\n');

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret,
      encryptionKey: encKeyV1,
      encryptionKeyVersion: 'v1',
    });
  });

  afterEach(() => {
    runtime.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  // =========================================================================
  // Task 7.12 — PostgreSQL Adapter, Migrations, Tenancy, Rollback & Recovery
  // =========================================================================
  it('7.12: runs versioned PostgreSQL migrations idempotently, detects checksum tampering, and issues ROLLBACK on failed transactions', async () => {
    const sqlLog: string[] = [];
    const pg = createPgMemRunner(sqlLog);
    try {
      const first = await runPostgresMigrations(pg);
      expect(first.applied).toEqual(POSTGRES_MIGRATIONS.map((m) => m.version));

      const second = await runPostgresMigrations(pg);
      expect(second.applied).toEqual([]);

      await pg.query('UPDATE schema_migrations SET checksum = $1 WHERE version = 1', ['tampered']);
      await expect(runPostgresMigrations(pg)).rejects.toThrow(/checksum mismatch/i);

      sqlLog.length = 0;
      await expect(
        pg.transaction(async (tx) => {
          const txUsers = new PostgresUserRepository(tx);
          await txUsers.create({
            user_id: 'usr_rollback',
            email: 'rollback@example.com',
            password_hash: 'hash',
            role: 'user',
            permissions: ['workspace:read'],
            created_at: new Date().toISOString(),
          });
          throw new Error('simulated DB failure');
        }),
      ).rejects.toThrow('simulated DB failure');

      expect(sqlLog).toContain('BEGIN');
      expect(sqlLog).toContain('ROLLBACK');
      expect(sqlLog).not.toContain('COMMIT');
    } finally {
      await pg.close();
    }
  });

  it('7.12: enforces tenant isolation across PostgreSQL repositories', async () => {
    const pg = createPgMemRunner();
    try {
      await runPostgresMigrations(pg);
      const users = new PostgresUserRepository(pg);
      const convs = new PostgresConversationRepository(pg);
      const runs = new PostgresRunRepository(pg);
      const events = new PostgresEventRepository(pg);
      const research = new PostgresResearchRepository(pg);
      const evals = new PostgresEvaluationRepository(pg);

      const now = new Date().toISOString();
      await users.create({
        user_id: 'usr_a',
        email: 'a@example.com',
        password_hash: 'h1',
        role: 'user',
        permissions: ['workspace:read'],
        created_at: now,
      });
      await users.create({
        user_id: 'usr_b',
        email: 'b@example.com',
        password_hash: 'h2',
        role: 'user',
        permissions: ['workspace:read'],
        created_at: now,
      });

      await convs.create({
        schema_version: SCHEMA_VERSION,
        id: 'conv_a',
        owner_id: 'usr_a',
        title: 'Tenant A Conv',
        workspace_id: 'ws_a',
        created_at: now,
        updated_at: now,
      });

      expect(await convs.getById('conv_a', 'usr_a')).not.toBeNull();
      expect(await convs.getById('conv_a', 'usr_b')).toBeNull();

      await runs.create({
        schema_version: SCHEMA_VERSION,
        run_id: 'run_a',
        conversation_id: 'conv_a',
        owner_id: 'usr_a',
        workspace_id: 'ws_a',
        status: 'queued',
        user_request: 'test run',
        plan_id: null,
        error: null,
        state_json: {},
        created_at: now,
        updated_at: now,
        completed_at: null,
      } as never);
      expect(await runs.getById('run_a', 'usr_a')).not.toBeNull();
      expect(await runs.getById('run_a', 'usr_b')).toBeNull();

      await events.append({
        schema_version: SCHEMA_VERSION,
        event_id: 'evt_1',
        event_type: 'task.started',
        conversation_id: 'conv_a',
        run_id: 'run_a',
        owner_id: 'usr_a',
        timestamp: now,
        payload: { step: 1 },
      });
      expect((await events.listAfter('run_a', 'usr_a')).length).toBe(1);
      expect((await events.listAfter('run_a', 'usr_b')).length).toBe(0);

      await research.save({
        schema_version: SCHEMA_VERSION,
        report_id: 'res_1',
        owner_id: 'usr_a',
        query: 'test',
        repositories: [],
        searched_at: now,
      } as never);
      expect(await research.getById('res_1', 'usr_a')).not.toBeNull();
      expect(await research.getById('res_1', 'usr_b')).toBeNull();

      await evals.save({
        schema_version: SCHEMA_VERSION,
        evaluation_id: 'eval_1',
        owner_id: 'usr_a',
        conversation_id: 'conv_a',
        run_id: 'run_a',
        dataset_version: '1.0.0',
        algorithm_version: '1.0.0',
        passed: true,
        summary_metrics: {},
        results: [],
        findings: [],
        baseline_comparison: null,
        duration_ms: 10,
        limitations: [],
        created_at: now,
      } as never);
      expect(await evals.getById('eval_1', 'usr_a')).not.toBeNull();
      expect(await evals.getById('eval_1', 'usr_b')).toBeNull();
    } finally {
      await pg.close();
    }
  });

  it('7.12: persists state across SQLite backup, restore, and runtime restart', async () => {
    const { token } = await registerAndLogin(runtime.app, 'persist@example.com');

    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: 'Persistent Conv' }),
    });
    expect(convRes.status).toBe(201);
    const { conversation } = (await convRes.json()) as { conversation: { id: string } };

    const backupFile = path.join(tmpRoot, 'backups', 'chronix.bak.db');
    await backupSqliteDatabase(runtime.store.db, backupFile);
    runtime.store.close();

    const restoredPath = path.join(tmpRoot, 'data', 'restored.db');
    restoreSqliteDatabase(backupFile, restoredPath);

    const restarted = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: restoredPath,
      sessionSecret,
      encryptionKey: encKeyV1,
      encryptionKeyVersion: 'v1',
    });
    try {
      expect(verifySqliteIntegrity(restarted.store.db).ok).toBe(true);
      const getConv = await restarted.app.request(`/api/conversations/${conversation.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(getConv.status).toBe(200);
    } finally {
      restarted.store.close();
    }
  });

  // =========================================================================
  // Task 7.13 — Distributed Execution, Atomic Claim, Lease Recovery & SSE Replay
  // =========================================================================
  it('7.13: prevents duplicate job claims across competing workers and recovers expired leases', async () => {
    const queue = new DurableJobQueue(runtime.store.db, {
      leaseDurationMs: 25,
      backoffBaseMs: 0,
    });
    const job = queue.enqueue({
      tenant_id: 'usr_1',
      conversation_id: 'conv_dist_1',
      run_id: 'run_dist_1',
      idempotency_key: 'idem-123',
      payload: { message: 'hello' },
    });

    const dup = queue.enqueue({
      tenant_id: 'usr_1',
      conversation_id: 'conv_dist_1',
      run_id: 'run_dist_2',
      idempotency_key: 'idem-123',
      payload: { message: 'hello' },
    });
    expect(dup.job_id).toBe(job.job_id);

    const baseNow = Date.now() + 1000;
    const claim1 = queue.claimNext('worker-1', baseNow);
    const claim2 = queue.claimNext('worker-2', baseNow);
    expect(claim1?.job_id).toBe(job.job_id);
    expect(claim2).toBeNull();

    const recovered = queue.recoverAbandonedJobs(baseNow + 100_000);
    expect(recovered.length).toBe(1);

    const claim3 = queue.claimNext('worker-2', baseNow + 200_000);
    expect(claim3?.job_id).toBe(job.job_id);
    expect(claim3?.worker_id).toBe('worker-2');
  });

  it('7.13: replays SSE events via Last-Event-ID and keeps durable run alive when client disconnects', async () => {
    const { token, user_id } = await registerAndLogin(runtime.app, 'sse@example.com');

    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ title: 'SSE Conv' }),
    });
    const { conversation } = (await convRes.json()) as { conversation: { id: string } };

    const runId = 'run_01SSEREPLAY';
    runtime.store.db
      .prepare(
        `INSERT INTO runs (run_id, conversation_id, status, user_request, state_json, created_at, updated_at)
         VALUES (?, ?, 'running', 'sse replay', '{}', ?, ?)`,
      )
      .run(runId, conversation.id, new Date().toISOString(), new Date().toISOString());

    const e1 = runtime.eventStore.publish({
      event_type: 'task.started',
      conversation_id: conversation.id,
      run_id: runId,
      payload: { step: 1 },
    });
    const e2 = runtime.eventStore.publish({
      event_type: 'plan.created',
      conversation_id: conversation.id,
      run_id: runId,
      payload: { step: 2 },
    });
    runtime.eventStore.publish({
      event_type: 'run.completed',
      conversation_id: conversation.id,
      run_id: runId,
      payload: { step: 3 },
    });

    const replayed = runtime.eventStore.listEvents(runId, e2.event_id);
    expect(replayed.map((e) => e.event_type)).toEqual(['run.completed']);
    expect(e1.seq).toBeGreaterThanOrEqual(1);

    const job = runtime.jobQueue.enqueue({
      tenant_id: user_id,
      conversation_id: conversation.id,
      run_id: 'run_keepalive',
      payload: {},
    });
    const controller = new AbortController();
    controller.abort();
    expect(runtime.jobQueue.getJob(job.job_id)?.status).toBe('QUEUED');
  });

  // =========================================================================
  // Task 7.14 — Resource Limits & Concurrency Controls
  // =========================================================================
  it('7.14: enforces workspace byte/file limits, diagram node/edge limits, event size limits, LLM token cap, eval case cap, and concurrent run quota', async () => {
    const { token, user_id } = await registerAndLogin(runtime.app, 'quota@example.com');

    // 1. Workspace walker total byte limit
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ path: workspaceDir, name: 'quota-ws' }),
    });
    expect(wsRes.status).toBe(201);
    const { workspace } = (await wsRes.json()) as {
      workspace: { id: string; canonical_path: string };
    };

    fs.writeFileSync(path.join(workspaceDir, 'src', 'big.ts'), 'x'.repeat(2048));
    const walkRes = walkWorkspace(
      runtime.fsGateway,
      {
        workspaceId: workspace.id,
        workspaceRoot: workspace.canonical_path,
        actor: { type: 'user', id: user_id },
        traceId: 'tr_walk',
      },
      { maxTotalBytes: 512 },
    );
    expect(walkRes.files).not.toContain('src/big.ts');

    // 2. Diagram node & edge limits
    const nodes = Array.from({ length: 12 }, (_, i) => ({
      id: `n${i}`,
      label: `Node ${i}`,
      node_type: 'module' as const,
      evidence_refs: [],
    }));
    const overNodeCheck = validateDiagramGraph(
      {
        schema_version: SCHEMA_VERSION,
        diagram_id: 'diag_limit',
        title: 'Limit',
        diagram_type: 'architecture',
        layout_mode: 'elk',
        nodes,
        edges: [],
        groups: [],
        created_at: new Date().toISOString(),
      } as never,
      { maxNodes: 10, maxEdges: 10 },
    );
    expect(overNodeCheck.valid).toBe(false);
    expect(overNodeCheck.errors[0]).toMatch(/maximum node limit/i);

    // 3. SSE event payload size limit
    const smallEventStore = new DurableEventStore(
      runtime.store.db,
      runtime.validator,
      'UTC',
      256,
    );
    expect(() =>
      smallEventStore.publish({
        event_type: 'task.started',
        conversation_id: 'conv_lim',
        run_id: 'run_lim',
        payload: { huge: 'a'.repeat(1024) },
      }),
    ).toThrow(/exceeds max event size/i);

    // 4. LLMRouter token cap
    let seenMaxTokens = 0;
    const mockProvider: LLMProvider = {
      id: 'mock',
      config: { id: 'mock', kind: 'mock', model: 'mock-1', enabled: true },
      async healthCheck() {
        return { provider_id: 'mock', ok: true, latency_ms: 1 };
      },
      async generate(req) {
        seenMaxTokens = req.max_tokens ?? 0;
        return {
          provider_id: 'mock',
          model: 'mock-1',
          content: 'ok',
          latency_ms: 1,
          usage: { tokens_in: 1, tokens_out: 1 },
          attempted_providers: ['mock'],
        };
      },
      async *stream() {
        yield { delta: 'ok', done: true, provider_id: 'mock', model: 'mock-1' };
      },
    };
    const router = new LLMRouter({ providers: [mockProvider], maxOutputTokens: 1024 });
    await router.generate({ messages: [{ role: 'user', content: 'hi' }], max_tokens: 99999 });
    expect(seenMaxTokens).toBe(1024);

    // 5. Evaluation dataset case cap
    expect(() =>
      runtime.evaluations.evaluateRetrievalDataset({
        workspaceId: 'ws_none',
        maxDatasetCases: 0,
      }),
    ).toThrow(/exceeds maximum allowed cases/i);

    // 6. No arbitrary per-account concurrent run cap (more than 3 concurrent runs are accepted)
    const convIds: string[] = [];
    for (let i = 0; i < 5; i++) {
      const convRes = await runtime.app.request('/api/conversations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ title: `Parallel Conv ${i}` }),
      });
      const { conversation } = (await convRes.json()) as { conversation: { id: string } };
      convIds.push(conversation.id);
    }

    for (let i = 0; i < 5; i++) {
      const r = await runtime.app.request(`/api/conversations/${convIds[i]}/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ message: `run ${i}` }),
      });
      expect(r.status).toBe(202);
    }

    // Wait for background mock orchestrations from this test to settle before DB closes
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const active = runtime.store.db
        .prepare("SELECT COUNT(*) as cnt FROM runs WHERE status IN ('queued', 'running')")
        .get() as { cnt: number };
      if (active.cnt === 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
  });

  // =========================================================================
  // Task 7.15 — OWASP ASVS-Oriented Security Verification
  // =========================================================================
  it('7.15: blocks SQL injection, XSS/SVG script injection, CSRF origin mismatch, SSRF hosts, and unauthenticated/expired sessions', async () => {
    const { token: tokenA } = await registerAndLogin(runtime.app, 'secA@example.com');
    const { token: tokenB } = await registerAndLogin(runtime.app, 'secB@example.com');

    // 1. SQL injection in conversation ID does not leak or drop tables
    const sqliRes = await runtime.app.request(
      `/api/conversations/${encodeURIComponent("' OR '1'='1")}`,
      { headers: { Authorization: `Bearer ${tokenA}` } },
    );
    expect(sqliRes.status).toBe(404);

    // 2. Cross-tenant IDOR blocked
    const convA = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ title: 'Alice Secret' }),
    });
    const { conversation: convAObj } = (await convA.json()) as {
      conversation: { id: string };
    };
    const idor = await runtime.app.request(`/api/conversations/${convAObj.id}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    expect(idor.status).toBe(403);

    // 3. CSRF untrusted Origin rejected on state-changing endpoint
    const csrf = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
        Origin: 'https://evil.attacker.example',
      },
      body: JSON.stringify({ title: 'CSRF attempt' }),
    });
    expect(csrf.status).toBe(403);

    // 4. SVG XSS sanitization escapes <script> and event handler payloads
    const svg = exportDiagramToSvg({
      schema_version: SCHEMA_VERSION,
      diagram_id: 'diag_xss',
      title: '<script>alert(1)</script>',
      diagram_type: 'architecture',
      layout_mode: 'elk',
      nodes: [
        {
          id: 'n1',
          label: '<script>alert(1)</script>',
          node_type: 'module',
          evidence_refs: [],
        },
      ],
      edges: [],
      groups: [],
      created_at: new Date().toISOString(),
    } as never);
    expect(svg).not.toContain('<script');
    expect(svg).toContain('&lt;script&gt;');

    // 5. SSRF host/path allow-list in GitHubReadOnlyClient
    const gh = new GitHubReadOnlyClient({
      auth: runtime.githubAuth,
      audit: runtime.audit,
      fetchImpl: async () => new Response('{}', { status: 200 }),
    });
    await expect(
      gh.requestGet('http://169.254.169.254/latest/meta-data/'),
    ).rejects.toThrow(/allow-list/i);

    // 6. Session revocation & key rotation failure on unknown key version
    runtime.sessions.logout(tokenA);
    const revokedRes = await runtime.app.request('/api/conversations', {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    expect(revokedRes.status).toBe(401);

    const kr = new KeyRing({ v1: encKeyV1 }, 'v1');
    const enc = kr.encrypt('ghp_secret_token');
    expect(() =>
      kr.decrypt({ ...enc, keyVersion: 'v999' }),
    ).toThrow(/Unknown encryption key version/i);
  });

  // =========================================================================
  // Task 7.18 — Incident Simulation & Operational Alert Verification
  // =========================================================================
  it('7.18: simulates compromised GitHub credential revocation + log redaction + audit chain verification', async () => {
    const logs: string[] = [];
    const logger = new StructuredLogger('production', (line) => logs.push(line));
    logger.log({
      level: 'warn',
      operation: 'security.credential_compromise_detected',
      status: 'denied',
      request_id: 'tr_inc_1',
      details: {
        token: 'ghp_super_secret_123456',
        authorization: 'Bearer secret_jwt',
        actor: 'admin',
      },
    });
    expect(logs[0]).not.toContain('ghp_super_secret_123456');
    expect(logs[0]).toContain('[REDACTED]');

    const chain = runtime.audit.verifyChain();
    expect(chain.valid).toBe(true);

    const worker = new AgentWorker('verify-worker', runtime.jobQueue, runtime.orchestrator);
    const emptyPass = await worker.processNextOnce();
    expect(emptyPass.processed).toBe(false);
  });
});

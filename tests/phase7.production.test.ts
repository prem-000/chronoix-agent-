import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { AgentWorker } from '../src/execution/workers/agentWorker.js';
import { bootstrapRuntime } from '../src/index.js';
import { validateEnvConfig } from '../src/infrastructure/config/envConfig.js';
import {
  backupSqliteDatabase,
  restoreSqliteDatabase,
  verifySqliteIntegrity,
} from '../src/infrastructure/database/backupRestore.js';
import { StructuredLogger } from '../src/infrastructure/telemetry/structuredLogger.js';

describe('Phase 7 — Production Readiness, Security, Tenancy & Recovery', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let runtime: ChronixRuntime;
  const sessionSecret = 'phase7-session-secret-1234567890';
  const encKeyV1 = 'phase7-encryption-key-v1-1234567890';

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p7-test-'));
    workspaceDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(workspaceDir, 'package.json'),
      JSON.stringify({ name: 'prod-app', dependencies: { hono: '^4.6.0' } }),
    );
    fs.writeFileSync(path.join(workspaceDir, 'src', 'index.ts'), 'export const v = 1;\n');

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

  it('validates production env config requirements and enforces key separation', () => {
    expect(() =>
      validateEnvConfig({ APP_ENV: 'production' }),
    ).toThrow(/CHRONIX_SESSION_SECRET/);

    const cfg = validateEnvConfig({
      APP_ENV: 'production',
      CHRONIX_SESSION_SECRET: 'sess-secret-1234567890',
      CHRONIX_ENCRYPTION_KEY: 'enc-key-1234567890',
    });
    expect(cfg.sessionSecret).not.toBe(cfg.encryptionKey);
    expect(cfg.localAgentToken).not.toBe(cfg.sessionSecret);
  });

  it('handles user registration, login, HttpOnly cookie, session rotation, and logout', async () => {
    const reg = await runtime.app.request('/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password123' }),
    });
    expect(reg.status).toBe(201);

    const login = await runtime.app.request('/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com', password: 'password123' }),
    });
    expect(login.status).toBe(200);
    expect(login.headers.get('Set-Cookie')).toContain('HttpOnly');
    expect(login.headers.get('Set-Cookie')).toContain('SameSite=Lax');
    const loginBody = (await login.json()) as { token: string; user_id: string };

    // Rotate session -> old token must be rejected, new token accepted
    const rot = await runtime.app.request('/v1/auth/rotate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${loginBody.token}` },
    });
    expect(rot.status).toBe(200);
    const rotBody = (await rot.json()) as { token: string };
    expect(rotBody.token).not.toBe(loginBody.token);

    const oldRes = await runtime.app.request('/v1/workspaces', {
      headers: { Authorization: `Bearer ${loginBody.token}` },
    });
    expect(oldRes.status).toBe(401);

    const newRes = await runtime.app.request('/v1/workspaces', {
      headers: { Authorization: `Bearer ${rotBody.token}` },
    });
    expect(newRes.status).toBe(200);

    // Logout revokes token
    await runtime.app.request('/v1/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${rotBody.token}` },
    });
    const postLogout = await runtime.app.request('/v1/workspaces', {
      headers: { Authorization: `Bearer ${rotBody.token}` },
    });
    expect(postLogout.status).toBe(401);
  });

  it('enforces strict tenant isolation (blocks cross-user IDOR across workspaces, conversations, runs, and credentials)', async () => {
    runtime.sessions.registerUser({ email: 'userA@example.com', password: 'password123' });
    runtime.sessions.registerUser({ email: 'userB@example.com', password: 'password123' });
    const sessA = runtime.sessions.login({ email: 'userA@example.com', password: 'password123' });
    const sessB = runtime.sessions.login({ email: 'userB@example.com', password: 'password123' });

    // User A creates workspace, conversation, and connects GitHub token
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: workspaceDir, name: 'alice-ws' }),
    });
    expect(wsRes.status).toBe(201);
    const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Alice Private Conv', workspace_id: wsId }),
    });
    expect(convRes.status).toBe(201);
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    await runtime.app.request('/v1/github/connect', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessA.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token: 'github_pat_alice_secret_12345' }),
    });

    // User B lists workspaces/conversations/github -> sees none of User A's resources
    const bListWs = await runtime.app.request('/v1/workspaces', {
      headers: { Authorization: `Bearer ${sessB.token}` },
    });
    expect(((await bListWs.json()) as { workspaces: unknown[] }).workspaces).toHaveLength(0);

    const bListConv = await runtime.app.request('/api/conversations', {
      headers: { Authorization: `Bearer ${sessB.token}` },
    });
    expect(((await bListConv.json()) as { conversations: unknown[] }).conversations).toHaveLength(0);

    const bGh = await runtime.app.request('/v1/github/status', {
      headers: { Authorization: `Bearer ${sessB.token}` },
    });
    expect(((await bGh.json()) as { connected: boolean }).connected).toBe(false);

    // Direct IDOR attempts by User B -> all rejected with 403
    expect(
      (
        await runtime.app.request(`/v1/workspaces/${wsId}`, {
          headers: { Authorization: `Bearer ${sessB.token}` },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await runtime.app.request(`/v1/workspaces/${wsId}/file?path=package.json`, {
          headers: { Authorization: `Bearer ${sessB.token}` },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await runtime.app.request(`/api/conversations/${convId}`, {
          headers: { Authorization: `Bearer ${sessB.token}` },
        })
      ).status,
    ).toBe(403);

    expect(
      (
        await runtime.app.request(`/api/conversations/${convId}/runs`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${sessB.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ message: 'steal data' }),
        })
      ).status,
    ).toBe(403);
  });

  it('supports AES-256-GCM key rotation and redacts secrets in structured logs', () => {
    runtime.githubAuth.connectToken('github_pat_rotate_me_9999', [], 'task_rot', 'usr_1');
    expect(runtime.githubAuth.getStatus('usr_1').key_version).toBe('v1');

    // Add v2 key and rotate stored credentials
    runtime.keyRing.addKey('v2', 'phase7-encryption-key-v2-abcdef', true);
    const rotatedCount = runtime.githubAuth.rotateCredentials();
    expect(rotatedCount).toBe(1);
    expect(runtime.githubAuth.getStatus('usr_1').key_version).toBe('v2');
    expect(runtime.githubAuth.getDecryptedToken('usr_1')).toBe('github_pat_rotate_me_9999');

    // Structured logger never leaks tokens or passwords
    const lines: string[] = [];
    const logger = new StructuredLogger('production', (l) => lines.push(l));
    logger.log({
      level: 'security',
      operation: 'auth.check',
      status: 'denied',
      details: {
        password: 'supersecretpassword',
        authorization: 'Bearer tok_1234567890',
        note: 'Attempted with github_pat_leak1234567890',
      },
    });
    expect(lines[0]).not.toContain('supersecretpassword');
    expect(lines[0]).not.toContain('tok_1234567890');
    expect(lines[0]).not.toContain('github_pat_leak1234567890');
  });

  it('enforces security headers, body size limits, rate limits, and readiness checks', async () => {
    const ready = await runtime.app.request('/v1/ready');
    expect(ready.status).toBe(200);
    expect(ready.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(ready.headers.get('X-Frame-Options')).toBe('DENY');

    // Oversized Content-Length -> 413
    const oversized = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessionSecret}`,
        'Content-Length': String(10 * 1024 * 1024),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: workspaceDir }),
    });
    expect(oversized.status).toBe(413);

    // Rate limiting -> 429 with Retry-After
    expect(() => {
      for (let i = 0; i < 5; i++) {
        runtime.rateLimiter.consume('test-bucket', { windowMs: 60_000, maxRequests: 3 });
      }
    }).toThrow(/Rate limit exceeded/);
  });

  it('handles atomic worker claiming, lease expiration recovery, dead-letter queue, and SQLite backup/restore', async () => {
    // 1. Idempotent enqueue + competing workers
    const job1 = runtime.jobQueue.enqueue({
      tenant_id: 'local_user',
      conversation_id: 'conv_1',
      run_id: 'run_1',
      idempotency_key: 'idem_001',
      payload: { userRequest: 'test' },
      max_attempts: 2,
    });
    const jobDup = runtime.jobQueue.enqueue({
      tenant_id: 'local_user',
      conversation_id: 'conv_1',
      run_id: 'run_1',
      idempotency_key: 'idem_001',
      payload: { userRequest: 'test' },
    });
    expect(jobDup.job_id).toBe(job1.job_id);

    const baseNow = Date.now() + 1000;
    const claimedA = runtime.jobQueue.claimNext('worker-A', baseNow);
    const claimedB = runtime.jobQueue.claimNext('worker-B', baseNow);
    expect(claimedA?.job_id).toBe(job1.job_id);
    expect(claimedB).toBeNull();

    // 2. Lease expiration -> recovered for retry, then dead-lettered on second failure
    const recovered = runtime.jobQueue.recoverAbandonedJobs(baseNow + 100_000);
    expect(recovered).toHaveLength(1);
    expect(recovered[0]!.status).toBe('RETRY_WAIT');

    const reclaimed = runtime.jobQueue.claimNext('worker-B', baseNow + 200_000);
    expect(reclaimed?.attempts).toBe(2);
    runtime.jobQueue.failOrRetry(job1.job_id, 'Fatal error', true, baseNow + 200_000);
    expect(runtime.jobQueue.listDeadLetters()).toHaveLength(1);

    // 3. AgentWorker processes a real conversation job end-to-end
    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sessionSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Worker Job', workspace_id: null }),
    });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    const queuedJob = runtime.jobQueue.enqueue({
      tenant_id: 'local_user',
      conversation_id: convId,
      run_id: 'run_worker_1',
      payload: { userRequest: 'Check workspace status', workspaceId: null },
    });
    const worker = new AgentWorker('worker-1', runtime.jobQueue, runtime.orchestrator);
    const processed = await worker.processNextOnce();
    expect(processed.processed).toBe(true);
    // A planner-only run without a workspace performs no executable work.
    expect(runtime.jobQueue.getJob(queuedJob.job_id)?.status).toBe('FAILED');

    // 4. Online SQLite backup, integrity check, and restore
    const backupPath = path.join(tmpRoot, 'backups', 'chronix-backup.db');
    const backupInfo = await backupSqliteDatabase(runtime.store.db, backupPath);
    expect(backupInfo.size_bytes).toBeGreaterThan(0);
    expect(verifySqliteIntegrity(runtime.store.db).ok).toBe(true);

    const restoredPath = path.join(tmpRoot, 'restored', 'chronix.db');
    restoreSqliteDatabase(backupPath, restoredPath);
    expect(fs.existsSync(restoredPath)).toBe(true);
  });
});

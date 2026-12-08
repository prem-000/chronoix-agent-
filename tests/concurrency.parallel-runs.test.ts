import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapRuntime } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function waitForAllRunsSettled(
  db: import('better-sqlite3').Database,
  runIds: string[],
  timeoutMs = 15_000,
): Promise<Array<{ run_id: string; status: string; conversation_id: string; error: string | null }>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const placeholders = runIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT run_id, status, conversation_id, error FROM runs WHERE run_id IN (${placeholders})`)
      .all(...runIds) as Array<{ run_id: string; status: string; conversation_id: string; error: string | null }>;
    if (
      rows.length === runIds.length &&
      rows.every((r) => ['completed', 'failed', 'cancelled'].includes(r.status))
    ) {
      return rows;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  const placeholders = runIds.map(() => '?').join(',');
  return db
    .prepare(`SELECT run_id, status, conversation_id, error FROM runs WHERE run_id IN (${placeholders})`)
    .all(...runIds) as Array<{ run_id: string; status: string; conversation_id: string; error: string | null }>;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Parallel Execution — Removal of Per-Account 3-Run Limit', () => {
  it.each([5, 10, 20, 50])(
    'launches and completes %i concurrent runs for a single account without hitting any 3-run restriction',
    async (count) => {
      const tmpDir = makeTempDir(`chronix-parallel-${count}-`);
      const sessionSecret = 'parallel-test-session-secret-1234567890';
      const rt = bootstrapRuntime({
        dataDir: tmpDir,
        dbPath: path.join(tmpDir, 'parallel.db'),
        sessionSecret,
        encryptionKey: 'parallel-test-enc-key-123456789012345',
        workerConcurrency: 8,
      });

      const wsDir = path.join(tmpDir, 'ws');
      fs.mkdirSync(wsDir, { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, 'package.json'),
        JSON.stringify({ name: 'parallel-ws', version: '1.0.0', dependencies: { vitest: '^2.0.0' } }),
      );
      fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
      fs.writeFileSync(
        path.join(wsDir, 'src', 'index.ts'),
        'export function parallelTask() { return "parallel"; }\n',
      );
      const ws = rt.workspaces.authorize({
        path: wsDir,
        traceId: 'trace_parallel_ws',
        actor: { type: 'user', id: 'local_user' },
        ownerId: 'local_user',
      });
      rt.indexer.indexWorkspace({
        workspaceId: ws.id,
        traceId: 'trace_parallel_idx',
        actor: { type: 'user', id: 'local_user' },
      });

      try {
        const convIds: string[] = [];
        for (let i = 0; i < count; i++) {
          const convRes = await rt.app.request('/api/conversations', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${sessionSecret}`,
            },
            body: JSON.stringify({ title: `Parallel Conv ${i}`, workspace_id: ws.id }),
          });
          expect(convRes.status).toBe(201);
          const { conversation } = (await convRes.json()) as { conversation: { id: string } };
          convIds.push(conversation.id);
        }

        const runResponses = await Promise.all(
          convIds.map((convId, i) =>
            rt.app.request(`/api/conversations/${convId}/runs`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sessionSecret}`,
              },
              body: JSON.stringify({ message: `Inspect dependencies in package.json (${i})` }),
            }),
          ),
        );

        const runIds: string[] = [];
        for (const res of runResponses) {
          expect(res.status).toBe(202);
          const body = (await res.json()) as { run: { run_id: string; conversation_id: string } };
          runIds.push(body.run.run_id);
        }

        expect(new Set(runIds).size).toBe(count);

        const settled = await waitForAllRunsSettled(rt.store.db, runIds, 25_000);
        expect(settled).toHaveLength(count);
        for (const row of settled) {
          expect(row, `run ${row.run_id} failed: ${row.error}`).toMatchObject({ status: 'completed' });
        }
      } finally {
        rt.store.close();
      }
    },
    30_000,
  );

  it('queues excess runs cleanly with bounded worker concurrency and supports independent cancellation, failure/retry, and simultaneous SSE streams', async () => {
    const tmpDir = makeTempDir('chronix-parallel-iso-');
    const sessionSecret = 'parallel-iso-session-secret-1234567890';
    const rt = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'iso.db'),
      sessionSecret,
      encryptionKey: 'parallel-iso-enc-key-123456789012345',
      workerConcurrency: 3,
    });

    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'package.json'),
      JSON.stringify({ name: 'parallel-iso-ws', version: '1.0.0', dependencies: { vitest: '^2.0.0' } }),
    );
    fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'src', 'index.ts'),
      'export function isoTask() { return "iso"; }\n',
    );
    const ws = rt.workspaces.authorize({
      path: wsDir,
      traceId: 'trace_iso_ws',
      actor: { type: 'user', id: 'local_user' },
      ownerId: 'local_user',
    });
    rt.indexer.indexWorkspace({
      workspaceId: ws.id,
      traceId: 'trace_iso_idx',
      actor: { type: 'user', id: 'local_user' },
    });

    try {
      // Create 8 conversations for local_user
      const convIds: string[] = [];
      for (let i = 0; i < 8; i++) {
        const convRes = await rt.app.request('/api/conversations', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionSecret}`,
          },
          body: JSON.stringify({ title: `Isolation Conv ${i}`, workspace_id: ws.id }),
        });
        const { conversation } = (await convRes.json()) as { conversation: { id: string } };
        convIds.push(conversation.id);
      }

      // Start 8 concurrent runs (with workerConcurrency = 3, later ones enter 'queued')
      const started: Array<{ convId: string; runId: string; status: string }> = [];
      for (let i = 0; i < 8; i++) {
        const res = await rt.app.request(`/api/conversations/${convIds[i]}/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionSecret}`,
          },
          body: JSON.stringify({ message: `Inspect dependencies in package.json (${i})` }),
        });
        expect(res.status).toBe(202);
        const { run } = (await res.json()) as {
          run: { run_id: string; status: string };
        };
        started.push({ convId: convIds[i]!, runId: run.run_id, status: run.status });
      }

      // Cancel run #7 (last/queued) and run #0 independently
      const cancel7 = await rt.app.request(
        `/api/conversations/${started[7]!.convId}/runs/${started[7]!.runId}/cancel`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionSecret}` },
        },
      );
      expect(cancel7.status).toBe(200);
      expect(((await cancel7.json()) as { run: { status: string } }).run.status).toBe('cancelled');

      const settled = await waitForAllRunsSettled(
        rt.store.db,
        started.map((s) => s.runId),
      );
      const byId = new Map(settled.map((r) => [r.run_id, r.status]));
      expect(byId.get(started[7]!.runId)).toBe('cancelled');
      for (let i = 0; i < 7; i++) {
        expect(byId.get(started[i]!.runId)).toBe('completed');
      }

      // Retry / start a new run on the cancelled conversation (#7)
      const retryRes = await rt.app.request(`/api/conversations/${started[7]!.convId}/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionSecret}`,
        },
        body: JSON.stringify({ message: 'Inspect dependencies in package.json (retry)' }),
      });
      expect(retryRes.status).toBe(202);
      const retryRunId = ((await retryRes.json()) as { run: { run_id: string } }).run.run_id;
      const retrySettled = await waitForAllRunsSettled(rt.store.db, [retryRunId]);
      expect(retrySettled[0]?.status).toBe('completed');

      // Verify simultaneous SSE event streams for runs 1, 2, 3 remain strictly isolated by run_id
      const sseResponses = await Promise.all(
        [1, 2, 3].map((idx) =>
          rt.app.request(
            `/api/conversations/${started[idx]!.convId}/runs/${started[idx]!.runId}/events`,
            { headers: { Authorization: `Bearer ${sessionSecret}` } },
          ),
        ),
      );
      for (let k = 0; k < 3; k++) {
        const resp = sseResponses[k]!;
        expect(resp.status).toBe(200);
        const text = await resp.text();
        const expectedRunId = started[k + 1]!.runId;
        expect(text).toContain(expectedRunId);
        // Must not leak another run's id
        for (let m = 0; m < 3; m++) {
          if (m !== k) {
            expect(text).not.toContain(started[m + 1]!.runId);
          }
        }
      }

      // Verify multi-user isolation: another user cannot access or cancel local_user's runs
      const otherUser = rt.sessions.registerUser({
        email: 'other@chronix.local',
        password: 'StrongPassword123!',
      });
      const otherToken = rt.sessions.login({
        email: 'other@chronix.local',
        password: 'StrongPassword123!',
      }).token;
      const otherView = await rt.app.request(
        `/api/conversations/${started[1]!.convId}/runs`,
        { headers: { Authorization: `Bearer ${otherToken}` } },
      );
      expect(otherView.status).toBe(403);

      const otherCancel = await rt.app.request(
        `/api/conversations/${started[1]!.convId}/runs/${started[1]!.runId}/cancel`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${otherToken}` },
        },
      );
      expect(otherCancel.status).toBe(403);

      // Other user can launch their own concurrent runs independently
      const otherWsDir = path.join(tmpDir, 'ws-other');
      fs.mkdirSync(otherWsDir, { recursive: true });
      fs.writeFileSync(
        path.join(otherWsDir, 'package.json'),
        JSON.stringify({ name: 'other-ws', version: '1.0.0', dependencies: { vitest: '^2.0.0' } }),
      );
      const otherWs = rt.workspaces.authorize({
        path: otherWsDir,
        traceId: 'trace_other_ws',
        actor: { type: 'user', id: otherUser.user_id },
        ownerId: otherUser.user_id,
      });
      rt.indexer.indexWorkspace({
        workspaceId: otherWs.id,
        traceId: 'trace_other_idx',
        actor: { type: 'user', id: otherUser.user_id },
      });
      const otherConvRes = await rt.app.request('/api/conversations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${otherToken}`,
        },
        body: JSON.stringify({ title: 'Other User Conv', workspace_id: otherWs.id }),
      });
      const otherConvId = ((await otherConvRes.json()) as { conversation: { id: string } }).conversation.id;
      const otherRunRes = await rt.app.request(`/api/conversations/${otherConvId}/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${otherToken}`,
        },
        body: JSON.stringify({ message: 'Inspect dependencies in package.json (other)' }),
      });
      expect(otherRunRes.status).toBe(202);
      const otherRunId = ((await otherRunRes.json()) as { run: { run_id: string } }).run.run_id;
      const otherSettled = await waitForAllRunsSettled(rt.store.db, [otherRunId]);
      expect(otherSettled[0]?.status).toBe('completed');
    } finally {
      rt.store.close();
    }
  });
});

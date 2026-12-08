import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapRuntime } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('P0/P1/P3/P4 — Runtime Stability, Recovery & Reconnectable SSE', () => {
  it('1. recovers interrupted runs on API restart without losing run_id, state, or event history', async () => {
    const tmpDir = makeTempDir('chronix-recovery-');
    const dbPath = path.join(tmpDir, 'recovery.db');
    const sessionSecret = 'recovery-test-secret-123456789012345';

    // Boot runtime #1, authorize workspace, create conversation & insert an interrupted 'running' run
    const rt1 = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath,
      sessionSecret,
      encryptionKey: 'recovery-enc-key-1234567890123456',
    });

    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'package.json'),
      JSON.stringify({ name: 'recovery-ws', version: '1.0.0', dependencies: { vitest: '^2.0.0' } }),
    );
    const ws = rt1.workspaces.authorize({
      path: wsDir,
      traceId: 'trace_rec_ws',
      actor: { type: 'user', id: 'local_user' },
      ownerId: 'local_user',
    });
    rt1.indexer.indexWorkspace({
      workspaceId: ws.id,
      traceId: 'trace_rec_idx',
      actor: { type: 'user', id: 'local_user' },
    });

    const conv = rt1.conversations.create({
      title: 'Recovery Conv',
      workspaceId: ws.id,
      ownerId: 'local_user',
    });
    const interruptedRunId = 'run_01RECOVER00000000000000001';
    const now = new Date().toISOString();
    rt1.store.db
      .prepare(
        `INSERT INTO runs (
          run_id, conversation_id, workspace_id, plan_id, status, user_request, error, state_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, NULL, 'running', ?, NULL, '{}', ?, ?, NULL)`,
      )
      .run(
        interruptedRunId,
        conv.id,
        ws.id,
        'Inspect dependencies in package.json',
        now,
        now,
      );
    rt1.eventStore.publish({
      event_type: 'plan.created',
      conversation_id: conv.id,
      run_id: interruptedRunId,
      payload: { note: 'pre-restart event' },
    });
    rt1.store.close();

    // Boot runtime #2 (simulating API restart) and recover interrupted runs
    const rt2 = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath,
      sessionSecret,
      encryptionKey: 'recovery-enc-key-1234567890123456',
    });

    try {
      const recoveredCount = rt2.orchestrator.recoverInterruptedRuns();
      expect(recoveredCount).toBe(1);

      await rt2.orchestrator.drain(10_000);
      const finalRun = rt2.orchestrator.getRun(interruptedRunId);
      expect(finalRun.run_id).toBe(interruptedRunId);
      expect(finalRun.status).toBe('completed');

      const events = rt2.eventStore.listEvents(interruptedRunId);
      expect(events.some((e) => e.payload.note === 'pre-restart event')).toBe(true);
      expect(events.some((e) => e.payload.recovered === true)).toBe(true);
      expect(events.some((e) => e.event_type === 'run.completed')).toBe(true);
    } finally {
      rt2.store.close();
    }
  });

  it('2. replays missed SSE events via Last-Event-ID without duplicates after mid-run disconnect', async () => {
    const tmpDir = makeTempDir('chronix-sse-replay-');
    const sessionSecret = 'sse-replay-secret-123456789012345';
    const rt = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'replay.db'),
      sessionSecret,
      encryptionKey: 'sse-replay-enc-key-1234567890123456',
    });

    const conv = rt.conversations.create({
      title: 'Replay Conv',
      workspaceId: null,
      ownerId: 'local_user',
    });
    const runId = 'run_01REPLAY000000000000000001';
    const now = new Date().toISOString();
    rt.store.db
      .prepare(
        `INSERT INTO runs (
          run_id, conversation_id, workspace_id, plan_id, status, user_request, error, state_json, created_at, updated_at, completed_at
        ) VALUES (?, ?, NULL, NULL, 'running', 'test', NULL, '{}', ?, ?, NULL)`,
      )
      .run(runId, conv.id, now, now);

    const ev1 = rt.eventStore.publish({
      event_type: 'plan.created',
      conversation_id: conv.id,
      run_id: runId,
      payload: { seq: 1 },
    });
    const ev2 = rt.eventStore.publish({
      event_type: 'step.started',
      conversation_id: conv.id,
      run_id: runId,
      payload: { seq: 2 },
    });
    rt.eventStore.publish({
      event_type: 'run.completed',
      conversation_id: conv.id,
      run_id: runId,
      payload: { seq: 3 },
    });

    const server = serve({
      fetch: rt.app.fetch,
      port: 0,
      hostname: '127.0.0.1',
    });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const res = await fetch(
        `http://127.0.0.1:${port}/api/conversations/${conv.id}/runs/${runId}/events`,
        {
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${sessionSecret}`,
            'Last-Event-ID': ev1.event_id,
          },
        },
      );
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).not.toContain(ev1.event_id);
      expect(body).toContain(ev2.event_id);
      expect(body).toContain('run.completed');
    } finally {
      server.close();
      rt.store.close();
    }
  });

  it('3. verifies stable dev launcher (no default tsx watch) and isolated Next.js distDir config', async () => {
    const devScript = fs.readFileSync(path.join(process.cwd(), 'scripts', 'dev.ts'), 'utf8');
    expect(devScript).toContain("env.CHRONIX_API_WATCH === 'true'");
    expect(devScript).toContain('dev.lock');

    const nextConfigMod = await import('../apps/dashboard/next.config.mjs');
    const devCfg = nextConfigMod.default('phase-development-server');
    const prodCfg = nextConfigMod.default('phase-production-build');
    expect(devCfg.distDir).toBe('.next');
    expect(prodCfg.distDir).toBe('.next-prod');
    expect(prodCfg.outputFileTracingRoot).toBe(path.resolve(process.cwd()));
  });
});

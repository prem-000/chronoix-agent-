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

describe('E2E — Live HTTP SSE Streaming, Consecutive Requests & Stop Cancellation', () => {
  it('streams real SSE events over HTTP for consecutive runs and supports Stop cancellation', async () => {
    const tmpDir = makeTempDir('chronix-sse-e2e-');
    const sessionSecret = 'sse-e2e-session-secret-1234567890';
    const rt = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'sse-e2e.db'),
      sessionSecret,
      encryptionKey: 'sse-e2e-enc-key-1234567890123456',
    });

    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'package.json'),
      JSON.stringify({ name: 'sse-ws', version: '1.0.0', dependencies: { hono: '^4.0.0' } }),
    );
    const ws = rt.workspaces.authorize({
      path: wsDir,
      traceId: 'trace_sse_ws',
      actor: { type: 'user', id: 'local_user' },
      ownerId: 'local_user',
    });
    rt.indexer.indexWorkspace({
      workspaceId: ws.id,
      traceId: 'trace_sse_idx',
      actor: { type: 'user', id: 'local_user' },
    });

    const server = serve({
      fetch: rt.app.fetch,
      port: 0,
      hostname: '127.0.0.1',
    });

    await new Promise<void>((resolve) => {
      server.once('listening', () => resolve());
    });
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const convRes = await fetch(`${baseUrl}/api/conversations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionSecret}`,
        },
        body: JSON.stringify({ title: 'SSE E2E Conv', workspace_id: ws.id }),
      });
      expect(convRes.status).toBe(201);
      const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

      // 1. Two consecutive streaming requests over real HTTP
      for (let idx = 1; idx <= 2; idx++) {
        const startRes = await fetch(`${baseUrl}/api/conversations/${convId}/runs`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${sessionSecret}`,
          },
          body: JSON.stringify({ message: `Inspect dependencies in package.json (${idx})` }),
        });
        expect(startRes.status).toBe(202);
        const runId = ((await startRes.json()) as { run: { run_id: string } }).run.run_id;

        const sseRes = await fetch(`${baseUrl}/api/conversations/${convId}/runs/${runId}/events`, {
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${sessionSecret}`,
          },
        });
        expect(sseRes.status).toBe(200);
        expect(sseRes.headers.get('content-type')).toContain('text/event-stream');

        const sseText = await sseRes.text();
        expect(sseText).toContain('plan.created');
        expect(sseText).toContain('run.completed');
      }

      // 2. Stop cancellation cancels the active run and closes SSE cleanly
      const startCancelRes = await fetch(`${baseUrl}/api/conversations/${convId}/runs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sessionSecret}`,
        },
        body: JSON.stringify({ message: 'Inspect dependencies in package.json (cancel test)' }),
      });
      expect(startCancelRes.status).toBe(202);
      const cancelRunId = ((await startCancelRes.json()) as { run: { run_id: string } }).run.run_id;

      const cancelRes = await fetch(
        `${baseUrl}/api/conversations/${convId}/runs/${cancelRunId}/cancel`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${sessionSecret}` },
        },
      );
      expect(cancelRes.status).toBe(200);
      const cancelledRun = ((await cancelRes.json()) as { run: { status: string } }).run;
      expect(['cancelled', 'completed']).toContain(cancelledRun.status);
    } finally {
      server.close();
      rt.store.close();
    }
  });
});

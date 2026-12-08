import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { exportDiagramToMermaid } from '../src/diagrams/exporters/mermaidExporter.js';
import { exportDiagramToSvg } from '../src/diagrams/exporters/svgExporter.js';
import { computeElkLayout } from '../src/diagrams/layout/elkLayout.js';
import { GitHubReadOnlyClient } from '../src/github/client/githubClient.js';
import { bootstrapRuntime } from '../src/index.js';
import { OpenAICompatibleProvider } from '../src/llm/providers/openaiCompatible.provider.js';
import { LLMRouter } from '../src/llm/router/llmRouter.js';
import { runAgentTool } from '../src/agents/mastraAdapter.js';
import { z } from 'zod';
import { SCHEMA_VERSION } from '../src/utils/runtime.js';

async function registerAndLogin(
  app: ChronixRuntime['app'],
  email: string,
): Promise<{ token: string; user_id: string }> {
  const password = 'phase8-password-123';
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

function startHttpServer(
  handler: http.RequestListener,
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Failed to bind server'));
        return;
      }
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

describe('Phase 8 — Production Integration & End-to-End Validation', () => {
  let tmpRoot: string;
  let tsWorkspace: string;
  let pyWorkspace: string;
  let unauthDir: string;
  let runtime: ChronixRuntime;
  const sessionSecret = 'phase8-session-secret-123456789012';
  const encKey = 'phase8-encryption-key-123456789012';

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p8-e2e-'));
    tsWorkspace = path.join(tmpRoot, 'ts-service');
    pyWorkspace = path.join(tmpRoot, 'py-service');
    unauthDir = path.join(tmpRoot, 'forbidden-dir');

    fs.mkdirSync(path.join(tsWorkspace, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(tsWorkspace, 'package.json'),
      JSON.stringify({
        name: 'orders-api',
        version: '1.0.0',
        dependencies: { hono: '^4.6.0', zod: '^3.24.0' },
      }),
    );
    fs.writeFileSync(
      path.join(tsWorkspace, 'src', 'server.ts'),
      'import { Hono } from "hono";\nexport const app = new Hono();\napp.get("/orders", (c) => c.json({ ok: true }));\n',
    );

    fs.mkdirSync(path.join(pyWorkspace, 'app'), { recursive: true });
    fs.writeFileSync(
      path.join(pyWorkspace, 'pyproject.toml'),
      '[project]\nname = "analytics-worker"\nversion = "0.2.0"\ndependencies = ["fastapi>=0.115.0", "pydantic>=2.9.0"]\n',
    );
    fs.writeFileSync(
      path.join(pyWorkspace, 'app', 'main.py'),
      'from fastapi import FastAPI\napp = FastAPI()\n@app.get("/health")\ndef health():\n    return {"status": "ok"}\n',
    );

    fs.mkdirSync(unauthDir, { recursive: true });
    fs.writeFileSync(path.join(unauthDir, 'secret.txt'), 'do-not-read');

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret,
      encryptionKey: encKey,
      encryptionKeyVersion: 'v1',
    });
  });

  afterEach(() => {
    try {
      runtime.store.close();
    } catch {}
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('8.1: integrates local runtime with both TypeScript and Python projects, enforces read-only, rejects unauthorized paths, and disconnects safely', async () => {
    const { token } = await registerAndLogin(runtime.app, 'local81@example.com');

    // Authorize & index TS workspace
    const tsAuth = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: tsWorkspace, name: 'ts-orders' }),
    });
    expect(tsAuth.status).toBe(201);
    const tsId = ((await tsAuth.json()) as { workspace: { id: string } }).workspace.id;

    const tsIdx = await runtime.app.request(`/v1/workspaces/${tsId}/reindex`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(tsIdx.status).toBe(200);
    const tsIndexBody = (await tsIdx.json()) as {
      stack: string[];
      dependencies: Array<{ name: string }>;
    };
    expect(tsIndexBody.dependencies.some((d) => d.name === 'hono')).toBe(true);

    // Authorize & index Python workspace
    const pyAuth = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: pyWorkspace, name: 'py-analytics' }),
    });
    expect(pyAuth.status).toBe(201);
    const pyId = ((await pyAuth.json()) as { workspace: { id: string } }).workspace.id;

    const pyIdx = await runtime.app.request(`/v1/workspaces/${pyId}/reindex`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(pyIdx.status).toBe(200);
    const pyIndexBody = (await pyIdx.json()) as {
      stack: string[];
      dependencies: Array<{ name: string }>;
    };
    expect(pyIndexBody.stack.some((s) => /python/i.test(s))).toBe(true);
    expect(pyIndexBody.dependencies.some((d) => d.name === 'fastapi')).toBe(true);

    // Unauthorized path traversal blocked
    const badRead = await runtime.app.request(
      `/v1/workspaces/${tsId}/file?path=${encodeURIComponent('../forbidden-dir/secret.txt')}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(badRead.status).toBe(403);

    // Safe workspace disconnect (revocation)
    const delRes = await runtime.app.request(`/v1/workspaces/${pyId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delRes.status).toBe(200);
  });

  it('8.2: connects dual OpenAI-compatible HTTP providers with health check, streaming, 429 fallback, and usage tracking', async () => {
    const primary = await startHttpServer((req, res) => {
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'primary-model' }] }));
        return;
      }
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Rate limited' } }));
    });

    const secondary = await startHttpServer((req, res) => {
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'secondary-model' }] }));
        return;
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const parsed = JSON.parse(raw) as { stream?: boolean };
        if (parsed.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write('data: {"choices":[{"delta":{"content":"Hello "}}]}\n\n');
          res.write('data: {"choices":[{"delta":{"content":"Chronix"}}]}\n\n');
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              model: 'secondary-model',
              choices: [{ message: { content: 'Fallback response' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 12, completion_tokens: 5 },
            }),
          );
        }
      });
    });

    try {
      const p1 = new OpenAICompatibleProvider({
        config: {
          schema_version: SCHEMA_VERSION,
          provider_id: 'openai-primary',
          kind: 'openai_compatible',
          base_url: primary.baseUrl,
          model: 'primary-model',
          enabled: true,
          supports_streaming: true,
          priority: 1,
          timeout_ms: 5000,
          max_retries: 0,
        },
        apiKey: 'test-key-1',
      });
      const p2 = new OpenAICompatibleProvider({
        config: {
          schema_version: SCHEMA_VERSION,
          provider_id: 'openai-secondary',
          kind: 'openai_compatible',
          base_url: secondary.baseUrl,
          model: 'secondary-model',
          enabled: true,
          supports_streaming: true,
          priority: 2,
          timeout_ms: 5000,
          max_retries: 0,
        },
        apiKey: 'test-key-2',
      });

      const router = new LLMRouter({ providers: [p1, p2], audit: runtime.audit });
      const health = await router.healthCheckAll();
      expect(health.every((h) => h.status === 'healthy')).toBe(true);

      const resp = await router.generate({
        messages: [{ role: 'user', content: 'Explain architecture' }],
      });
      expect(resp.provider_id).toBe('openai-secondary');
      expect(resp.attempted_providers).toEqual(['openai-primary', 'openai-secondary']);
      expect(resp.usage.tokens_in).toBe(12);
      expect(resp.usage.tokens_out).toBe(5);

      const chunks: string[] = [];
      for await (const ch of router.stream({
        messages: [{ role: 'user', content: 'Stream please' }],
      })) {
        if (ch.delta) chunks.push(ch.delta);
      }
      expect(chunks.join('')).toBe('Hello Chronix');
    } finally {
      primary.server.close();
      secondary.server.close();
    }
  });

  it('8.3 & 8.4: validates Mastra-style tool schemas and runs live public GitHub repository inspection when reachable', async () => {
    await expect(
      runAgentTool(
        {
          name: 'read_file_tool',
          description: 'Read file',
          inputSchema: z.object({ path: z.string().min(1) }),
          async execute(input) {
            return { path: input.path };
          },
        },
        { path: '' },
        { workspaceId: null, runId: 'run_01TEST', traceId: 'tr_1' },
      ),
    ).rejects.toThrow();

    // Live public GitHub check against honojs/hono (gracefully handles unauthenticated 403 rate limit)
    const gh = new GitHubReadOnlyClient({ auth: runtime.githubAuth, audit: runtime.audit });
    try {
      const repo = await gh.getRepository('honojs', 'hono');
      expect(repo.full_name.toLowerCase()).toBe('honojs/hono');
      const pkg = await gh.getFileContent('honojs', 'hono', 'package.json');
      expect(pkg?.content).toContain('hono');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).toMatch(/rate limit|403|network|fetch/i);
    }
  });

  it('8.5–8.8: executes full 10-step E2E workflow (connect, analyze, diagram, evaluate, persist, restart & restore)', async () => {
    const { token } = await registerAndLogin(runtime.app, 'e2e@example.com');

    // 1. Connect local TS project & index
    const wsRes = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: tsWorkspace, name: 'orders-api' }),
    });
    expect(wsRes.status).toBe(201);
    const wsId = ((await wsRes.json()) as { workspace: { id: string } }).workspace.id;

    const idxRes = await runtime.app.request(`/v1/workspaces/${wsId}/reindex`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(idxRes.status).toBe(200);

    // 2. Create conversation & run architecture analysis
    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Orders Architecture Review', workspace_id: wsId }),
    });
    expect(convRes.status).toBe(201);
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    const runRes = await runtime.app.request(`/api/conversations/${convId}/runs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Analyze the workspace architecture and dependencies.' }),
    });
    expect(runRes.status).toBe(202);
    const { run } = (await runRes.json()) as { run: { run_id: string } };

    // Wait for orchestrator completion
    let finalRunStatus = 'queued';
    for (let i = 0; i < 40; i++) {
      const getRun = await runtime.app.request(`/api/conversations/${convId}/runs/${run.run_id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await getRun.json()) as { run: { status: string } };
      finalRunStatus = body.run.status;
      if (finalRunStatus === 'completed' || finalRunStatus === 'failed') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(finalRunStatus).toBe('completed');

    // 3. Generate architecture & dependency diagrams from actual project data
    const diagRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/diagram?type=architecture`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(diagRes.status).toBe(200);
    const { diagram } = (await diagRes.json()) as {
      diagram: Parameters<typeof computeElkLayout>[0] & { diagram_id: string };
    };
    const depDiagRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/diagram?type=dependency`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(depDiagRes.status).toBe(200);

    const laidOut = await computeElkLayout(diagram);
    expect(exportDiagramToMermaid(laidOut)).toContain('flowchart');
    expect(exportDiagramToSvg(laidOut)).toContain('<svg');

    const svgExportRes = await runtime.app.request(
      `/v1/diagrams/${diagram.diagram_id}/export/svg`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    expect(svgExportRes.status).toBe(200);

    // 4. Evaluate the actual stored conversation/run
    const evalRes = await runtime.app.request('/v1/evaluations', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ conversation_id: convId, run_id: run.run_id }),
    });
    expect(evalRes.status).toBe(200);
    const evalBody = (await evalRes.json()) as { report: { evaluation_id: string } };
    expect(evalBody.report.evaluation_id).toBeTruthy();

    // 5. Restart Chronix runtime on the same SQLite DB and verify conversation & run continuity
    const dbPath = runtime.config.dbPath;
    const dataDir = runtime.config.dataDir;
    runtime.store.close();

    const restarted = bootstrapRuntime({
      dataDir,
      dbPath,
      sessionSecret,
      encryptionKey: encKey,
      encryptionKeyVersion: 'v1',
    });
    try {
      const restoredConv = await restarted.app.request(`/api/conversations/${convId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(restoredConv.status).toBe(200);
      const restoredBody = (await restoredConv.json()) as {
        conversation: { id: string; workspace_id: string | null };
        messages: Array<{ role: string }>;
      };
      expect(restoredBody.conversation.id).toBe(convId);
      expect(restoredBody.conversation.workspace_id).toBe(wsId);
      expect(restoredBody.messages.length).toBeGreaterThanOrEqual(2);
    } finally {
      restarted.store.close();
    }
  });
});

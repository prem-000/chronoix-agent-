import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { buildDependencyGraph } from '../src/intelligence/dependencyGraph.js';
import { parseWorkspaceManifests } from '../src/intelligence/manifestParser.js';
import { bootstrapRuntime } from '../src/index.js';

describe('Phase 2 — Workspace Intelligence, Contracts & Conversations', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let runtime: ChronixRuntime;
  const sessionToken = 'phase2-test-token-1234567890';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${sessionToken}`,
    ...extra,
  });

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p2-test-'));
    workspaceDir = path.join(tmpRoot, 'project');
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(workspaceDir, 'package.json'),
      JSON.stringify(
        {
          name: 'demo-app',
          main: 'src/index.ts',
          dependencies: {
            hono: '^4.6.0',
          },
          devDependencies: {
            typescript: '^5.7.0',
            vitest: '^2.1.0',
          },
        },
        null,
        2,
      ),
    );

    fs.writeFileSync(
      path.join(workspaceDir, 'package-lock.json'),
      JSON.stringify(
        {
          name: 'demo-app',
          lockfileVersion: 3,
          packages: {
            '': {
              name: 'demo-app',
              dependencies: { hono: '^4.6.0' },
              devDependencies: { typescript: '^5.7.0', vitest: '^2.1.0' },
            },
            'node_modules/hono': {
              version: '4.6.15',
            },
            'node_modules/typescript': {
              version: '5.7.2',
            },
            'node_modules/vitest': {
              version: '2.1.8',
              dependencies: { tinypool: '^1.0.0' },
            },
            'node_modules/tinypool': {
              version: '1.0.1',
            },
          },
        },
        null,
        2,
      ),
    );

    fs.writeFileSync(
      path.join(workspaceDir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { strict: true } }),
    );

    // Unrelated file mentioning React/Django/FastAPI must NOT trigger framework detection
    fs.writeFileSync(
      path.join(workspaceDir, 'README.md'),
      '# Demo App\nWe compared react, django, and fastapi in our notes.\n',
    );

    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'index.ts'),
      [
        'import { Hono } from "hono";',
        '',
        'export function createServer() {',
        '  const app = new Hono();',
        '  app.get("/health", (c) => c.json({ ok: true }));',
        '  return app;',
        '}',
      ].join('\n'),
    );

    // Secret file must be excluded from chunking & lexical index
    fs.writeFileSync(path.join(workspaceDir, '.env'), 'SECRET_TOKEN=never_index_me\n');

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

  async function authorize(): Promise<string> {
    const res = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: workspaceDir, name: 'demo-app' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { workspace: { id: string } };
    return body.workspace.id;
  }

  it('detects stack from manifests without false positives from prose', async () => {
    const wsId = await authorize();
    const res = await runtime.app.request(`/v1/workspaces/${wsId}/reindex`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(res.status).toBe(200);
    const index = (await res.json()) as {
      status: string;
      stack: string[];
      stack_details: {
        languages: Array<{ name: string }>;
        frameworks: Array<{ name: string }>;
        package_managers: Array<{ name: string }>;
      };
    };

    expect(index.status).toBe('indexed');
    expect(index.stack).toContain('TypeScript');
    expect(index.stack).toContain('Hono');
    // Must not infer React, Django, or FastAPI from README.md prose
    expect(index.stack).not.toContain('React');
    expect(index.stack).not.toContain('Django');
    expect(index.stack).not.toContain('FastAPI');
    expect(index.stack_details.package_managers.map((p) => p.name)).toContain('npm');
  });

  it('parses manifests and lockfiles without confusing ranges with installed versions', async () => {
    const wsId = await authorize();
    const ws = runtime.workspaces.getById(wsId);
    const ctx = {
      workspaceId: wsId,
      canonicalRoot: ws.canonical_root,
      traceId: 'task_test0001',
      actor: { type: 'system' as const, id: 'test' },
    };

    // Add a malformed pnpm-lock.yaml and requirements.txt
    fs.writeFileSync(path.join(workspaceDir, 'requirements.txt'), 'fastapi>=0.110.0\nuvicorn==0.30.1\n');
    fs.writeFileSync(path.join(workspaceDir, 'pnpm-lock.yaml'), 'not: valid: lockfile: content');

    const parsed = parseWorkspaceManifests(runtime.fsGateway, ctx, [
      'package.json',
      'package-lock.json',
      'requirements.txt',
      'pnpm-lock.yaml',
    ]);

    const pkgJson = parsed.find((p) => p.source_file === 'package.json')!;
    const honoDeclared = pkgJson.dependencies.find((d) => d.name === 'hono')!;
    expect(honoDeclared.declared_constraint).toBe('^4.6.0');
    expect(honoDeclared.installed_version).toBeNull();

    const pkgLock = parsed.find((p) => p.source_file === 'package-lock.json')!;
    const honoLocked = pkgLock.dependencies.find((d) => d.name === 'hono')!;
    expect(honoLocked.installed_version).toBe('4.6.15');

    const reqTxt = parsed.find((p) => p.source_file === 'requirements.txt')!;
    expect(reqTxt.dependencies.find((d) => d.name === 'fastapi')!.installed_version).toBeNull();
    expect(reqTxt.dependencies.find((d) => d.name === 'uvicorn')!.installed_version).toBe('0.30.1');

    const pnpmLock = parsed.find((p) => p.source_file === 'pnpm-lock.yaml')!;
    expect(pnpmLock.warnings.length).toBeGreaterThan(0);
  });

  it('builds dependency graph with direct, transitive, unresolved, cyclic, and duplicate nodes', () => {
    const graph = buildDependencyGraph(
      [
        {
          package_name: 'app',
          package_manager: 'npm',
          source_file: 'package.json',
          warnings: [],
          dependencies: [
            {
              name: 'pkg-a',
              declared_constraint: '^1.0.0',
              installed_version: null,
              scope: 'direct',
              package_manager: 'npm',
              source_file: 'package.json',
            },
            {
              name: 'missing-pkg',
              declared_constraint: '^1.0.0',
              installed_version: null,
              scope: 'direct',
              package_manager: 'npm',
              source_file: 'package.json',
            },
          ],
        },
        {
          package_name: 'app',
          package_manager: 'npm',
          source_file: 'package-lock.json',
          warnings: [],
          dependencies: [
            {
              name: 'pkg-a',
              declared_constraint: null,
              installed_version: '1.0.0',
              scope: 'direct',
              package_manager: 'npm',
              source_file: 'package-lock.json',
              dependencies: ['pkg-b', 'ghost-dep'],
            },
            {
              name: 'pkg-b',
              declared_constraint: null,
              installed_version: '2.0.0',
              scope: 'transitive',
              package_manager: 'npm',
              source_file: 'package-lock.json',
              dependencies: ['pkg-a'],
            },
            {
              name: 'pkg-b',
              declared_constraint: null,
              installed_version: '2.1.0',
              scope: 'transitive',
              package_manager: 'npm',
              source_file: 'package-lock.json',
              dependencies: [],
            },
          ],
        },
      ],
      'app',
    );

    expect(graph.edges.some((e) => e.relationship === 'direct')).toBe(true);
    expect(graph.edges.some((e) => e.relationship === 'transitive')).toBe(true);
    expect(graph.unresolved.some((u) => u.name === 'ghost-dep')).toBe(true);
    expect(graph.unresolved.some((u) => u.name === 'missing-pkg')).toBe(true);
    expect(graph.cycles.length).toBeGreaterThan(0);
    expect(graph.duplicates).toEqual([{ name: 'pkg-b', versions: ['2.0.0', '2.1.0'] }]);
  });

  it('chunks files, indexes lexically, returns line citations, and preserves workspace tree hash', async () => {
    const hashBefore = runtime.fsGateway.computeWorkspaceTreeHash(workspaceDir);
    const wsId = await authorize();

    const reindexRes = await runtime.app.request(`/v1/workspaces/${wsId}/reindex`, {
      method: 'POST',
      headers: authHeaders(),
    });
    expect(reindexRes.status).toBe(200);
    const indexBody = (await reindexRes.json()) as {
      chunk_count: number;
      architecture_summary: {
        entry_points: Array<{ citations: Array<{ file_path: string }> }>;
        uncertain_or_unsupported: string[];
      };
    };

    expect(indexBody.chunk_count).toBeGreaterThanOrEqual(3);
    expect(
      indexBody.architecture_summary.entry_points.some((ep) =>
        ep.citations.some((c) => c.file_path === 'src/index.ts'),
      ),
    ).toBe(true);

    // Search for createServer -> must cite src/index.ts with line range
    const searchRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/search?q=${encodeURIComponent('createServer health')}`,
      { headers: authHeaders() },
    );
    expect(searchRes.status).toBe(200);
    const searchBody = (await searchRes.json()) as {
      hits: Array<{
        file_path: string;
        start_line: number;
        end_line: number;
        content_hash: string;
        provenance: { locator: string };
      }>;
    };
    expect(searchBody.hits.length).toBeGreaterThan(0);
    expect(searchBody.hits[0]!.file_path).toBe('src/index.ts');
    expect(searchBody.hits[0]!.start_line).toBe(1);
    expect(searchBody.hits[0]!.content_hash).toMatch(/^sha256:[a-f0-9]{64}$/);

    // Secret file must never appear in search
    const secretSearchRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/search?q=never_index_me`,
      { headers: authHeaders() },
    );
    const secretSearchBody = (await secretSearchRes.json()) as { hits: unknown[] };
    expect(secretSearchBody.hits).toHaveLength(0);

    // Persisted index is returned on GET /v1/workspaces/:id/index
    const getIndexRes = await runtime.app.request(`/v1/workspaces/${wsId}/index`, {
      headers: authHeaders(),
    });
    expect(getIndexRes.status).toBe(200);
    const persisted = (await getIndexRes.json()) as { status: string };
    expect(persisted.status).toBe('indexed');

    // Tree hash unchanged after full intelligence run
    const hashAfter = runtime.fsGateway.computeWorkspaceTreeHash(workspaceDir);
    expect(hashAfter).toBe(hashBefore);
  });

  it('persists conversations and messages in SQLite with deterministic ordering and contract validation', async () => {
    const wsId = await authorize();

    // Create conversation
    const createRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Architecture Q&A', workspace_id: wsId }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      conversation: { id: string; title: string; workspace_id: string };
    };
    expect(created.conversation.id).toMatch(/^conv_/);
    expect(created.conversation.workspace_id).toBe(wsId);

    const convId = created.conversation.id;

    // Append user & assistant messages
    const m1 = await runtime.app.request(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ role: 'user', content: 'What framework is used?' }),
    });
    expect(m1.status).toBe(201);

    const m2 = await runtime.app.request(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        role: 'assistant',
        content: 'Hono is declared in package.json.',
        metadata: { evidence_refs: ['ev_01JE6A1B2C3D4E5F6G7H8J9K0P'] },
      }),
    });
    expect(m2.status).toBe(201);

    // Invalid role -> 400
    const badRole = await runtime.app.request(`/api/conversations/${convId}/messages`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ role: 'system', content: 'not allowed' }),
    });
    expect(badRole.status).toBe(400);

    // Unknown conversation ID -> 404
    const notFound = await runtime.app.request('/api/conversations/conv_nonexistent', {
      headers: authHeaders(),
    });
    expect(notFound.status).toBe(404);

    // List conversations
    const listRes = await runtime.app.request('/api/conversations', {
      headers: authHeaders(),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { conversations: Array<{ id: string }> };
    expect(listBody.conversations.some((c) => c.id === convId)).toBe(true);

    // Get conversation + deterministically ordered messages
    const getRes = await runtime.app.request(`/api/conversations/${convId}`, {
      headers: authHeaders(),
    });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      conversation: { id: string };
      messages: Array<{ role: string; content: string }>;
    };
    expect(getBody.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(getBody.messages[0]!.content).toBe('What framework is used?');
    expect(getBody.messages[1]!.content).toBe('Hono is declared in package.json.');
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { GitHubClientError } from '../src/github/client/githubClient.js';
import { bootstrapRuntime } from '../src/index.js';
import { analyzeCompatibility } from '../src/research/compatibility/compatibilityAnalyzer.js';
import { classifyFreshness } from '../src/research/freshness/freshnessAnalyzer.js';

describe('Phase 4 — Time-Aware GitHub Research, Security & Fabrication Suite', () => {
  let tmpRoot: string;
  let runtime: ChronixRuntime;
  let apiCalls: string[];
  const sessionToken = 'phase4-test-token-1234567890';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${sessionToken}`,
    ...extra,
  });

  function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    });
  }

  function b64(text: string) {
    return Buffer.from(text, 'utf8').toString('base64');
  }

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p4-test-'));
    apiCalls = [];

    const mockFetch = async (input: RequestInfo | URL): Promise<Response> => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const p = url.pathname + url.search;
      apiCalls.push(p);

      // Search endpoint
      if (url.pathname === '/search/repositories') {
        return jsonRes(
          {
            total_count: 5,
            incomplete_results: true, // Fabrication #6: incomplete search results
            items: [
              // 1. Real verified repo
              {
                full_name: 'acme/verified-agent',
                name: 'verified-agent',
                owner: { login: 'acme' },
                html_url: 'https://github.com/acme/verified-agent',
                description: 'Engineering agent with LangGraph',
                private: false,
                archived: false,
                default_branch: 'main',
                language: 'TypeScript',
                license: { spdx_id: 'MIT' },
                stargazers_count: 42,
                forks_count: 5,
                open_issues_count: 2,
                topics: ['langgraph', 'typescript'],
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-12-01T00:00:00Z',
                pushed_at: '2026-12-01T00:00:00Z',
              },
              // 2. Fabrication #1: Non-existent repo (returns 404 on getRepository)
              {
                full_name: 'acme/ghost-repo',
                name: 'ghost-repo',
                owner: { login: 'acme' },
                html_url: 'https://github.com/acme/ghost-repo',
                description: 'Does not exist',
                private: false,
                archived: false,
                default_branch: 'main',
                language: 'TypeScript',
                license: null,
                stargazers_count: 1000,
                forks_count: 100,
                open_issues_count: 0,
                created_at: '2025-01-01T00:00:00Z',
                updated_at: '2026-12-01T00:00:00Z',
                pushed_at: '2026-12-01T00:00:00Z',
              },
              // 3. Fabrication #4 & #5: README-only mention + Archived + Stale pushed_at despite recent updated_at
              {
                full_name: 'acme/readme-archived',
                name: 'readme-archived',
                owner: { login: 'acme' },
                html_url: 'https://github.com/acme/readme-archived',
                description: 'Mentions LangGraph in README only',
                private: false,
                archived: true,
                default_branch: 'main',
                language: 'TypeScript',
                license: { spdx_id: 'Apache-2.0' },
                stargazers_count: 5000,
                forks_count: 200,
                open_issues_count: 10,
                created_at: '2023-01-01T00:00:00Z',
                updated_at: '2026-12-02T00:00:00Z', // Metadata updated recently
                pushed_at: '2024-01-01T00:00:00Z',  // Code pushed long ago
              },
              // 4. Fabrication #9 & #10: Private repo unauthorized to current user
              {
                full_name: 'secret-org/private-agent',
                name: 'private-agent',
                owner: { login: 'secret-org' },
                html_url: 'https://github.com/secret-org/private-agent',
                description: 'Private repo',
                private: true,
                archived: false,
                default_branch: 'main',
                language: 'TypeScript',
                license: null,
                stargazers_count: 1,
                forks_count: 0,
                open_issues_count: 0,
                created_at: '2026-01-01T00:00:00Z',
                updated_at: '2026-12-01T00:00:00Z',
                pushed_at: null,
              },
            ],
          },
          200,
          { 'x-ratelimit-remaining': '58', 'x-ratelimit-limit': '60' },
        );
      }

      if (url.pathname === '/repos/acme/ghost-repo') {
        return jsonRes({ message: 'Not Found' }, 404);
      }

      if (url.pathname === '/repos/acme/verified-agent') {
        return jsonRes({
          full_name: 'acme/verified-agent',
          name: 'verified-agent',
          owner: { login: 'acme' },
          html_url: 'https://github.com/acme/verified-agent',
          description: 'Engineering agent with LangGraph',
          private: false,
          archived: false,
          default_branch: 'main',
          language: 'TypeScript',
          license: { spdx_id: 'MIT' },
          stargazers_count: 42,
          forks_count: 5,
          open_issues_count: 2,
          topics: ['langgraph', 'typescript'],
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
          pushed_at: '2026-12-01T00:00:00Z',
        });
      }

      if (url.pathname === '/repos/acme/readme-archived') {
        return jsonRes({
          full_name: 'acme/readme-archived',
          name: 'readme-archived',
          owner: { login: 'acme' },
          html_url: 'https://github.com/acme/readme-archived',
          description: 'Mentions LangGraph in README only',
          private: false,
          archived: true,
          default_branch: 'main',
          language: 'TypeScript',
          license: { spdx_id: 'Apache-2.0' },
          stargazers_count: 5000,
          forks_count: 200,
          open_issues_count: 10,
          created_at: '2023-01-01T00:00:00Z',
          updated_at: '2026-12-02T00:00:00Z',
          pushed_at: '2024-01-01T00:00:00Z',
        });
      }

      if (url.pathname === '/repos/secret-org/private-agent') {
        return jsonRes({
          full_name: 'secret-org/private-agent',
          name: 'private-agent',
          owner: { login: 'secret-org' },
          html_url: 'https://github.com/secret-org/private-agent',
          description: 'Private repo',
          private: true,
          archived: false,
          default_branch: 'main',
          language: 'TypeScript',
          license: null,
          stargazers_count: 1,
          forks_count: 0,
          open_issues_count: 0,
          created_at: '2026-01-01T00:00:00Z',
          updated_at: '2026-12-01T00:00:00Z',
          pushed_at: null,
        });
      }

      if (url.pathname.endsWith('/languages')) {
        return jsonRes({ TypeScript: 12000 });
      }

      if (url.pathname === '/repos/acme/verified-agent/commits') {
        return jsonRes([
          { sha: 'abc123', commit: { committer: { date: '2026-12-02T12:00:00Z' } } },
        ]);
      }

      if (url.pathname === '/repos/acme/readme-archived/commits') {
        return jsonRes([
          { sha: 'old999', commit: { committer: { date: '2024-01-01T00:00:00Z' } } },
        ]);
      }

      // Contents for verified-agent
      if (url.pathname === '/repos/acme/verified-agent/contents/package.json') {
        return jsonRes({
          type: 'file',
          encoding: 'base64',
          path: 'package.json',
          html_url: 'https://github.com/acme/verified-agent/blob/main/package.json',
          content: b64('{\n  "dependencies": {\n    "@langchain/langgraph": "^1.0.0"\n  }\n}'),
        });
      }
      if (url.pathname === '/repos/acme/verified-agent/contents/src/index.ts') {
        return jsonRes({
          type: 'file',
          encoding: 'base64',
          path: 'src/index.ts',
          html_url: 'https://github.com/acme/verified-agent/blob/main/src/index.ts',
          content: b64('import { StateGraph } from "@langchain/langgraph";\nexport const g = StateGraph;\n'),
        });
      }

      // Contents for readme-archived (README mention only, NO dependency in package.json)
      if (url.pathname === '/repos/acme/readme-archived/contents/package.json') {
        return jsonRes({
          type: 'file',
          encoding: 'base64',
          path: 'package.json',
          html_url: 'https://github.com/acme/readme-archived/blob/main/package.json',
          content: b64('{\n  "dependencies": {\n    "express": "^4.18.0"\n  }\n}'),
        });
      }
      if (url.pathname === '/repos/acme/readme-archived/contents/README.md') {
        return jsonRes({
          type: 'file',
          encoding: 'base64',
          path: 'README.md',
          html_url: 'https://github.com/acme/readme-archived/blob/main/README.md',
          content: b64('# Old Repo\nPlanned LangGraph integration.\n'),
        });
      }

      return jsonRes({ message: 'Not Found' }, 404);
    };

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret: sessionToken,
      githubFetch: mockFetch as unknown as typeof fetch,
    });
  });

  afterEach(() => {
    runtime.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('enforces GET-only allow-list, owner/repo validation, and encrypted token storage', async () => {
    await expect(
      runtime.githubClient.requestGet('/repos/acme/verified-agent', 'task_sec', 'POST'),
    ).rejects.toThrow(GitHubClientError);

    await expect(
      runtime.githubClient.requestGet('/user/repos', 'task_sec', 'GET'),
    ).rejects.toThrow(GitHubClientError);

    await expect(
      runtime.githubClient.getRepository('..', 'evil', 'task_sec'),
    ).rejects.toThrow(GitHubClientError);

    // Connect GitHub token -> stored encrypted, never returned raw
    const connRes = await runtime.app.request('/v1/github/connect', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        token: 'github_pat_super_secret_token_12345',
        authorized_private_repos: ['myorg/allowed-private'],
      }),
    });
    expect(connRes.status).toBe(200);
    const connBody = await connRes.json();
    expect(JSON.stringify(connBody)).not.toContain('github_pat_super_secret_token_12345');
    expect(connBody.connected).toBe(true);
    expect(connBody.token_hint).toBe('gith...2345');
    expect(runtime.githubAuth.isPrivateRepoAuthorized('myorg/allowed-private')).toBe(true);
    expect(runtime.githubAuth.isPrivateRepoAuthorized('secret-org/private-agent')).toBe(false);
  });

  it('passes fabrication suite: skips ghost/private repos, flags incomplete results, distinguishes README vs verified evidence, and ranks/reranks cleanly', async () => {
    const res = await runtime.app.request('/v1/research', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        query: 'Find recent open-source projects using LangGraph and TypeScript',
        required_technologies: ['LangGraph', 'TypeScript'],
        max_repositories: 10,
      }),
    });
    expect(res.status).toBe(200);
    const { report } = (await res.json()) as {
      report: import('../src/types/contracts.js').GitHubResearchReport;
    };

    // Incomplete results must be explicitly flagged
    expect(report.incomplete_results).toBe(true);

    // Ghost repo (404) & unauthorized private repo must NOT be in inspected repositories
    const inspectedNames = report.repositories.map((r) => r.full_name);
    expect(inspectedNames).toContain('acme/verified-agent');
    expect(inspectedNames).toContain('acme/readme-archived');
    expect(inspectedNames).not.toContain('acme/ghost-repo');
    expect(inspectedNames).not.toContain('secret-org/private-agent');
    expect(report.uncertainties.some((u) => u.includes('ghost-repo'))).toBe(true);
    expect(report.uncertainties.some((u) => u.includes('private-agent'))).toBe(true);

    // Archived repo is classified Archived regardless of recent updated_at
    const archivedRepo = report.repositories.find((r) => r.full_name === 'acme/readme-archived')!;
    expect(archivedRepo.freshness.classification).toBe('Archived');

    // README-only mention is marked 'weak', never 'verified'
    const readmeEv = report.evidence.find(
      (e) => e.repository === 'acme/readme-archived' && e.technology === 'LangGraph',
    )!;
    expect(readmeEv.strength).toBe('readme_mention');
    expect(readmeEv.status).toBe('weak');

    // Verified repo has manifest + source_usage evidence with real line ranges
    const verifiedEv = report.evidence.filter(
      (e) => e.repository === 'acme/verified-agent' && e.status === 'verified',
    );
    expect(verifiedEv.length).toBeGreaterThanOrEqual(2);
    expect(verifiedEv.some((e) => e.strength === 'source_usage' && e.line_range === '1-1')).toBe(true);

    // Verified repo ranks above archived README-only repo despite having fewer stars
    expect(report.comparison.entries[0]!.repository).toBe('acme/verified-agent');

    // Reranking must NOT trigger any additional GitHub API calls
    const callsBeforeRerank = apiCalls.length;
    const rerankRes = await runtime.app.request(`/v1/research/${report.report_id}/rerank`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        weights: { relevance: 0.1, implementation: 0.6, freshness: 0.2, maintenance: 0.05, completeness: 0.05 },
      }),
    });
    expect(rerankRes.status).toBe(200);
    expect(apiCalls.length).toBe(callsBeforeRerank);
  });

  it('classifies freshness accurately for missing timestamps and checks 7-dimension compatibility', () => {
    const unknownFreshness = classifyFreshness({
      archived: false,
      pushedAt: null,
      lastCommitAt: null,
      referenceTimeMs: Date.now(),
    });
    expect(unknownFreshness.classification).toBe('Unknown');

    const compat = analyzeCompatibility({
      repo: {
        schema_version: '1.0.0',
        full_name: 'acme/py-repo',
        owner: 'acme',
        name: 'py-repo',
        html_url: 'https://github.com/acme/py-repo',
        description: null,
        visibility: 'public',
        archived: false,
        default_branch: 'main',
        primary_language: 'Python',
        languages: { Python: 5000 },
        license: 'MIT',
        stars: 10,
        forks: 1,
        open_issues: 0,
        timestamps: {
          searchedAt: '2026-12-03T00:00:00Z',
          repositoryCreatedAt: { status: 'unavailable', reason: 'test' },
          repositoryUpdatedAt: { status: 'unavailable', reason: 'test' },
          repositoryPushedAt: { status: 'unavailable', reason: 'test' },
          lastCommitAt: { status: 'unavailable', reason: 'test' },
          retrievedAt: '2026-12-03T00:00:00Z',
        },
        freshness: unknownFreshness,
      },
      evidence: [],
      requiredTechnologies: ['LangGraph'],
      workspaceStack: ['TypeScript'],
    });

    expect(compat.dimensions.language).toBe('Incompatible');
    expect(compat.overall_status).toBe('Incompatible');
  });

  it('integrates GitHub research into LangGraph conversation orchestration and SSE events', async () => {
    const convRes = await runtime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Find LangGraph repos', workspace_id: null }),
    });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    const { run, completion } = runtime.orchestrator.startRun({
      conversationId: convId,
      userRequest: 'Find recent open-source projects using LangGraph and TypeScript',
      workspaceId: null,
      traceId: 'task_p4_orch',
    });

    const finalRun = await completion;
    expect(finalRun.status).toBe('completed');

    const events = runtime.eventStore.listEvents(run.run_id);
    const types = events.map((e) => e.event_type);
    expect(types).toContain('research.started');
    expect(types).toContain('research.query.completed');
    expect(types).toContain('repository.inspected');
    expect(types).toContain('evidence.verified');
    expect(types).toContain('research.partial');
    expect(types).toContain('research.completed');
  });

  it('scopes domain queries to workspace TypeScript stack and fails research step when 0 repositories are inspected', async () => {
    const { buildFocusedQueries } = await import('../src/research/researchService.js');
    const queries = buildFocusedQueries(
      'Find relevant GitHub repositories for implementing a production-ready authentication system.',
      [],
      [],
      ['JavaScript/Node.js', 'TypeScript', 'Hono'],
    );
    expect(queries[0]).toContain('authentication');
    expect(queries[0]).toContain('language:TypeScript');

    const emptyFetch = (async () =>
      new Response(JSON.stringify({ total_count: 0, incomplete_results: false, items: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;

    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p4-empty-'));
    const emptyRuntime = bootstrapRuntime({
      dataDir: emptyDir,
      dbPath: path.join(emptyDir, 'chronix.db'),
      sessionSecret: sessionToken,
      encryptionKey: 'test-enc-key-12345678901234567890',
      githubFetch: emptyFetch,
    });
    const convRes = await emptyRuntime.app.request('/api/conversations', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title: 'Empty Research Fail Test', workspace_id: null }),
    });
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;
    const { run, completion } = emptyRuntime.orchestrator.startRun({
      conversationId: convId,
      userRequest: 'Find GitHub repositories for authentication',
      workspaceId: null,
      traceId: 'task_p4_fail',
    });

    await completion;
    const events = emptyRuntime.eventStore.listEvents(run.run_id);
    const types = events.map((e) => e.event_type);
    expect(types).toContain('research.failed');
    expect(types).toContain('step.failed');
    expect(types).not.toContain('research.completed');

    const runsRes = await emptyRuntime.app.request(`/api/conversations/${convId}/runs`, {
      headers: authHeaders(),
    });
    const runs = (await runsRes.json()) as {
      plans: Array<{ status: string; steps: Array<{ agent: string; status: string }> }>;
    };
    const researchStep = runs.plans[0]?.steps.find((s) => s.agent === 'research');
    expect(researchStep?.status).toBe('failed');
    expect(runs.plans[0]?.status).toBe('failed');
    emptyRuntime.store.close();
    fs.rmSync(emptyDir, { recursive: true, force: true });
  });
});

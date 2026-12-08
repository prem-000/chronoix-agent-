import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrapRuntime } from '../src/index.js';
import {
  classifyUserRequest,
  classifyUserRequestDeterministic,
  RequestClassificationSchema,
} from '../src/orchestration/requestClassifier.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMockGitHubFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/search/repositories')) {
      return new Response(
        JSON.stringify({
          total_count: 1,
          incomplete_results: false,
          items: [
            {
              id: 101,
              name: 'hospital-core',
              full_name: 'example/hospital-core',
              owner: { login: 'example' },
              html_url: 'https://github.com/example/hospital-core',
              clone_url: 'https://github.com/example/hospital-core.git',
              description: 'Reference hospital management architecture',
              language: 'TypeScript',
              default_branch: 'main',
              stargazers_count: 250,
              forks_count: 40,
              open_issues_count: 5,
              archived: false,
              pushed_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              license: { spdx_id: 'MIT', name: 'MIT License' },
              topics: ['hospital', 'management'],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/commits')) {
      return new Response(
        JSON.stringify([{ sha: 'abc', commit: { committer: { date: new Date().toISOString() } } }]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.endsWith('/contents')) {
      return new Response(
        JSON.stringify([
          { name: 'README.md', path: 'README.md', type: 'file' },
          { name: 'package.json', path: 'package.json', type: 'file' },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/repos/example/hospital-core/contents/README.md')) {
      return new Response(
        JSON.stringify({
          type: 'file',
          encoding: 'base64',
          path: 'README.md',
          content: Buffer.from('# Hospital Core\nPatient scheduling and billing modules.').toString('base64'),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/repos/example/hospital-core/contents/package.json')) {
      return new Response(
        JSON.stringify({
          type: 'file',
          encoding: 'base64',
          path: 'package.json',
          content: Buffer.from(JSON.stringify({ name: 'hospital-core', dependencies: { hono: '^4.0.0' } })).toString('base64'),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/repos/example/hospital-core/languages')) {
      return new Response(
        JSON.stringify({ TypeScript: 12000 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (url.includes('/repos/example/hospital-core')) {
      return new Response(
        JSON.stringify({
          id: 101,
          name: 'hospital-core',
          full_name: 'example/hospital-core',
          owner: { login: 'example' },
          html_url: 'https://github.com/example/hospital-core',
          clone_url: 'https://github.com/example/hospital-core.git',
          description: 'Reference hospital management architecture',
          language: 'TypeScript',
          default_branch: 'main',
          stargazers_count: 250,
          forks_count: 40,
          open_issues_count: 5,
          archived: false,
          pushed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          license: { spdx_id: 'MIT', name: 'MIT License' },
          topics: ['hospital', 'management'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  }) as typeof fetch;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 15 — Dual-Mode Request Understanding', () => {
  it('1. classifies all 7 required Mode A, Mode B, and ambiguous test prompts accurately', async () => {
    const c1 = classifyUserRequestDeterministic({
      userRequest: 'Build a hospital management application.',
    });
    expect(RequestClassificationSchema.parse(c1)).toBeTruthy();
    expect(c1.mode).toBe('mode_a_new_project');
    expect(c1.workspace_required).toBe(false);
    expect(c1.ready_for_phase_16_discovery).toBe(false);
    expect(c1.analysis_scopes).toEqual(
      expect.arrayContaining(['architecture', 'business_logic']),
    );

    const c2 = classifyUserRequestDeterministic({
      userRequest: 'Plan an AI-powered attendance system.',
    });
    expect(c2.mode).toBe('mode_a_new_project');
    expect(c2.workspace_required).toBe(false);
    expect(c2.constraints).toContain('AI-powered');

    const c3 = classifyUserRequestDeterministic({
      userRequest: 'Analyse my QUALIX project.',
    });
    expect(c3.mode).toBe('mode_b_existing_project');
    expect(c3.project_name).toBe('QUALIX');
    expect(c3.workspace_required).toBe(true);
    expect(c3.ready_for_phase_16_discovery).toBe(true);

    const c4 = classifyUserRequestDeterministic({
      userRequest: 'Check the security and performance of my QUALIX project.',
    });
    expect(c4.mode).toBe('mode_b_existing_project');
    expect(c4.project_name).toBe('QUALIX');
    expect(c4.analysis_scopes).toEqual(
      expect.arrayContaining(['security', 'performance']),
    );
    expect(c4.ready_for_phase_16_discovery).toBe(true);

    const c5 = classifyUserRequestDeterministic({
      userRequest: 'Evaluate the business logic of my existing application.',
    });
    expect(c5.mode).toBe('mode_b_existing_project');
    expect(c5.project_name).toBeNull();
    expect(c5.analysis_scopes).toContain('business_logic');
    expect(c5.ready_for_phase_16_discovery).toBe(true);

    const c6 = classifyUserRequestDeterministic({
      userRequest: 'I want to add payment functionality to my project.',
    });
    expect(c6.mode).toBe('mode_b_existing_project');
    expect(c6.analysis_scopes).toEqual(
      expect.arrayContaining(['feature_addition', 'business_logic']),
    );
    expect(c6.ready_for_phase_16_discovery).toBe(true);

    const c7 = await classifyUserRequest({
      userRequest: 'Check it.',
    });
    expect(c7.mode).toBe('ambiguous');
    expect(c7.clarification_question).toBeTruthy();
    expect(c7.ready_for_phase_16_discovery).toBe(false);
  });

  it('2. executes Mode A without requiring a workspace and never asks the user to attach a workspace', async () => {
    const tmpDir = makeTempDir('chronix-p15-modea-');
    const rt = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'modea.db'),
      sessionSecret: 'p15-modea-session-secret-1234567890',
      encryptionKey: 'p15-modea-enc-key-123456789012345',
      githubFetch: makeMockGitHubFetch(),
    });

    try {
      const conv = rt.conversations.create({
        title: 'Hospital App Idea',
        workspaceId: null,
        ownerId: 'local_user',
      });
      const { completion } = rt.orchestrator.startRun({
        conversationId: conv.id,
        userRequest: 'Build a hospital management application.',
        workspaceId: null,
        traceId: 'trace_p15_modea',
      });
      const run = await completion;

      expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
      const cls = run.state.request_classification as {
        mode: string;
        workspace_required: boolean;
      };
      expect(cls.mode).toBe('mode_a_new_project');
      expect(cls.workspace_required).toBe(false);

      const { messages } = rt.conversations.getWithMessages(conv.id);
      const lastMsg = messages[messages.length - 1]!;
      expect(lastMsg.role).toBe('assistant');
      expect(lastMsg.content).not.toMatch(/Authorize a workspace folder/i);
      expect(lastMsg.content).toContain('hospital-core');
    } finally {
      rt.store.close();
    }
  });

  it('3. executes Mode B classification & captures project_name + analysis_scopes for Phase 16', async () => {
    const tmpDir = makeTempDir('chronix-p15-modeb-');
    const rt = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'modeb.db'),
      sessionSecret: 'p15-modeb-session-secret-1234567890',
      encryptionKey: 'p15-modeb-enc-key-123456789012345',
    });

    try {
      const conv = rt.conversations.create({
        title: 'QUALIX Security & Perf',
        workspaceId: null,
        ownerId: 'local_user',
      });
      const { completion } = rt.orchestrator.startRun({
        conversationId: conv.id,
        userRequest: 'Check the security and performance of my QUALIX project.',
        workspaceId: null,
        traceId: 'trace_p15_modeb',
      });
      const run = await completion;

      expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
      const cls = run.state.request_classification as {
        mode: string;
        project_name: string | null;
        analysis_scopes: string[];
        ready_for_phase_16_discovery: boolean;
      };
      expect(cls.mode).toBe('mode_b_existing_project');
      expect(cls.project_name).toBe('QUALIX');
      expect(cls.analysis_scopes).toEqual(
        expect.arrayContaining(['security', 'performance']),
      );
      expect(cls.ready_for_phase_16_discovery).toBe(true);
    } finally {
      rt.store.close();
    }
  });

  it('4. asks one targeted clarification question for ambiguous requests', async () => {
    const tmpDir = makeTempDir('chronix-p15-ambig-');
    const rt = bootstrapRuntime({
      dataDir: tmpDir,
      dbPath: path.join(tmpDir, 'ambig.db'),
      sessionSecret: 'p15-ambig-session-secret-1234567890',
      encryptionKey: 'p15-ambig-enc-key-123456789012345',
    });

    try {
      const conv = rt.conversations.create({
        title: 'Ambiguous',
        workspaceId: null,
        ownerId: 'local_user',
      });
      const { completion } = rt.orchestrator.startRun({
        conversationId: conv.id,
        userRequest: 'Check it.',
        workspaceId: null,
        traceId: 'trace_p15_ambig',
      });
      const run = await completion;

      expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
      const cls = run.state.request_classification as { mode: string };
      expect(cls.mode).toBe('ambiguous');

      const { messages } = rt.conversations.getWithMessages(conv.id);
      const lastMsg = messages[messages.length - 1]!;
      expect(lastMsg.role).toBe('assistant');
      expect(lastMsg.content).toContain('?');
      expect(lastMsg.content).not.toMatch(/Authorize a workspace folder/i);
    } finally {
      rt.store.close();
    }
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDotEnv } from '../scripts/dev.js';
import { bootstrapRuntime } from '../src/index.js';
import { BIG_PICKLE_MODEL_ID } from '../src/llm/providers/bigPickle.config.js';
import { OpenCodeCliProvider } from '../src/llm/providers/opencodeCli.provider.js';

const cliProbe = new OpenCodeCliProvider({
  config: {
    schema_version: '1.0.0',
    provider_id: 'opencode-cli',
    model: BIG_PICKLE_MODEL_ID,
    base_url: 'https://opencode.ai/cli',
    enabled: true,
    priority: 1,
    timeout_ms: 60_000,
    max_retries: 0,
    supports_streaming: true,
  },
});

const detection = await cliProbe.detectCli();
const health = detection.installed ? await cliProbe.healthCheck() : { status: 'unavailable' };
const liveReady = detection.installed && health.status === 'healthy';

describe('Phase 11 (Real Integration) — ResearchAgent → LLMRouter → OpenCode Big Pickle', () => {
  it.skipIf(!liveReady)(
    'executes real GitHub research through Orchestrator, ResearchService, and OpenCode Big Pickle',
    async () => {
      const env = loadDotEnv(path.join(process.cwd(), '.env'), {});
      const prevToken = process.env.GITHUB_TOKEN;
      if (env.GITHUB_TOKEN) {
        process.env.GITHUB_TOKEN = env.GITHUB_TOKEN;
      }

      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p11-real-'));
      const sessionSecret = 'p11-real-session-secret-1234567890';
      const rt = bootstrapRuntime({
        dataDir: tmpDir,
        dbPath: path.join(tmpDir, 'chronix.db'),
        sessionSecret,
        encryptionKey: 'p11-real-encryption-key-1234567890',
        providers: [cliProbe],
      });

      try {
        const ws = rt.workspaces.authorize({
          path: process.cwd(),
          traceId: 'task_p11_ws',
          actor: { type: 'system', id: 'p11_test' },
        });
        rt.indexer.indexWorkspace(
          {
            workspaceId: ws.id,
            canonicalRoot: ws.canonical_root,
            traceId: 'task_p11_idx',
            actor: { type: 'system', id: 'p11_test' },
          },
          ws.name,
        );

        const convRes = await rt.app.request('/api/conversations', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${sessionSecret}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ title: 'Phase 11 Live Research', workspace_id: ws.id }),
        });
        const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

        const { run, completion } = rt.orchestrator.startRun({
          conversationId: convId,
          userRequest: 'Research GitHub repositories for TypeScript authentication libraries.',
          workspaceId: ws.id,
          traceId: 'task_p11_real',
        });

        const finalRun = await completion;
        expect(finalRun.status).toBe('completed');

        const convGet = await rt.app.request(`/api/conversations/${convId}`, {
          headers: { Authorization: `Bearer ${sessionSecret}` },
        });
        const convData = (await convGet.json()) as {
          messages: Array<{
            role: string;
            content: string;
            metadata: {
              research_report?: {
                report_id: string;
                discovered_count: number;
                inspected_count: number;
                repositories: Array<{ full_name: string }>;
              };
              model_invocations?: Array<{
                agent_id: string;
                execution_id: string;
                provider: string;
                model: string;
                status: string;
                duration_ms: number;
                response_excerpt: string;
              }>;
              provider_metadata?: { provider_id?: string; model?: string };
            };
          }>;
        };

        const assistant = convData.messages.find((m) => m.role === 'assistant')!;
        expect(assistant).toBeDefined();
        expect(assistant.metadata.research_report).toBeDefined();
        expect(assistant.metadata.research_report!.discovered_count).toBeGreaterThan(0);
        expect(assistant.metadata.research_report!.inspected_count).toBeGreaterThan(0);

        const researchInv = assistant.metadata.model_invocations?.find(
          (i) => i.agent_id === 'github_research_engine',
        );
        expect(researchInv).toBeDefined();
        expect(researchInv!.provider).toBe('opencode-cli');
        expect(researchInv!.model).toBe(BIG_PICKLE_MODEL_ID);
        expect(researchInv!.status).toBe('completed');
        expect(researchInv!.execution_id).toMatch(/^exec_/);
        expect(researchInv!.response_excerpt.length).toBeGreaterThan(0);

        console.log('PHASE11_REAL_EVIDENCE:', JSON.stringify({
          run_id: run.run_id,
          report_id: assistant.metadata.research_report!.report_id,
          discovered: assistant.metadata.research_report!.discovered_count,
          inspected: assistant.metadata.research_report!.inspected_count,
          repos: assistant.metadata.research_report!.repositories.map((r) => r.full_name),
          research_invocation: researchInv,
          final_provider: assistant.metadata.provider_metadata,
        }));
      } finally {
        if (prevToken === undefined) delete process.env.GITHUB_TOKEN;
        else process.env.GITHUB_TOKEN = prevToken;
        rt.store.close();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
    180_000,
  );
});

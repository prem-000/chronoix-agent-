import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PlannerAgent } from '../src/agents/planner/plannerAgent.js';
import { ContractValidator } from '../src/contracts/validator.js';
import { bootstrapRuntime } from '../src/index.js';
import type { LLMRouter } from '../src/llm/router/llmRouter.js';
import { buildFocusedQueries } from '../src/research/researchService.js';
import { GitHubAuthStore } from '../src/github/auth/githubAuth.js';
import { WorkspaceAgent } from '../src/agents/workspace/workspaceAgent.js';

const temporaryDirs: string[] = [];
const runtimes: Array<ReturnType<typeof bootstrapRuntime>> = [];
afterEach(() => {
  for (const runtime of runtimes.splice(0)) runtime.store.close();
  for (const dir of temporaryDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function plannerWithResponse(steps: unknown): PlannerAgent {
  const router = { listProviders: () => [{}], generate: async () => ({ content: JSON.stringify(steps), provider_id: 'test', model: 'test', latency_ms: 1 }) } as unknown as LLMRouter;
  return new PlannerAgent(new ContractValidator(), router);
}
const input = { conversationId: 'conv_00000001', taskId: 'task_00000001', userRequest: 'Inspect the project', workspaceId: 'ws_00000001' };

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-orchestration-fixes-'));
  temporaryDirs.push(dir);
  const workspace = path.join(dir, 'workspace');
  fs.mkdirSync(path.join(workspace, 'apps/dashboard/src/app/api/session'), { recursive: true });
  fs.writeFileSync(path.join(workspace, 'package.json'), JSON.stringify({ dependencies: { hono: '^4.6.0' } }));
  fs.writeFileSync(path.join(workspace, 'apps/dashboard/package.json'), JSON.stringify({ dependencies: { next: '^14.2.0' } }));
  fs.writeFileSync(path.join(workspace, 'apps/dashboard/src/app/api/session/route.ts'), 'export async function GET() { return getSession(); }');
  const runtime = bootstrapRuntime({ dbPath: path.join(dir, 'data.db'), dataDir: dir, sessionSecret: 'orchestration-test-session-secret', encryptionKey: 'orchestration-test-encryption-key' });
  runtimes.push(runtime);
  return { runtime, workspace };
}

describe('orchestration fixes', () => {
  it('focuses mixed workspace and GitHub requests on the research subject', () => {
    expect(buildFocusedQueries('Analyze authentication dependencies and session routes in this workspace, then research GitHub repositories for authentication.', [], [], ['TypeScript'])).toEqual(['authentication language:TypeScript']);
    expect(buildFocusedQueries('Find GitHub repositories for session management', [], [], ['TypeScript'])).toEqual(['session management language:TypeScript']);
  });
  it('accepts LLM research steps and retains research for explicit GitHub requests', async () => {
    const research = await plannerWithResponse([{ title: 'Inspect', agent: 'workspace' }, { title: 'Research', agent: 'research' }]).createPlan(input);
    expect(research.plan.steps.map((step) => step.agent)).toEqual(['workspace', 'research']);
    const explicit = await plannerWithResponse([{ title: 'Inspect', agent: 'workspace' }, { title: 'Summarize', agent: 'system' }]).createPlan({ ...input, userRequest: 'Research GitHub repositories for authentication' });
    expect(explicit.plan.steps.some((step) => step.agent === 'research')).toBe(true);
  });

  it('rejects unsupported LLM agent assignments instead of silently accepting them', async () => {
    await expect(plannerWithResponse([{ title: 'Inspect', agent: 'workspace' }, { title: 'Unknown', agent: 'other' }]).createPlan(input)).rejects.toThrow('Unsupported planner agent assignment');
  });

  it('distinguishes absent, decryptable and undecryptable credential records', () => {
    const { runtime } = setup();
    expect(runtime.githubAuth.getStatus().connected).toBe(false);
    expect(runtime.githubAuth.getDecryptedToken()).toBeNull();
    // Non-credential fixture encrypted locally; no GitHub token is created or used.
    const fixture = runtime.keyRing.encrypt('non-credential test fixture');
    runtime.store.db.prepare(`INSERT INTO github_credentials (id, owner_id, encrypted_token, iv, auth_tag, key_version, token_hint, authorized_private_repos_json, connected_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('default', 'local_user', fixture.ciphertextHex, fixture.ivHex, fixture.authTagHex, fixture.keyVersion, '[redacted]', '[]', new Date().toISOString(), new Date().toISOString());
    expect(runtime.githubAuth.getStatus().connected).toBe(true);
    expect(runtime.githubAuth.getDecryptedToken()).toBeTruthy();
    const wrongKeyStore = new GitHubAuthStore(runtime.store.db, 'different-test-encryption-key', runtime.audit);
    expect(() => wrongKeyStore.getDecryptedToken()).toThrow();
  });

  it('calls the research service, records a thrown failure and fails the run', async () => {
    const { runtime } = setup();
    const spy = vi.spyOn(runtime.research, 'executeResearch').mockRejectedValue(new Error('research unavailable'));
    const conversation = runtime.conversations.create({ title: 'Research failure', workspace_id: null });
    const { run, completion } = runtime.orchestrator.startRun({ conversationId: conversation.id, userRequest: 'Find GitHub repositories', traceId: 'task_research_test' });
    const final = await completion;
    expect(spy).toHaveBeenCalledOnce();
    expect(final.status).toBe('failed');
    const plan = runtime.orchestrator.listRunsForConversation(conversation.id).plans[0]!;
    expect(plan.status).toBe('failed');
    expect(plan.steps.find((step) => step.agent === 'research')?.status).toBe('failed');
    expect(plan.steps.filter((step) => step.agent === 'system').every((step) => step.status === 'skipped')).toBe(true);
    expect(runtime.eventStore.listEvents(run.run_id).some((event) => event.event_type === 'run.failed')).toBe(true);
    expect(JSON.stringify(final.state)).toContain('executeResearch');
  });

  it('persists cancellation and leaves later steps not executed', async () => {
    const { runtime, workspace } = setup();
    const ws = runtime.workspaces.authorize({ path: workspace, traceId: 'task_cancel_test', actor: { type: 'user', id: 'local_user' } });
    const conversation = runtime.conversations.create({ title: 'Cancel execution', workspace_id: ws.id });
    let started!: () => void;
    let release!: () => void;
    const startedPromise = new Promise<void>((resolve) => { started = resolve; });
    const releasePromise = new Promise<void>((resolve) => { release = resolve; });
    const spy = vi.spyOn(WorkspaceAgent.prototype, 'executeStep').mockImplementation(async (step) => {
      started();
      await releasePromise;
      return { findings: [], evidenceItems: [], record: { agent_id: 'workspace', run_id: step.runId, task_id: step.taskId, status: 'completed', input_refs: [], tool_calls: [], evidence_refs: [], findings: [], errors: [], started_at: new Date().toISOString(), completed_at: new Date().toISOString() } };
    });
    try {
      const { run, completion } = runtime.orchestrator.startRun({ conversationId: conversation.id, userRequest: 'Inspect dependencies', traceId: 'task_cancel_test' });
      await startedPromise;
      runtime.orchestrator.cancelRun(run.run_id);
      release();
      expect((await completion).status).toBe('cancelled');
      const plan = runtime.orchestrator.listRunsForConversation(conversation.id).plans[0]!;
      expect(plan.status).toBe('cancelled');
      expect(plan.steps[0]?.status).toBe('failed');
      expect(plan.steps.slice(1).every((step) => step.status === 'not_executed')).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('reads both dependency manifests and discovers and inspects session routes', async () => {
    const { runtime, workspace } = setup();
    const ws = runtime.workspaces.authorize({ path: workspace, traceId: 'task_workspace_test', actor: { type: 'user', id: 'local_user' } });
    const conversation = runtime.conversations.create({ title: 'Inspect authentication', workspace_id: ws.id });
    const { completion } = runtime.orchestrator.startRun({ conversationId: conversation.id, userRequest: 'Analyze authentication dependencies and session routes', traceId: 'task_workspace_test' });
    const final = await completion;
    expect(final.status).toBe('completed');
    const messages = runtime.conversations.getWithMessages(conversation.id).messages;
    const response = messages.find((message) => message.role === 'assistant')!.content;
    expect(response).toContain('hono@^4.6.0');
    expect(response).toContain('next@^14.2.0');
    expect(response).toContain('apps/dashboard/src/app/api/session/route.ts');
  });
});

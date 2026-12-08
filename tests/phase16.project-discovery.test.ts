import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChronixRuntime } from '../src/api/server.js';
import { bootstrapRuntime } from '../src/index.js';
import type { ProjectDiscoveryResult } from '../src/types/contracts.js';

const tempDirs: string[] = [];
const runtimes: ChronixRuntime[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createTestRuntime(tmpRoot: string, opts: { githubFetch?: typeof fetch } = {}): ChronixRuntime {
  const rt = bootstrapRuntime({
    dataDir: path.join(tmpRoot, 'data'),
    dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
    sessionSecret: 'phase16-test-session-secret-123456',
    encryptionKey: 'phase16-test-encryption-key-123456',
    ...(opts.githubFetch ? { githubFetch: opts.githubFetch } : {}),
  });
  runtimes.push(rt);
  return rt;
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
              id: 201,
              name: 'hospital-core',
              full_name: 'example/hospital-core',
              owner: { login: 'example' },
              html_url: 'https://github.com/example/hospital-core',
              clone_url: 'https://github.com/example/hospital-core.git',
              description: 'Hospital management architecture reference',
              language: 'TypeScript',
              default_branch: 'main',
              stargazers_count: 120,
              forks_count: 25,
              open_issues_count: 2,
              archived: false,
              pushed_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
              license: { spdx_id: 'MIT', name: 'MIT License' },
              topics: ['hospital'],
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
          content: Buffer.from('# Hospital Core\nDomain reference.').toString('base64'),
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
          content: Buffer.from(JSON.stringify({ name: 'hospital-core', dependencies: { hono: '^4.6.0' } })).toString('base64'),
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
          id: 201,
          name: 'hospital-core',
          full_name: 'example/hospital-core',
          owner: { login: 'example' },
          html_url: 'https://github.com/example/hospital-core',
          clone_url: 'https://github.com/example/hospital-core.git',
          description: 'Hospital management architecture reference',
          language: 'TypeScript',
          default_branch: 'main',
          stargazers_count: 120,
          forks_count: 25,
          open_issues_count: 2,
          archived: false,
          pushed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          license: { spdx_id: 'MIT', name: 'MIT License' },
          topics: ['hospital'],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    return new Response(JSON.stringify({}), { status: 404 });
  }) as typeof fetch;
}

afterEach(() => {
  while (runtimes.length > 0) {
    try {
      runtimes.pop()!.store.close();
    } catch {
      // Ignore already closed
    }
  }
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase 16 — Automatic Local Project Discovery', () => {
  it('1. "Analyse my QUALIX project." — discovers the correct authorized local project and attaches metadata without manual workspaceId', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t1-');
    const qualixDir = path.join(tmpRoot, 'QUALIX');
    const otherDir = path.join(tmpRoot, 'other-service');

    fs.mkdirSync(path.join(qualixDir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(qualixDir, 'package.json'),
      JSON.stringify({
        name: 'qualix-web',
        version: '1.2.0',
        dependencies: { next: '^15.0.0', react: '^19.0.0' },
        devDependencies: { typescript: '^5.7.0' },
      }),
    );
    fs.writeFileSync(path.join(qualixDir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true } }));
    fs.writeFileSync(path.join(qualixDir, 'README.md'), '# QUALIX\nEnterprise quality platform.\n');
    fs.writeFileSync(path.join(qualixDir, 'src', 'app.ts'), 'export const appName = "QUALIX";\n');

    fs.mkdirSync(otherDir, { recursive: true });
    fs.writeFileSync(path.join(otherDir, 'go.mod'), 'module github.com/acme/billing\n');

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    const otherWs = rt.workspaces.authorize({ path: otherDir, name: 'billing-service', traceId: 't_other', actor });
    const qualixWs = rt.workspaces.authorize({ path: qualixDir, name: 'QUALIX', traceId: 't_qualix', actor });
    expect(otherWs.id).not.toBe(qualixWs.id);

    const hashBefore = rt.fsGateway.computeWorkspaceTreeHash(qualixWs.canonical_root);

    const conv = rt.conversations.create({
      title: 'Natural Language Discovery',
      workspace_id: null,
      ownerId: 'local_user',
    });

    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyse my QUALIX project. Check business logic, security, UI and performance.',
      workspaceId: null,
      traceId: 'trace_p16_t1',
    });

    const run = await completion;
    expect(run.status, `Run failed: ${run.error}`).toBe('completed');
    expect(run.workspace_id).toBe(qualixWs.id);

    const discovery = run.state?.project_discovery as ProjectDiscoveryResult;
    expect(discovery).toBeTruthy();
    expect(discovery.status).toBe('FOUND');
    expect(discovery.workspaceId).toBe(qualixWs.id);
    expect(discovery.projectRoot).toBe(qualixWs.canonical_root);
    expect(discovery.detectedLanguage).toBe('TypeScript');
    expect(discovery.detectedFramework).toBe('Next.js');
    expect(discovery.projectType).toBe('web_application');
    expect(discovery.matchMethod).toBe('exact_workspace_name');
    expect(discovery.matchScore).toBe(100);
    expect(discovery.evidenceFiles).toEqual(expect.arrayContaining(['package.json', 'tsconfig.json', 'README.md']));

    const cls = run.state?.request_classification as { analysis_scopes: string[] };
    expect(cls.analysis_scopes).toEqual(
      expect.arrayContaining(['business_logic', 'security', 'ui_ux', 'performance']),
    );

    const { messages } = rt.conversations.getWithMessages(conv.id);
    const assistantMsg = messages.find((m) => m.role === 'assistant')!;
    expect(assistantMsg.content).toContain('QUALIX');
    expect(assistantMsg.content).toContain(qualixWs.id);
    expect((assistantMsg.metadata.project_discovery as ProjectDiscoveryResult).status).toBe('FOUND');

    const hashAfter = rt.fsGateway.computeWorkspaceTreeHash(qualixWs.canonical_root);
    expect(hashAfter).toBe(hashBefore);
  });

  it('2. resolves projects via case-insensitive name lookup and registered workspace aliases', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t2-');
    const qualixDir = path.join(tmpRoot, 'QualixFolder');
    fs.mkdirSync(qualixDir, { recursive: true });
    fs.writeFileSync(
      path.join(qualixDir, 'pyproject.toml'),
      '[project]\nname = "qualix_engine"\ndependencies = ["fastapi>=0.115.0"]\n',
    );

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    const ws = rt.workspaces.authorize({
      path: qualixDir,
      name: 'QualixSuite',
      aliases: ['QlxApp', 'QualityHub'],
      traceId: 't_alias',
      actor,
    });

    // Case-insensitive workspace name
    const byWsName = rt.discovery.discover({
      projectName: 'qualixsuite',
      ownerId: 'local_user',
      traceId: 'trace_ci_ws',
      actor,
    });
    expect(byWsName.status).toBe('FOUND');
    expect(byWsName.workspaceId).toBe(ws.id);
    expect(byWsName.matchMethod).toBe('case_insensitive_workspace_name');
    expect(byWsName.detectedLanguage).toBe('Python');
    expect(byWsName.detectedFramework).toBe('FastAPI');

    // Case-insensitive folder name
    const byFolder = rt.discovery.discover({
      projectName: 'qualixfolder',
      ownerId: 'local_user',
      traceId: 'trace_ci_folder',
      actor,
    });
    expect(byFolder.status).toBe('FOUND');
    expect(byFolder.workspaceId).toBe(ws.id);
    expect(byFolder.matchMethod).toBe('case_insensitive_folder_name');

    // Case-insensitive registered alias
    const byAlias = rt.discovery.discover({
      projectName: 'qlxapp',
      ownerId: 'local_user',
      traceId: 'trace_ci_alias',
      actor,
    });
    expect(byAlias.status).toBe('FOUND');
    expect(byAlias.workspaceId).toBe(ws.id);
    expect(byAlias.matchMethod).toBe('case_insensitive_alias');

    // Also verify POST /v1/workspaces/:id/aliases & POST /v1/workspaces/discover API
    const aliasRes = await rt.app.request(`/v1/workspaces/${ws.id}/aliases`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rt.config.sessionSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ aliases: ['QualixAPI'] }),
    });
    expect(aliasRes.status).toBe(200);

    const discApiRes = await rt.app.request('/v1/workspaces/discover', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rt.config.sessionSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ project_name: 'qualixapi' }),
    });
    expect(discApiRes.status).toBe(200);
    const discBody = (await discApiRes.json()) as { discovery: ProjectDiscoveryResult };
    expect(discBody.discovery.status).toBe('FOUND');
    expect(discBody.discovery.workspaceId).toBe(ws.id);
    expect(discBody.discovery.matchMethod).toBe('case_insensitive_alias');
  });

  it('3. resolves project identity and actual project root from package.json and other supported manifests', () => {
    const tmpRoot = makeTempDir('chronix-p16-t3-');
    const pkgDir = path.join(tmpRoot, 'client-repo-alpha');
    const rustDir = path.join(tmpRoot, 'rust-svc');
    const goDir = path.join(tmpRoot, 'go-svc');
    const javaDir = path.join(tmpRoot, 'java-svc');
    const phpDir = path.join(tmpRoot, 'php-svc');
    const dotnetDir = path.join(tmpRoot, 'dotnet-svc');
    const parentHubDir = path.join(tmpRoot, 'workspace-hub');
    const nestedQualixDir = path.join(parentHubDir, 'nested-qualix');

    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: '@acme/qualix', dependencies: { hono: '^4.6.0' } }),
    );

    fs.mkdirSync(rustDir, { recursive: true });
    fs.writeFileSync(
      path.join(rustDir, 'Cargo.toml'),
      '[package]\nname = "ironclad"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n',
    );

    fs.mkdirSync(goDir, { recursive: true });
    fs.writeFileSync(
      path.join(goDir, 'go.mod'),
      'module github.com/acme/gophergate\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.9.1\n',
    );

    fs.mkdirSync(javaDir, { recursive: true });
    fs.writeFileSync(
      path.join(javaDir, 'pom.xml'),
      '<project><artifactId>springvault</artifactId><dependencies><dependency><artifactId>spring-boot-starter-web</artifactId></dependency></dependencies></project>',
    );

    fs.mkdirSync(phpDir, { recursive: true });
    fs.writeFileSync(
      path.join(phpDir, 'composer.json'),
      JSON.stringify({ name: 'acme/laraportal', require: { 'laravel/framework': '^11.0' } }),
    );

    fs.mkdirSync(dotnetDir, { recursive: true });
    fs.writeFileSync(
      path.join(dotnetDir, 'NetPulse.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><AssemblyName>NetPulse</AssemblyName></PropertyGroup></Project>',
    );

    fs.mkdirSync(nestedQualixDir, { recursive: true });
    fs.writeFileSync(
      path.join(nestedQualixDir, 'package.json'),
      JSON.stringify({ name: 'qualix-subapp', dependencies: { express: '^4.19.0' } }),
    );

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };

    const wsPkg = rt.workspaces.authorize({ path: pkgDir, name: 'unrelated-ws-name', traceId: 't_pkg', actor });
    rt.workspaces.authorize({ path: rustDir, name: 'rust-ws', traceId: 't_rust', actor });
    rt.workspaces.authorize({ path: goDir, name: 'go-ws', traceId: 't_go', actor });
    rt.workspaces.authorize({ path: javaDir, name: 'java-ws', traceId: 't_java', actor });
    rt.workspaces.authorize({ path: phpDir, name: 'php-ws', traceId: 't_php', actor });
    rt.workspaces.authorize({ path: dotnetDir, name: 'dotnet-ws', traceId: 't_net', actor });
    const wsHub = rt.workspaces.authorize({ path: parentHubDir, name: 'hub-ws', traceId: 't_hub', actor });

    const rNode = rt.discovery.discover({ projectName: 'QUALIX', ownerId: 'local_user', traceId: 't1', actor });
    expect(rNode.status).toBe('FOUND');
    expect(rNode.workspaceId).toBe(wsPkg.id);
    expect(rNode.matchMethod).toBe('case_insensitive_manifest_name');
    expect(rNode.detectedLanguage).toBe('JavaScript');
    expect(rNode.detectedFramework).toBe('Hono');
    expect(rNode.projectType).toBe('backend_api');

    const rRust = rt.discovery.discover({ projectName: 'ironclad', ownerId: 'local_user', traceId: 't2', actor });
    expect(rRust.status).toBe('FOUND');
    expect(rRust.detectedLanguage).toBe('Rust');
    expect(rRust.detectedFramework).toBe('Axum');

    const rGo = rt.discovery.discover({ projectName: 'GopherGate', ownerId: 'local_user', traceId: 't3', actor });
    expect(rGo.status).toBe('FOUND');
    expect(rGo.detectedLanguage).toBe('Go');
    expect(rGo.detectedFramework).toBe('Gin');

    const rJava = rt.discovery.discover({ projectName: 'SpringVault', ownerId: 'local_user', traceId: 't4', actor });
    expect(rJava.status).toBe('FOUND');
    expect(rJava.detectedLanguage).toBe('Java');
    expect(rJava.detectedFramework).toBe('Spring Boot');

    const rPhp = rt.discovery.discover({ projectName: 'LaraPortal', ownerId: 'local_user', traceId: 't5', actor });
    expect(rPhp.status).toBe('FOUND');
    expect(rPhp.detectedLanguage).toBe('PHP');
    expect(rPhp.detectedFramework).toBe('Laravel');

    const rDotnet = rt.discovery.discover({ projectName: 'netpulse', ownerId: 'local_user', traceId: 't6', actor });
    expect(rDotnet.status).toBe('FOUND');
    expect(rDotnet.detectedLanguage).toBe('C#');
    expect(rDotnet.detectedFramework).toBe('ASP.NET Core');

    // Resolves actual nested project root inside authorized parent workspace
    const rNested = rt.discovery.discover({ projectName: 'qualix-subapp', ownerId: 'local_user', traceId: 't7', actor });
    expect(rNested.status).toBe('FOUND');
    expect(rNested.workspaceId).toBe(wsHub.id);
    expect(rNested.projectRoot).toBe(fs.realpathSync(nestedQualixDir));
  });

  it('4. returns MULTIPLE_MATCHES and asks user to choose when two projects share the same name', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t4-');
    const dirA = path.join(tmpRoot, 'client-a', 'QUALIX');
    const dirB = path.join(tmpRoot, 'client-b', 'qualix');

    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'package.json'), JSON.stringify({ name: 'qualix', dependencies: { react: '^19.0.0' } }));
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirB, 'pyproject.toml'), '[project]\nname = "qualix"\ndependencies = ["django>=5.0"]\n');

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    const wsA = rt.workspaces.authorize({ path: dirA, name: 'QUALIX', traceId: 't_a', actor });
    const wsB = rt.workspaces.authorize({ path: dirB, name: 'qualix', traceId: 't_b', actor });

    const conv = rt.conversations.create({ title: 'Ambiguous Name', workspace_id: null, ownerId: 'local_user' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyse my QUALIX project. Check security and UI.',
      workspaceId: null,
      traceId: 'trace_p16_t4',
    });

    const run = await completion;
    expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
    expect(run.workspace_id).toBeNull();

    const discovery = run.state?.project_discovery as ProjectDiscoveryResult;
    expect(discovery.status).toBe('MULTIPLE_MATCHES');
    expect(discovery.workspaceId).toBeNull();
    expect(discovery.candidateProjects).toHaveLength(2);
    expect(discovery.candidateProjects.map((c) => c.workspaceId).sort()).toEqual([wsA.id, wsB.id].sort());

    const { messages } = rt.conversations.getWithMessages(conv.id);
    const reply = messages.find((m) => m.role === 'assistant')!.content;
    expect(reply).toContain(wsA.id);
    expect(reply).toContain(wsB.id);
    expect(reply).toContain('choose');
  });

  it('5. returns NOT_FOUND for unknown projects and offers workspace connection without fabricating results', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t5-');
    const existingDir = path.join(tmpRoot, 'OtherApp');
    fs.mkdirSync(existingDir, { recursive: true });
    fs.writeFileSync(path.join(existingDir, 'package.json'), JSON.stringify({ name: 'other-app' }));

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    rt.workspaces.authorize({ path: existingDir, name: 'OtherApp', traceId: 't_other', actor });

    const direct = rt.discovery.discover({
      projectName: 'MissingPhantomApp',
      ownerId: 'local_user',
      traceId: 't_nf',
      actor,
    });
    expect(direct.status).toBe('NOT_FOUND');
    expect(direct.workspaceId).toBeNull();
    expect(direct.projectRoot).toBeNull();
    expect(direct.candidateProjects).toHaveLength(0);

    const conv = rt.conversations.create({ title: 'Unknown Project', workspace_id: null, ownerId: 'local_user' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyse my MissingPhantomApp project.',
      workspaceId: null,
      traceId: 'trace_p16_t5',
    });

    const run = await completion;
    expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
    expect(run.workspace_id).toBeNull();
    expect((run.state?.project_discovery as ProjectDiscoveryResult).status).toBe('NOT_FOUND');

    const { messages } = rt.conversations.getWithMessages(conv.id);
    const reply = messages.find((m) => m.role === 'assistant')!.content;
    expect(reply).toMatch(/No matching authorized local project was found/i);
    expect(reply).toMatch(/Authorize Read-Only|POST \/v1\/workspaces/i);
  });

  it('6. returns ACCESS_DENIED for unauthorized, cross-tenant, and revoked workspaces without leaking paths', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t6-');
    const tenantADir = path.join(tmpRoot, 'tenant-a-secret-qualix');
    const revokedDir = path.join(tmpRoot, 'revoked-qualix');
    const unauthDir = path.join(tmpRoot, 'never-authorized-dir');

    fs.mkdirSync(tenantADir, { recursive: true });
    fs.writeFileSync(path.join(tenantADir, 'package.json'), JSON.stringify({ name: 'qualix' }));
    fs.mkdirSync(revokedDir, { recursive: true });
    fs.writeFileSync(path.join(revokedDir, 'package.json'), JSON.stringify({ name: 'revokedproj' }));
    fs.mkdirSync(unauthDir, { recursive: true });
    fs.writeFileSync(path.join(unauthDir, 'package.json'), JSON.stringify({ name: 'unauth' }));

    const rt = createTestRuntime(tmpRoot);
    const actorA = { type: 'user' as const, id: 'user_a' };
    const actorB = { type: 'user' as const, id: 'user_b' };

    rt.workspaces.authorize({ path: tenantADir, name: 'QUALIX', traceId: 't_ua', actor: actorA, ownerId: 'user_a' });
    const revWs = rt.workspaces.authorize({ path: revokedDir, name: 'RevokedProj', traceId: 't_rev', actor: actorB, ownerId: 'user_b' });
    rt.workspaces.revoke(revWs.id, 't_rev_off', actorB);

    // Cross-tenant access attempt by user_b
    const crossTenant = rt.discovery.discover({
      projectName: 'QUALIX',
      ownerId: 'user_b',
      traceId: 't_ct',
      actor: actorB,
    });
    expect(crossTenant.status).toBe('ACCESS_DENIED');
    expect(crossTenant.workspaceId).toBeNull();
    expect(crossTenant.projectRoot).toBeNull();
    expect(JSON.stringify(crossTenant)).not.toContain('tenant-a-secret-qualix');

    // Revoked workspace discovery attempt
    const revokedRes = rt.discovery.discover({
      projectName: 'RevokedProj',
      ownerId: 'user_b',
      traceId: 't_rev_check',
      actor: actorB,
    });
    expect(revokedRes.status).toBe('ACCESS_DENIED');
    expect(revokedRes.projectRoot).toBeNull();

    // Unauthorized directory path attempt
    const unauthPathRes = rt.discovery.discover({
      requestedPath: unauthDir,
      ownerId: 'user_b',
      traceId: 't_unauth_dir',
      actor: actorB,
    });
    expect(unauthPathRes.status).toBe('ACCESS_DENIED');
    expect(unauthPathRes.projectRoot).toBeNull();

    // Orchestrator rejects unauthorized discovery cleanly
    const convB = rt.conversations.create({ title: 'User B Attempt', workspace_id: null, ownerId: 'user_b' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: convB.id,
      userRequest: 'Analyse my QUALIX project.',
      workspaceId: null,
      traceId: 'trace_p16_t6_ct',
    });
    const run = await completion;
    expect(run.status).toBe('failed');
    expect((run.state?.project_discovery as ProjectDiscoveryResult).status).toBe('ACCESS_DENIED');
    const { messages } = rt.conversations.getWithMessages(convB.id);
    expect(messages.find((m) => m.role === 'assistant')!.content).not.toContain('tenant-a-secret-qualix');
  });

  it('7. rejects path traversal attempts in discovery inputs and prompts', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t7-');
    const wsDir = path.join(tmpRoot, 'safe-ws');
    fs.mkdirSync(wsDir, { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'package.json'), JSON.stringify({ name: 'safe-ws' }));

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    rt.workspaces.authorize({ path: wsDir, name: 'safe-ws', traceId: 't_safe', actor });

    const traversalInputs = [
      '../outside',
      '..\\outside\\secret',
      '%2e%2e/outside',
      'QUALIX\0.txt',
      '\\\\evil-server\\share',
    ];
    const systemPathInputs = ['/etc/passwd', 'C:\\Windows\\System32'];

    for (const payload of [...traversalInputs, ...systemPathInputs]) {
      const byName = rt.discovery.discover({
        projectName: payload,
        ownerId: 'local_user',
        traceId: 't_trav_name',
        actor,
      });
      expect(byName.status).toBe('INVALID_PATH');
      expect(byName.projectRoot).toBeNull();
    }

    for (const payload of traversalInputs) {
      const byPath = rt.discovery.discover({
        requestedPath: payload,
        ownerId: 'local_user',
        traceId: 't_trav_path',
        actor,
      });
      expect(byPath.status).toBe('INVALID_PATH');
      expect(byPath.projectRoot).toBeNull();
    }

    for (const payload of systemPathInputs) {
      const byPath = rt.discovery.discover({
        requestedPath: payload,
        ownerId: 'local_user',
        traceId: 't_sys_path',
        actor,
      });
      expect(['INVALID_PATH', 'ACCESS_DENIED']).toContain(byPath.status);
      expect(byPath.projectRoot).toBeNull();
    }

    const conv = rt.conversations.create({ title: 'Traversal Prompt', workspace_id: null, ownerId: 'local_user' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyse my ../outside/secret project.',
      workspaceId: null,
      traceId: 'trace_p16_t7',
    });
    const run = await completion;
    expect(run.status).toBe('failed');
    expect((run.state?.project_discovery as ProjectDiscoveryResult).status).toBe('INVALID_PATH');
  });

  it('8. rejects symlinks pointing outside an authorized workspace root', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t8-');
    const wsDir = path.join(tmpRoot, 'authorized-root');
    const outsideDir = path.join(tmpRoot, 'outside-secret-qualix');

    fs.mkdirSync(wsDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(
      path.join(outsideDir, 'package.json'),
      JSON.stringify({ name: 'QUALIX', dependencies: { express: '^4.19.0' } }),
    );
    fs.symlinkSync(
      outsideDir,
      path.join(wsDir, 'QUALIX'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    rt.workspaces.authorize({ path: wsDir, name: 'authorized-root', traceId: 't_sym_ws', actor });

    const byName = rt.discovery.discover({
      projectName: 'QUALIX',
      ownerId: 'local_user',
      traceId: 't_sym_name',
      actor,
    });
    expect(byName.status).toBe('INVALID_PATH');
    expect(byName.projectRoot).toBeNull();
    expect(byName.candidateProjects).toHaveLength(0);

    const byPath = rt.discovery.discover({
      requestedPath: path.join(wsDir, 'QUALIX'),
      ownerId: 'local_user',
      traceId: 't_sym_path',
      actor,
    });
    expect(byPath.status).toBe('INVALID_PATH');
    expect(byPath.projectRoot).toBeNull();

    const deniedAudit = rt.audit.query({ action: 'fs.access_denied', outcome: 'denied' });
    expect(deniedAudit.events.some((e) => String(e.details.reason).includes('symlink'))).toBe(true);

    const conv = rt.conversations.create({ title: 'Symlink Escape', workspace_id: null, ownerId: 'local_user' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyse my QUALIX project.',
      workspaceId: null,
      traceId: 'trace_p16_t8',
    });
    const run = await completion;
    expect(run.status).toBe('failed');
    expect((run.state?.project_discovery as ProjectDiscoveryResult).status).toBe('INVALID_PATH');
  });

  it('9. preserves existing explicit workspaceId requests cleanly', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t9-');
    const wsDir = path.join(tmpRoot, 'explicit-ws');
    fs.mkdirSync(path.join(wsDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wsDir, 'package.json'), JSON.stringify({ name: 'explicit-app', dependencies: { hono: '^4.6.0' } }));
    fs.writeFileSync(path.join(wsDir, 'src', 'index.ts'), 'export const ok = true;\n');

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    const ws = rt.workspaces.authorize({ path: wsDir, name: 'explicit-app', traceId: 't_exp', actor });

    const conv = rt.conversations.create({ title: 'Explicit Workspace', workspace_id: ws.id, ownerId: 'local_user' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyze my project architecture and dependencies.',
      workspaceId: ws.id,
      traceId: 'trace_p16_t9',
    });

    const run = await completion;
    expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
    expect(run.workspace_id).toBe(ws.id);
    const { messages } = rt.conversations.getWithMessages(conv.id);
    expect(messages.find((m) => m.role === 'assistant')!.content).toContain('Verified Findings');
  });

  it('10. Mode A request does not invoke local project discovery', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t10-');
    const hospitalDir = path.join(tmpRoot, 'hospital');
    fs.mkdirSync(hospitalDir, { recursive: true });
    fs.writeFileSync(path.join(hospitalDir, 'package.json'), JSON.stringify({ name: 'hospital' }));

    const rt = createTestRuntime(tmpRoot, { githubFetch: makeMockGitHubFetch() });
    const actor = { type: 'user' as const, id: 'local_user' };
    rt.workspaces.authorize({ path: hospitalDir, name: 'hospital', traceId: 't_hosp', actor });

    const discoverSpy = vi.spyOn(rt.discovery, 'discover');
    const resolveByIdSpy = vi.spyOn(rt.discovery, 'resolveByWorkspaceId');

    const conv = rt.conversations.create({ title: 'Mode A Greenfield', workspace_id: null, ownerId: 'local_user' });
    const { completion } = rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Build a hospital management application.',
      workspaceId: null,
      traceId: 'trace_p16_t10',
    });

    const run = await completion;
    expect(run.status, `Mode A run failed: ${run.error}`).toBe('completed');
    expect((run.state?.request_classification as { mode: string }).mode).toBe('mode_a_new_project');
    expect(run.state?.project_discovery).toBeNull();
    expect(discoverSpy).not.toHaveBeenCalled();
    expect(resolveByIdSpy).not.toHaveBeenCalled();
  });

  it('11. pending ambiguous selection preserves original task and analysis scope across turns', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t11-');
    const dirA = path.join(tmpRoot, 'workspace-a', 'QUALIX');
    const dirB = path.join(tmpRoot, 'workspace-b', 'qualix');

    fs.mkdirSync(dirA, { recursive: true });
    fs.writeFileSync(path.join(dirA, 'package.json'), JSON.stringify({ name: 'qualix-frontend', dependencies: { next: '^15.0.0' } }));
    fs.mkdirSync(dirB, { recursive: true });
    fs.writeFileSync(path.join(dirB, 'pyproject.toml'), '[project]\nname = "qualix-backend"\ndependencies = ["fastapi>=0.115.0"]\n');

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    const wsA = rt.workspaces.authorize({ path: dirA, name: 'QUALIX', traceId: 't_a', actor });
    const wsB = rt.workspaces.authorize({ path: dirB, name: 'qualix', traceId: 't_b', actor });

    const conv = rt.conversations.create({ title: 'Pending Selection Flow', workspace_id: null, ownerId: 'local_user' });

    // Turn 1: Ambiguous match triggers MULTIPLE_MATCHES and saves pending selection context
    const turn1 = await rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: 'Analyse my QUALIX project. Check business logic, security, UI and performance.',
      workspaceId: null,
      traceId: 'trace_p16_t11_1',
    }).completion;

    expect(turn1.status).toBe('completed');
    expect((turn1.state?.project_discovery as ProjectDiscoveryResult).status).toBe('MULTIPLE_MATCHES');

    // Determine which candidate index corresponds to wsB (Python/FastAPI)
    const candidates = (turn1.state?.project_discovery as ProjectDiscoveryResult).candidateProjects;
    const wsBIndex = candidates.findIndex((c) => c.workspaceId === wsB.id) + 1;
    expect(wsBIndex).toBeGreaterThan(0);
    expect(wsA.id).not.toBe(wsB.id);

    // Turn 2: User replies ONLY with the option number, without repeating original task or scopes
    const turn2 = await rt.orchestrator.startRun({
      conversationId: conv.id,
      userRequest: String(wsBIndex),
      workspaceId: null,
      traceId: 'trace_p16_t11_2',
    }).completion;

    expect(turn2.status, `Turn 2 failed: ${turn2.error}`).toBe('completed');
    expect(turn2.workspace_id).toBe(wsB.id);

    const disc2 = turn2.state?.project_discovery as ProjectDiscoveryResult;
    expect(disc2.status).toBe('FOUND');
    expect(disc2.workspaceId).toBe(wsB.id);
    expect(disc2.detectedLanguage).toBe('Python');
    expect(disc2.detectedFramework).toBe('FastAPI');

    const cls2 = turn2.state?.request_classification as {
      mode: string;
      analysis_scopes: string[];
    };
    expect(cls2.mode).toBe('mode_b_existing_project');
    expect(cls2.analysis_scopes).toEqual(
      expect.arrayContaining(['business_logic', 'security', 'ui_ux', 'performance']),
    );

    const { plans } = rt.orchestrator.listRunsForConversation(conv.id);
    expect(plans[1]?.goal).toContain('Analyse my QUALIX project');

    const { messages } = rt.conversations.getWithMessages(conv.id);
    const lastAssistant = messages[messages.length - 1]!;
    expect(lastAssistant.metadata.discovery_selection_resolved).toBe(true);
    expect(lastAssistant.content).toContain(wsB.id);
    expect(lastAssistant.content).toContain('business_logic');
  });

  it('12. never reads secret files or exposes environment variables, and preserves target workspace tree hash', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t12-');
    const qualixDir = path.join(tmpRoot, 'QUALIX');
    fs.mkdirSync(path.join(qualixDir, 'keys'), { recursive: true });
    fs.writeFileSync(
      path.join(qualixDir, 'package.json'),
      JSON.stringify({ name: 'qualix', dependencies: { hono: '^4.6.0' } }),
    );
    fs.writeFileSync(path.join(qualixDir, '.env'), 'API_KEY=SUPER_SECRET_ENV_VALUE_12345\n');
    fs.writeFileSync(path.join(qualixDir, '.env.local'), 'DB_PASSWORD=TOP_SECRET_DB_PASS_67890\n');
    fs.writeFileSync(path.join(qualixDir, 'secrets.json'), '{"token":"SECRET_JSON_TOKEN_999"}');
    fs.writeFileSync(path.join(qualixDir, 'keys', 'private.pem'), '-----BEGIN RSA PRIVATE KEY-----\nSECRET\n');

    const prevEnv = process.env.CHRONIX_TEST_SECRET_MARKER;
    process.env.CHRONIX_TEST_SECRET_MARKER = 'ENV_MARKER_DO_NOT_LEAK_777';

    try {
      const rt = createTestRuntime(tmpRoot);
      const actor = { type: 'user' as const, id: 'local_user' };
      const ws = rt.workspaces.authorize({ path: qualixDir, name: 'QUALIX', traceId: 't_sec', actor });
      const hashBefore = rt.fsGateway.computeWorkspaceTreeHash(ws.canonical_root);

      const conv = rt.conversations.create({ title: 'Secret Safety', workspace_id: null, ownerId: 'local_user' });
      const { completion } = rt.orchestrator.startRun({
        conversationId: conv.id,
        userRequest: 'Analyse my QUALIX project. Check security.',
        workspaceId: null,
        traceId: 'trace_p16_t12',
      });

      const run = await completion;
      expect(run.status).toBe('completed');

      const discovery = run.state?.project_discovery as ProjectDiscoveryResult;
      expect(discovery.status).toBe('FOUND');
      expect(discovery.evidenceFiles).not.toContain('.env');
      expect(discovery.evidenceFiles).not.toContain('.env.local');
      expect(discovery.evidenceFiles).not.toContain('secrets.json');
      expect(discovery.evidenceFiles).not.toContain('keys/private.pem');

      const readEvents = rt.audit.query({ action: 'fs.read', limit: 200 }).events;
      for (const ev of readEvents) {
        expect(ev.target).not.toMatch(/\.env|secrets\.json|private\.pem/);
      }

      const serializedAll = JSON.stringify({
        discovery,
        run,
        messages: rt.conversations.getWithMessages(conv.id).messages,
        events: rt.eventStore.listEvents(run.run_id),
        audit: rt.audit.query({ limit: 200 }).events,
      });

      expect(serializedAll).not.toContain('SUPER_SECRET_ENV_VALUE_12345');
      expect(serializedAll).not.toContain('TOP_SECRET_DB_PASS_67890');
      expect(serializedAll).not.toContain('SECRET_JSON_TOKEN_999');
      expect(serializedAll).not.toContain('ENV_MARKER_DO_NOT_LEAK_777');

      const hashAfter = rt.fsGateway.computeWorkspaceTreeHash(ws.canonical_root);
      expect(hashAfter).toBe(hashBefore);
    } finally {
      if (prevEnv === undefined) {
        delete process.env.CHRONIX_TEST_SECRET_MARKER;
      } else {
        process.env.CHRONIX_TEST_SECRET_MARKER = prevEnv;
      }
    }
  });

  it('13. supports HTTP API end-to-end discovery without workspace_id and handles unspecified project names safely', async () => {
    const tmpRoot = makeTempDir('chronix-p16-t13-');
    const monorepoDir = path.join(tmpRoot, 'monorepo-root');
    const appDir = path.join(monorepoDir, 'apps', 'qualix');
    fs.mkdirSync(appDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'qualix', dependencies: { next: '^15.0.0' } }),
    );

    const rt = createTestRuntime(tmpRoot);
    const actor = { type: 'user' as const, id: 'local_user' };
    const ws = rt.workspaces.authorize({ path: monorepoDir, name: 'monorepo', traceId: 't_mono', actor });

    // Create conversation with no workspace attached via HTTP API
    const convRes = await rt.app.request('/api/conversations', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rt.config.sessionSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'API Discovery Test', workspace_id: null }),
    });
    expect(convRes.status).toBe(201);
    const convId = ((await convRes.json()) as { conversation: { id: string } }).conversation.id;

    // Start run without workspace_id
    const runRes = await rt.app.request(`/api/conversations/${convId}/runs`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${rt.config.sessionSecret}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: 'Analyse my QUALIX project. Check UI and performance.' }),
    });
    expect(runRes.status).toBe(202);
    const runId = ((await runRes.json()) as { run: { run_id: string } }).run.run_id;

    let finalRun: { status: string; workspace_id: string | null; state?: Record<string, unknown> } | null = null;
    for (let i = 0; i < 40; i++) {
      const poll = await rt.app.request(`/api/conversations/${convId}/runs/${runId}`, {
        headers: { Authorization: `Bearer ${rt.config.sessionSecret}` },
      });
      finalRun = ((await poll.json()) as { run: typeof finalRun }).run;
      if (finalRun?.status === 'completed' || finalRun?.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 40));
    }

    expect(finalRun?.status).toBe('completed');
    expect(finalRun?.workspace_id).toBe(ws.id);
    const disc = finalRun?.state?.project_discovery as ProjectDiscoveryResult;
    expect(disc.status).toBe('FOUND');
    expect(disc.projectRoot).toBe(fs.realpathSync(appDir));
    expect(disc.detectedFramework).toBe('Next.js');
    expect(disc.evidenceFiles).toContain('apps/qualix/package.json');

    // Mode B without explicit project name when 1 authorized workspace exists -> resolves single workspace
    const noNameConv = rt.conversations.create({ title: 'No Name Mode B', workspace_id: null, ownerId: 'local_user' });
    const noNameRun = await rt.orchestrator.startRun({
      conversationId: noNameConv.id,
      userRequest: 'Evaluate the business logic of my existing application.',
      workspaceId: null,
      traceId: 'trace_p16_noname',
    }).completion;
    expect(noNameRun.status).toBe('completed');
    expect((noNameRun.state?.project_discovery as ProjectDiscoveryResult).matchMethod).toBe('single_authorized_workspace');
  });
});

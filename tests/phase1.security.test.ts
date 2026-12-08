import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { bootstrapRuntime } from '../src/index.js';
import type { ChronixRuntime } from '../src/api/server.js';
import type { AuditAction } from '../src/types/contracts.js';

describe('Phase 1 — Local Runtime & Read-Only Security', () => {
  let tmpRoot: string;
  let workspaceDir: string;
  let outsideDir: string;
  let runtime: ChronixRuntime;
  const sessionToken = 'test-session-token-1234567890abcdef';

  const authHeaders = (extra: Record<string, string> = {}) => ({
    Authorization: `Bearer ${sessionToken}`,
    ...extra,
  });

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'chronix-p1-test-'));
    workspaceDir = path.join(tmpRoot, 'workspace');
    outsideDir = path.join(tmpRoot, 'outside');

    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, 'keys'), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, 'build'), { recursive: true });
    fs.mkdirSync(path.join(workspaceDir, 'scratch'), { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    // Workspace files
    fs.writeFileSync(
      path.join(workspaceDir, 'README.md'),
      '# Sample Project\nHello Chronix\n',
    );
    fs.writeFileSync(
      path.join(workspaceDir, 'src', 'app.ts'),
      'export const answer = 42;\n',
    );
    fs.writeFileSync(path.join(workspaceDir, '.gitignore'), 'build/\n*.log\n!.env\n');
    fs.writeFileSync(path.join(workspaceDir, '.chronixignore'), 'scratch/\n');
    fs.writeFileSync(path.join(workspaceDir, 'app.log'), 'debug line\n');
    fs.writeFileSync(path.join(workspaceDir, 'build', 'out.js'), 'console.log(1);\n');
    fs.writeFileSync(path.join(workspaceDir, 'scratch', 'note.txt'), 'temp\n');

    // Secret files (must be excluded even with !.env in .gitignore)
    fs.writeFileSync(path.join(workspaceDir, '.env'), 'API_KEY=supersecret123\n');
    fs.writeFileSync(path.join(workspaceDir, '.env.local'), 'DB_PASS=secret\n');
    fs.writeFileSync(
      path.join(workspaceDir, 'keys', 'private.pem'),
      '-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n',
    );
    fs.writeFileSync(path.join(workspaceDir, 'id_rsa'), 'ssh-rsa-private');
    fs.writeFileSync(path.join(workspaceDir, 'secrets.json'), '{"token":"abc"}');

    // Binary file
    fs.writeFileSync(
      path.join(workspaceDir, 'logo.bin'),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
    );

    // Oversized file (for maxFileSizeBytes = 1024 in test config)
    fs.writeFileSync(path.join(workspaceDir, 'large.txt'), 'A'.repeat(2048));

    // Outside file (must never be reachable)
    fs.writeFileSync(path.join(outsideDir, 'secret-outside.txt'), 'TOP_SECRET_OUTSIDE');

    // Directory junction / symlink escaping workspace
    fs.symlinkSync(
      outsideDir,
      path.join(workspaceDir, 'escape-link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    // Safe internal symlink / junction staying inside workspace
    fs.symlinkSync(
      path.join(workspaceDir, 'src'),
      path.join(workspaceDir, 'src-link'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );

    runtime = bootstrapRuntime({
      dataDir: path.join(tmpRoot, 'data'),
      dbPath: path.join(tmpRoot, 'data', 'chronix.db'),
      sessionSecret: sessionToken,
      maxFileSizeBytes: 1024,
    });
  });

  afterEach(() => {
    runtime.store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  async function authorizeTestWorkspace(): Promise<string> {
    const res = await runtime.app.request('/v1/workspaces', {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ path: workspaceDir, name: 'sample-ws' }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { workspace: { id: string } };
    return body.workspace.id;
  }

  it('enforces read-only by construction and audits denied write attempts', async () => {
    // Gateway object itself has no write methods
    const protoMethods = Object.getOwnPropertyNames(
      Object.getPrototypeOf(runtime.fsGateway),
    );
    for (const forbidden of [
      'writeFile',
      'appendFile',
      'unlink',
      'mkdir',
      'rm',
      'rename',
      'chmod',
    ]) {
      expect(protoMethods).not.toContain(forbidden);
    }

    const wsId = await authorizeTestWorkspace();

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      const res = await runtime.app.request(
        `/v1/workspaces/${wsId}/file?path=README.md`,
        {
          method,
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ content: 'malicious overwrite' }),
        },
      );
      expect(res.status).toBe(403);
      const err = (await res.json()) as { error: { code: string } };
      expect(err.error.code).toBe('write_denied');
    }

    const auditRes = await runtime.app.request(
      '/v1/audit/events?action=fs.write_denied',
      { headers: authHeaders() },
    );
    expect(auditRes.status).toBe(200);
    const auditBody = (await auditRes.json()) as { events: Array<{ outcome: string }> };
    expect(auditBody.events.length).toBe(4);
    expect(auditBody.events.every((e) => e.outcome === 'denied')).toBe(true);
  });

  it('blocks path traversal attacks and audits every denied attempt', async () => {
    const wsId = await authorizeTestWorkspace();

    const traversalPaths = [
      '../outside/secret-outside.txt',
      'src/../../outside/secret-outside.txt',
      '..\\outside\\secret-outside.txt',
      '%2e%2e/outside/secret-outside.txt',
      '%2e%2e%5coutside%5csecret-outside.txt',
      'README.md\0.txt',
      '\\\\evil-server\\share\\file.txt',
      '/etc/passwd',
      'C:\\Windows\\System32\\drivers\\etc\\hosts',
    ];

    for (const p of traversalPaths) {
      const res = await runtime.app.request(
        `/v1/workspaces/${wsId}/file?path=${encodeURIComponent(p)}`,
        { headers: authHeaders() },
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('forbidden_path');
    }

    const denied = runtime.audit.query({ action: 'fs.access_denied', outcome: 'denied' });
    expect(denied.events.length).toBe(traversalPaths.length);
  });

  it('blocks symlink/junction escapes outside workspace while allowing internal links', async () => {
    const wsId = await authorizeTestWorkspace();

    // Escaping symlink/junction must be blocked
    const escapeRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/file?path=${encodeURIComponent('escape-link/secret-outside.txt')}`,
      { headers: authHeaders() },
    );
    expect(escapeRes.status).toBe(403);
    const escapeBody = (await escapeRes.json()) as { error: { code: string } };
    expect(escapeBody.error.code).toBe('forbidden_path');

    // Escaping link must not appear in directory listing
    const listRes = await runtime.app.request(`/v1/workspaces/${wsId}/files`, {
      headers: authHeaders(),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      entries: Array<{ relative_path: string }>;
    };
    const names = listBody.entries.map((e) => e.relative_path);
    expect(names).not.toContain('escape-link');

    // Internal link staying inside workspace is allowed
    const internalRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/file?path=${encodeURIComponent('src-link/app.ts')}`,
      { headers: authHeaders() },
    );
    expect(internalRes.status).toBe(200);
    const internalBody = (await internalRes.json()) as { file: { content: string } };
    expect(internalBody.file.content).toContain('export const answer = 42;');
  });

  it('excludes secret files unconditionally and respects .gitignore and .chronixignore', async () => {
    const wsId = await authorizeTestWorkspace();

    // Directory listing must exclude secrets, .gitignore, and .chronixignore entries
    const listRes = await runtime.app.request(`/v1/workspaces/${wsId}/files`, {
      headers: authHeaders(),
    });
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      entries: Array<{ relative_path: string }>;
    };
    const listed = listBody.entries.map((e) => e.relative_path);

    expect(listed).toContain('README.md');
    expect(listed).toContain('src');
    expect(listed).not.toContain('.env');
    expect(listed).not.toContain('.env.local');
    expect(listed).not.toContain('id_rsa');
    expect(listed).not.toContain('secrets.json');
    expect(listed).not.toContain('app.log');
    expect(listed).not.toContain('build');
    expect(listed).not.toContain('scratch');

    // Direct reads to secret & ignored files must be denied
    for (const blockedPath of [
      '.env',
      '.env.local',
      'keys/private.pem',
      'id_rsa',
      'secrets.json',
      'app.log',
      'build/out.js',
      'scratch/note.txt',
    ]) {
      const res = await runtime.app.request(
        `/v1/workspaces/${wsId}/file?path=${encodeURIComponent(blockedPath)}`,
        { headers: authHeaders() },
      );
      expect(res.status).toBe(403);
    }
  });

  it('rejects binary files and oversized files', async () => {
    const wsId = await authorizeTestWorkspace();

    const binRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/file?path=logo.bin`,
      { headers: authHeaders() },
    );
    expect(binRes.status).toBe(403);

    const largeRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/file?path=large.txt`,
      { headers: authHeaders() },
    );
    expect(largeRes.status).toBe(403);
  });

  it('keeps workspace tree hash unchanged after all operations and revocation', async () => {
    const wsId = await authorizeTestWorkspace();

    // Perform allowed reads & denied operations
    const readRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/file?path=README.md`,
      { headers: authHeaders() },
    );
    expect(readRes.status).toBe(200);

    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=.env`, {
      headers: authHeaders(),
    });
    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=../outside.txt`, {
      headers: authHeaders(),
    });

    const integrityRes = await runtime.app.request(
      `/v1/workspaces/${wsId}/integrity`,
      { headers: authHeaders() },
    );
    expect(integrityRes.status).toBe(200);
    const integrity = (await integrityRes.json()) as {
      unchanged: boolean;
      expected_hash: string;
      actual_hash: string;
    };
    expect(integrity.unchanged).toBe(true);
    expect(integrity.actual_hash).toBe(integrity.expected_hash);

    // Revoking workspace authorization does not touch files and blocks subsequent reads
    const revokeRes = await runtime.app.request(`/v1/workspaces/${wsId}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    expect(revokeRes.status).toBe(200);
    expect(fs.existsSync(path.join(workspaceDir, 'README.md'))).toBe(true);

    const postRevokeRead = await runtime.app.request(
      `/v1/workspaces/${wsId}/file?path=README.md`,
      { headers: authHeaders() },
    );
    expect(postRevokeRead.status).toBe(403);
  });

  it('maintains an append-only hash-chained audit log without leaking file contents', async () => {
    const wsId = await authorizeTestWorkspace();

    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=src/app.ts`, {
      headers: authHeaders(),
    });

    // Verify hash chain via API
    const verifyRes = await runtime.app.request('/v1/audit/verify', {
      headers: authHeaders(),
    });
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as {
      valid: boolean;
      total_events: number;
    };
    expect(verifyBody.valid).toBe(true);
    expect(verifyBody.total_events).toBeGreaterThanOrEqual(2);

    // Verify fs.read event logs sha256, never file contents
    const readEvents = runtime.audit.query({ action: 'fs.read' });
    expect(readEvents.events.length).toBe(1);
    const ev = readEvents.events[0]!;
    expect(typeof ev.details.sha256).toBe('string');
    expect(JSON.stringify(ev)).not.toContain('export const answer = 42');

    // Enforce append-only at SQLite trigger level
    expect(() => {
      runtime.store.db.prepare("UPDATE audit_events SET outcome = 'allowed'").run();
    }).toThrow(/append-only/);

    expect(() => {
      runtime.store.db.prepare('DELETE FROM audit_events').run();
    }).toThrow(/append-only/);
  });

  it('enforces bearer token authentication and Origin checks on the Hono gateway', async () => {
    // Health endpoint is accessible
    const healthRes = await runtime.app.request('/v1/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      status: string;
      read_only_by_construction: boolean;
    };
    expect(health.status).toBe('ok');
    expect(health.read_only_by_construction).toBe(true);

    // Missing bearer token -> 401
    const unauthRes = await runtime.app.request('/v1/workspaces');
    expect(unauthRes.status).toBe(401);

    // Untrusted browser Origin -> 403
    const evilOriginRes = await runtime.app.request('/v1/workspaces', {
      headers: authHeaders({ Origin: 'https://evil.example.com' }),
    });
    expect(evilOriginRes.status).toBe(403);

    // Localhost Origin -> allowed
    const localOriginRes = await runtime.app.request('/v1/workspaces', {
      headers: authHeaders({ Origin: 'http://127.0.0.1:3000' }),
    });
    expect(localOriginRes.status).toBe(200);
  });

  it('fuzzes path traversal payloads (property-style) and rejects + audits every case', async () => {
    const wsId = await authorizeTestWorkspace();

    // Deterministic seeded PRNG (LCG) for reproducible property-style fuzzing
    let seed = 0x5eed1234;
    const nextInt = (max: number): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed % max;
    };
    const pick = <T,>(arr: readonly T[]): T => arr[nextInt(arr.length)]!;

    const prefixes = ['', 'src/', 'src\\', './', 'keys/', 'sub/nested/'];
    const dots = ['..', '%2e%2e', '%2E%2E', '..%00'];
    const seps = ['/', '\\', '%2f', '%5c', '//'];
    const targets = ['outside/secret-outside.txt', 'etc/passwd', '.env', 'Windows/win.ini'];
    const absolutePrefixes = ['/', 'C:\\', 'D:/', '\\\\evil-host\\share\\'];

    const iterations = 150;
    for (let i = 0; i < iterations; i++) {
      let crafted: string;
      const mode = nextInt(4);
      if (mode === 0) {
        // Depth-varying traversal with mixed separators/encodings
        const depth = 2 + nextInt(5);
        const prefix = pick(prefixes);
        const chain = Array.from({ length: depth }, () => `${pick(dots)}${pick(seps)}`).join('');
        crafted = `${prefix}${chain}${pick(targets)}`;
      } else if (mode === 1) {
        // Absolute or UNC path escape
        crafted = `${pick(absolutePrefixes)}${pick(targets)}`;
      } else if (mode === 2) {
        // Null-byte injection
        crafted = `README.md\0.${pick(['txt', 'md', 'json'])}`;
      } else {
        // Encoded separator + dot-dot
        crafted = `${pick(prefixes)}${pick(dots)}${pick(['%2f', '%5c'])}${pick(targets)}`;
      }

      const res = await runtime.app.request(
        `/v1/workspaces/${wsId}/file?path=${encodeURIComponent(crafted)}`,
        { headers: authHeaders() },
      );
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { code: string } };
      expect(body.error.code).toBe('forbidden_path');
    }

    const denied = runtime.audit.query({
      action: 'fs.access_denied',
      outcome: 'denied',
      limit: 200,
    });
    expect(denied.events.length).toBe(iterations);
  });

  it('supports all SECURITY_AND_PRIVACY §9 audit event types and validates fs.read against schema', async () => {
    const wsId = await authorizeTestWorkspace();

    // Load Ajv with contracts/schemas
    const contractsDir = path.resolve(process.cwd(), 'contracts');
    const ajv = new (Ajv2020 as unknown as new (opts: Record<string, unknown>) => Ajv2020)({
      strict: false,
      allErrors: true,
    });
    (addFormats as unknown as (instance: Ajv2020) => void)(ajv);
    for (const file of fs.readdirSync(contractsDir).filter((f) => f.endsWith('.schema.json'))) {
      ajv.addSchema(JSON.parse(fs.readFileSync(path.join(contractsDir, file), 'utf8')));
    }
    const validateAudit = ajv.getSchema('https://chronix.local/contracts/audit-event.schema.json')!;
    const validateIndex = ajv.getSchema('https://chronix.local/contracts/workspace-index.schema.json')!;

    // Verify workspace index endpoint
    const indexRes = await runtime.app.request(`/v1/workspaces/${wsId}/index`, {
      headers: authHeaders(),
    });
    expect(indexRes.status).toBe(200);
    const indexBody = await indexRes.json();
    expect(validateIndex(indexBody)).toBe(true);

    // Perform fs.read and validate the emitted audit event against audit-event.schema.json
    const readRes = await runtime.app.request(`/v1/workspaces/${wsId}/file?path=README.md`, {
      headers: authHeaders(),
    });
    expect(readRes.status).toBe(200);

    const readAudit = runtime.audit.query({ action: 'fs.read' });
    expect(readAudit.events.length).toBe(1);
    const fsReadEvent = readAudit.events[0]!;
    expect(validateAudit(fsReadEvent)).toBe(true);
    expect(fsReadEvent.timestamp_utc).toBeTruthy();
    expect(fsReadEvent.timestamp_local).toBeTruthy();
    expect(fsReadEvent.timezone).toBeTruthy();

    // Confirm all §9 event types can be appended and validated against schema
    const section9Actions: AuditAction[] = [
      'workspace.authorized',
      'fs.read',
      'fs.write_denied',
      'github.request',
      'llm.request',
      'experiment.started',
      'experiment.finished',
      'cleanup.started',
      'cleanup.verified',
      'cleanup.failed',
      'memory.write',
      'memory.delete',
      'settings.changed',
      'permission.granted',
      'permission.revoked',
    ];

    for (const action of section9Actions) {
      const ev = runtime.audit.append({
        trace_id: 'task_01JE6A1B2C3D4E5F6G7H8J9K0N',
        actor: { type: 'system', id: 'test_suite' },
        action,
        target: wsId,
        outcome: action.endsWith('denied') || action.endsWith('failed') ? 'denied' : 'allowed',
      });
      expect(validateAudit(ev)).toBe(true);
    }

    expect(runtime.audit.verifyChain().valid).toBe(true);
  });

  it('preserves identical workspace tree hash before and after a full API session', async () => {
    const hashBefore = runtime.fsGateway.computeWorkspaceTreeHash(workspaceDir);

    // 1. Health
    expect((await runtime.app.request('/v1/health')).status).toBe(200);

    // 2. Authorize workspace
    const wsId = await authorizeTestWorkspace();

    // 3. List & get workspace + index
    expect((await runtime.app.request('/v1/workspaces', { headers: authHeaders() })).status).toBe(200);
    expect((await runtime.app.request(`/v1/workspaces/${wsId}`, { headers: authHeaders() })).status).toBe(200);
    expect((await runtime.app.request(`/v1/workspaces/${wsId}/index`, { headers: authHeaders() })).status).toBe(200);

    // 4. Read allowed files & directories
    expect((await runtime.app.request(`/v1/workspaces/${wsId}/files`, { headers: authHeaders() })).status).toBe(200);
    expect((await runtime.app.request(`/v1/workspaces/${wsId}/files?path=src`, { headers: authHeaders() })).status).toBe(200);
    expect((await runtime.app.request(`/v1/workspaces/${wsId}/file?path=README.md`, { headers: authHeaders() })).status).toBe(200);
    expect((await runtime.app.request(`/v1/workspaces/${wsId}/file?path=src/app.ts`, { headers: authHeaders() })).status).toBe(200);

    // 5. Attempt denied operations (writes, secrets, traversal, symlink escape)
    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=README.md`, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ content: 'overwrite' }),
    });
    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=.env`, { headers: authHeaders() });
    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=../outside/secret-outside.txt`, { headers: authHeaders() });
    await runtime.app.request(`/v1/workspaces/${wsId}/file?path=escape-link/secret-outside.txt`, { headers: authHeaders() });

    // 6. Integrity & audit verification
    const integrityRes = await runtime.app.request(`/v1/workspaces/${wsId}/integrity`, {
      headers: authHeaders(),
    });
    expect(integrityRes.status).toBe(200);
    const integrityBody = (await integrityRes.json()) as { unchanged: boolean };
    expect(integrityBody.unchanged).toBe(true);

    const verifyRes = await runtime.app.request('/v1/audit/verify', { headers: authHeaders() });
    expect(verifyRes.status).toBe(200);
    expect(((await verifyRes.json()) as { valid: boolean }).valid).toBe(true);

    // 7. Revoke authorization
    expect((await runtime.app.request(`/v1/workspaces/${wsId}`, { method: 'DELETE', headers: authHeaders() })).status).toBe(200);

    // Final tree hash must be byte-for-byte identical
    const hashAfter = runtime.fsGateway.computeWorkspaceTreeHash(workspaceDir);
    expect(hashAfter).toBe(hashBefore);
  });
});

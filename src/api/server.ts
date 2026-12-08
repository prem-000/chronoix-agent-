import crypto from 'node:crypto';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import type { AuditLogger } from '../audit/auditLogger.js';
import type { RuntimeConfig } from '../config.js';
import type { ContractValidator } from '../contracts/validator.js';
import {
  ConversationError,
  type ConversationService,
} from '../conversations/conversationService.js';
import type { SqliteStore } from '../db/sqlite.js';
import { checkReadiness } from '../deployment/healthchecks/readiness.js';
import type { DurableEventStore } from '../events/eventStore.js';
import type { EvaluationService } from '../evaluation/reporting/evaluationService.js';
import type { LearningService } from '../learning/learningService.js';
import type { DurableJobQueue } from '../execution/queue/durableJobQueue.js';
import {
  generateDependencyDiagram,
  generateWorkspaceArchitectureDiagram,
} from '../diagrams/generator/diagramGenerator.js';
import type { LayoutMode } from '../diagrams/layout/elkLayout.js';
import type { DiagramService } from '../diagrams/persistence/diagramService.js';
import { FsGatewayError, ReadOnlyFsGateway } from '../fs/readOnlyFsGateway.js';
import type { GitHubAuthStore } from '../github/auth/githubAuth.js';
import type { GitHubReadOnlyClient } from '../github/client/githubClient.js';
import type { WorkspaceIndexer } from '../intelligence/workspaceIndexer.js';
import type { LLMRouter } from '../llm/router/llmRouter.js';
import {
  type ChronixOrchestrator,
  RunConflictError,
  RunNotFoundError,
} from '../orchestration/orchestrator.js';
import type { ResearchService } from '../research/researchService.js';
import {
  ForbiddenError,
  assertPermission,
  assertResourceOwnership,
} from '../security/authorization/rbac.js';
import type { KeyRing } from '../security/encryption/keyRing.js';
import {
  RateLimitExceededError,
  type SlidingWindowRateLimiter,
} from '../security/rate-limits/rateLimiter.js';
import {
  AuthenticationError,
  type AuthPrincipal,
  DEFAULT_USER_PERMISSIONS,
  SessionManager,
} from '../security/sessions/sessionManager.js';
import {
  type ApiErrorEnvelope,
  type AuditAction,
  type AuditActor,
  type AuditOutcome,
  type ErrorCode,
} from '../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';
import { WorkspaceError, WorkspaceService } from '../workspace/workspaceService.js';
import type { LocalProjectDiscoveryService } from '../workspace/localProjectDiscoveryService.js';

export interface ChronixRuntime {
  app: Hono<{
    Variables: { traceId: string; actor: AuditActor; principal: AuthPrincipal };
  }>;
  config: RuntimeConfig;
  store: SqliteStore;
  audit: AuditLogger;
  fsGateway: ReadOnlyFsGateway;
  workspaces: WorkspaceService;
  discovery: LocalProjectDiscoveryService;
  indexer: WorkspaceIndexer;
  conversations: ConversationService;
  validator: ContractValidator;
  router: LLMRouter;
  eventStore: DurableEventStore;
  orchestrator: ChronixOrchestrator;
  githubAuth: GitHubAuthStore;
  githubClient: GitHubReadOnlyClient;
  research: ResearchService;
  diagrams: DiagramService;
  evaluations: EvaluationService;
  learning?: LearningService;
  sessions: SessionManager;
  keyRing: KeyRing;
  rateLimiter: SlidingWindowRateLimiter;
  jobQueue: DurableJobQueue;
}

const authorizeWorkspaceSchema = z.object({
  path: z.string().min(1),
  name: z.string().min(1).optional(),
  aliases: z.array(z.string().min(1)).optional(),
});

const discoverWorkspaceSchema = z.object({
  project_name: z.string().min(1).nullable().optional(),
  query: z.string().min(1).optional(),
  workspace_id: z.string().min(1).nullable().optional(),
  path: z.string().min(1).nullable().optional(),
});

const registerAliasesSchema = z.object({
  aliases: z.array(z.string().min(1)).min(1),
});

const createConversationSchema = z.object({
  title: z.string().min(1).max(200),
  workspace_id: z.string().nullable().optional(),
});

const appendMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1),
  metadata: z.record(z.unknown()).optional(),
});

const startRunSchema = z.object({
  message: z.string().min(1),
  workspace_id: z.string().nullable().optional(),
});

function isAllowedOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    );
  } catch {
    return false;
  }
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function errorResponse(
  code: ErrorCode,
  message: string,
  traceId: string,
  details?: Record<string, unknown>,
): ApiErrorEnvelope {
  return {
    schema_version: SCHEMA_VERSION,
    error: {
      code,
      message,
      trace_id: traceId,
      ...(details ? { details } : {}),
    },
  };
}

export function createChronixApp(deps: {
  config: RuntimeConfig;
  store: SqliteStore;
  audit: AuditLogger;
  fsGateway: ReadOnlyFsGateway;
  workspaces: WorkspaceService;
  discovery?: LocalProjectDiscoveryService;
  indexer: WorkspaceIndexer;
  conversations: ConversationService;
  validator: ContractValidator;
  router: LLMRouter;
  eventStore: DurableEventStore;
  orchestrator: ChronixOrchestrator;
  githubAuth: GitHubAuthStore;
  githubClient: GitHubReadOnlyClient;
  research: ResearchService;
  diagrams: DiagramService;
  evaluations: EvaluationService;
  learning?: LearningService;
  sessions: SessionManager;
  rateLimiter: SlidingWindowRateLimiter;
  maxRequestBodyBytes?: number;
}): Hono<{
  Variables: { traceId: string; actor: AuditActor; principal: AuthPrincipal };
}> {
  const {
    config,
    store,
    audit,
    fsGateway,
    workspaces,
    indexer,
    conversations,
    validator,
    router,
    eventStore,
    orchestrator,
    githubAuth,
    githubClient,
    research,
    diagrams,
    evaluations,
    sessions,
    rateLimiter,
  } = deps;
  const maxBodyBytes = deps.maxRequestBodyBytes ?? 1024 * 1024;
  const app = new Hono<{
    Variables: { traceId: string; actor: AuditActor; principal: AuthPrincipal };
  }>();

  // 1. Security headers, Trace ID propagation & body size cap
  app.use('*', async (c, next) => {
    const incomingTrace = c.req.header('X-Trace-Id');
    const traceId =
      incomingTrace && incomingTrace.length >= 8
        ? incomingTrace
        : createId('task');
    c.set('traceId', traceId);
    c.set('actor', { type: 'user', id: 'local_session' });
    c.header('X-Trace-Id', traceId);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', "default-src 'self'");

    const contentLength = Number(c.req.header('Content-Length') ?? '0');
    if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
      return c.json(
        errorResponse(
          'validation_error',
          `Request body exceeds maximum allowed size (${maxBodyBytes} bytes)`,
          traceId,
        ),
        413,
      );
    }
    await next();
  });

  // 2. Origin check (CSRF / local API abuse defense, SECURITY_AND_PRIVACY.md T11)
  const originGuard = async (c: any, next: () => Promise<void>) => {
    const origin = c.req.header('Origin');
    const traceId = c.get('traceId') as string;
    if (origin && !isAllowedOrigin(origin)) {
      audit.append({
        trace_id: traceId,
        actor: { type: 'system', id: 'api_gateway' },
        action: 'api.request_denied',
        target: c.req.path,
        outcome: 'denied',
        details: { reason: 'forbidden_origin', origin },
      });
      return c.json(
        errorResponse('unauthorized', 'Origin not allowed', traceId),
        403,
      );
    }
    await next();
  };
  app.use('/v1/*', originGuard);
  app.use('/api/*', originGuard);

  // Public health & readiness endpoints
  app.get('/v1/health', (c) => {
    const traceId = c.get('traceId');
    const chain = audit.verifyChain();
    const ts = nowRuntimeTimestamp(config.timezone);
    return c.json({
      schema_version: SCHEMA_VERSION,
      status: chain.valid ? 'ok' : 'degraded',
      runtime: 'chronix-local',
      read_only_by_construction: true,
      timestamp: ts.utc,
      timezone: ts.timezone,
      audit_chain: chain,
      trace_id: traceId,
    });
  });

  app.get('/v1/ready', (c) => {
    const readiness = checkReadiness(store.db);
    return c.json(
      { schema_version: SCHEMA_VERSION, ...readiness },
      readiness.ready ? 200 : 503,
    );
  });

  // Public authentication endpoints
  app.post('/v1/auth/register', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      email?: string;
      password?: string;
    } | null;
    if (!body?.email || !body?.password) {
      return c.json(
        errorResponse('validation_error', 'Email and password are required', traceId),
        400,
      );
    }
    const user = sessions.registerUser({
      email: body.email,
      password: body.password,
    });
    return c.json({ schema_version: SCHEMA_VERSION, user }, 201);
  });

  app.post('/v1/auth/login', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      email?: string;
      password?: string;
    } | null;
    if (!body?.email || !body?.password) {
      return c.json(
        errorResponse('validation_error', 'Email and password are required', traceId),
        400,
      );
    }
    const session = sessions.login({
      email: body.email,
      password: body.password,
    });
    c.header(
      'Set-Cookie',
      SessionManager.buildSessionCookie(
        session.token,
        process.env.APP_ENV === 'production',
      ),
    );
    return c.json({ schema_version: SCHEMA_VERSION, ...session });
  });

  app.post('/v1/auth/rotate', (c) => {
    const traceId = c.get('traceId');
    const authHeader = c.req.header('Authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) {
      return c.json(errorResponse('unauthorized', 'Bearer token required', traceId), 401);
    }
    const rotated = sessions.rotateSession(token);
    return c.json({ schema_version: SCHEMA_VERSION, ...rotated });
  });

  app.post('/v1/auth/logout', (c) => {
    const authHeader = c.req.header('Authorization') ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (token) sessions.logout(token);
    return c.json({ schema_version: SCHEMA_VERSION, logged_out: true });
  });

  // 3. Bearer token authentication & rate limiting for all protected /v1/* and /api/* routes
  const bearerGuard = async (c: any, next: () => Promise<void>) => {
    if (
      c.req.path === '/v1/health' ||
      c.req.path === '/v1/ready' ||
      c.req.path.startsWith('/v1/auth/')
    ) {
      await next();
      return;
    }

    const traceId = c.get('traceId') as string;
    const authHeader = c.req.header('Authorization');
    const token =
      authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

    if (!token) {
      audit.append({
        trace_id: traceId,
        actor: { type: 'system', id: 'api_gateway' },
        action: 'api.request_denied',
        target: c.req.path,
        outcome: 'denied',
        details: { reason: 'missing_bearer_token' },
      });
      return c.json(
        errorResponse('unauthorized', 'Valid session bearer token required', traceId),
        401,
      );
    }

    let principal: AuthPrincipal;
    if (constantTimeEqual(token, config.sessionSecret)) {
      principal = {
        user_id: 'local_user',
        session_id: 'local_session',
        role: 'admin',
        permissions: DEFAULT_USER_PERMISSIONS,
      };
    } else {
      try {
        principal = sessions.validateSession(token);
      } catch (err) {
        audit.append({
          trace_id: traceId,
          actor: { type: 'system', id: 'api_gateway' },
          action: 'api.request_denied',
          target: c.req.path,
          outcome: 'denied',
          details: {
            reason: err instanceof Error ? err.message : 'invalid_session',
          },
        });
        return c.json(
          errorResponse('unauthorized', 'Valid session bearer token required', traceId),
          401,
        );
      }
    }

    c.set('principal', principal);
    c.set('actor', { type: 'user', id: principal.user_id });

    // Per-account rate limit
    const isRunOrSearch =
      c.req.path.endsWith('/runs') || c.req.path === '/v1/research';
    rateLimiter.consume(
      `${principal.user_id}:${isRunOrSearch ? 'heavy' : 'general'}`,
      isRunOrSearch
        ? { windowMs: 60_000, maxRequests: 60 }
        : { windowMs: 60_000, maxRequests: 300 },
    );

    await next();
  };
  app.use('/v1/*', bearerGuard);
  app.use('/api/*', bearerGuard);

  // --- Workspace Authorization ---
  app.post('/v1/workspaces', async (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    const body = await c.req.json().catch(() => null);
    const parsed = authorizeWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        errorResponse('validation_error', 'Invalid workspace authorization payload', traceId, {
          issues: parsed.error.issues,
        }),
        400,
      );
    }

    const ws = workspaces.authorize({
      path: parsed.data.path,
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
      ...(parsed.data.aliases ? { aliases: parsed.data.aliases } : {}),
      traceId,
      actor,
      ownerId: principal.user_id,
    });
    return c.json({ schema_version: SCHEMA_VERSION, workspace: ws }, 201);
  });

  app.post('/v1/workspaces/discover', async (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    if (!deps.discovery) {
      return c.json(
        errorResponse('internal_error', 'Project discovery service unavailable', traceId),
        500,
      );
    }
    const body = await c.req.json().catch(() => null);
    const parsed = discoverWorkspaceSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        errorResponse('validation_error', 'Invalid project discovery payload', traceId, {
          issues: parsed.error.issues,
        }),
        400,
      );
    }
    const result = deps.discovery.discover({
      ...(parsed.data.project_name !== undefined
        ? { projectName: parsed.data.project_name }
        : {}),
      ...(parsed.data.query ? { userRequest: parsed.data.query } : {}),
      ...(parsed.data.workspace_id !== undefined
        ? { workspaceId: parsed.data.workspace_id }
        : {}),
      ...(parsed.data.path !== undefined ? { requestedPath: parsed.data.path } : {}),
      ownerId: principal.user_id,
      traceId,
      actor,
    });
    return c.json({ schema_version: SCHEMA_VERSION, discovery: result });
  });

  app.post('/v1/workspaces/:id/aliases', async (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    const body = await c.req.json().catch(() => null);
    const parsed = registerAliasesSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        errorResponse('validation_error', 'Invalid aliases payload', traceId, {
          issues: parsed.error.issues,
        }),
        400,
      );
    }
    const existing = workspaces.getById(c.req.param('id'));
    assertResourceOwnership(existing.owner_id, principal.user_id, 'workspace');
    const ws = workspaces.registerAliases(
      existing.id,
      parsed.data.aliases,
      traceId,
      actor,
      principal.user_id,
    );
    return c.json({ schema_version: SCHEMA_VERSION, workspace: ws });
  });

  app.get('/v1/workspaces', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    const includeRevoked = c.req.query('include_revoked') === 'true';
    const items = workspaces.list(includeRevoked, principal.user_id);
    return c.json({ schema_version: SCHEMA_VERSION, workspaces: items });
  });

  app.get('/v1/workspaces/:id', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    const ws = workspaces.getById(c.req.param('id'));
    assertResourceOwnership(ws.owner_id, principal.user_id, 'workspace');
    return c.json({ schema_version: SCHEMA_VERSION, workspace: ws });
  });

  app.delete('/v1/workspaces/:id', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    const existing = workspaces.getById(c.req.param('id'));
    assertResourceOwnership(existing.owner_id, principal.user_id, 'workspace');
    const ws = workspaces.revoke(c.req.param('id'), traceId, actor);
    return c.json({ schema_version: SCHEMA_VERSION, workspace: ws });
  });

  app.get('/v1/workspaces/:id/integrity', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    const ws = workspaces.getById(c.req.param('id'));
    assertResourceOwnership(ws.owner_id, principal.user_id, 'workspace');
    const result = workspaces.verifyIntegrity(c.req.param('id'), traceId, actor);
    return c.json({ schema_version: SCHEMA_VERSION, ...result });
  });

  app.get('/v1/workspaces/:id/index', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    const ws = workspaces.requireAuthorized(c.req.param('id'), traceId, actor, principal.user_id);
    const persisted = indexer.getPersistedIndex(ws.id);
    if (persisted) {
      return c.json(persisted);
    }
    return c.json(workspaces.getIndex(ws.id, traceId, actor));
  });

  app.post('/v1/workspaces/:id/reindex', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:index');
    const ws = workspaces.requireAuthorized(c.req.param('id'), traceId, actor, principal.user_id);
    const index = indexer.indexWorkspace(
      {
        workspaceId: ws.id,
        canonicalRoot: ws.canonical_root,
        traceId,
        actor,
      },
      ws.name,
    );
    const check = validator.validate('workspace-index.schema.json', index);
    if (!check.valid) {
      return c.json(
        errorResponse('schema_violation', 'Generated index failed schema validation', traceId, {
          errors: check.errors,
        }),
        500,
      );
    }
    return c.json(index);
  });

  app.get('/v1/workspaces/:id/search', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const ws = workspaces.requireAuthorized(c.req.param('id'), traceId, actor);
    const q = c.req.query('q') ?? '';
    const limitStr = c.req.query('limit');
    const limit = limitStr ? Number.parseInt(limitStr, 10) : 10;
    const hits = indexer.search(ws.id, q, Number.isFinite(limit) ? limit : 10);
    return c.json({
      schema_version: SCHEMA_VERSION,
      workspace_id: ws.id,
      query: q,
      hits,
    });
  });

  // --- Read-Only Filesystem Gateway Endpoints ---
  app.get('/v1/workspaces/:id/files', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    const ws = workspaces.requireAuthorized(c.req.param('id'), traceId, actor, principal.user_id);
    const relPath = c.req.query('path') ?? '';
    const entries = fsGateway.listDirectory(
      {
        workspaceId: ws.id,
        canonicalRoot: ws.canonical_root,
        traceId,
        actor,
      },
      relPath,
    );
    return c.json({
      schema_version: SCHEMA_VERSION,
      workspace_id: ws.id,
      path: relPath,
      entries,
    });
  });

  app.get('/v1/workspaces/:id/file', (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const principal = c.get('principal');
    const ws = workspaces.requireAuthorized(c.req.param('id'), traceId, actor, principal.user_id);
    const relPath = c.req.query('path');
    if (!relPath) {
      return c.json(
        errorResponse('validation_error', 'Query parameter "path" is required', traceId),
        400,
      );
    }
    const file = fsGateway.readFile(
      {
        workspaceId: ws.id,
        canonicalRoot: ws.canonical_root,
        traceId,
        actor,
      },
      relPath,
    );
    return c.json({
      schema_version: SCHEMA_VERSION,
      workspace_id: ws.id,
      file,
    });
  });

  // Explicit write-denial routes (read-only by construction)
  const denyWriteHandler = (c: any): Response => {
    const traceId = c.get('traceId') as string;
    const actor = c.get('actor') as AuditActor;
    const wsId = c.req.param('id') as string;
    const ws = workspaces.requireAuthorized(wsId, traceId, actor);
    const relPath = (c.req.query('path') as string | undefined) ?? '';
    return fsGateway.denyWriteAttempt(
      {
        workspaceId: ws.id,
        canonicalRoot: ws.canonical_root,
        traceId,
        actor,
      },
      relPath,
      c.req.method,
    );
  };

  for (const method of ['post', 'put', 'patch', 'delete'] as const) {
    app[method]('/v1/workspaces/:id/files', denyWriteHandler);
    app[method]('/v1/workspaces/:id/file', denyWriteHandler);
  }

  // --- Audit Endpoints ---
  app.get('/v1/audit/events', (c) => {
    const action = c.req.query('action') as AuditAction | undefined;
    const outcome = c.req.query('outcome') as AuditOutcome | undefined;
    const trace_id = c.req.query('trace_id');
    const target = c.req.query('target');
    const limitStr = c.req.query('limit');
    const cursorStr = c.req.query('cursor');

    const limit = limitStr ? Number.parseInt(limitStr, 10) : undefined;
    const cursor = cursorStr ? Number.parseInt(cursorStr, 10) : undefined;

    const result = audit.query({
      ...(action ? { action } : {}),
      ...(outcome ? { outcome } : {}),
      ...(trace_id ? { trace_id } : {}),
      ...(target ? { target } : {}),
      ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {}),
      ...(cursor !== undefined && Number.isFinite(cursor) ? { cursor } : {}),
    });

    return c.json({
      schema_version: SCHEMA_VERSION,
      ...result,
    });
  });

  app.get('/v1/audit/verify', (c) => {
    const result = audit.verifyChain();
    return c.json({
      schema_version: SCHEMA_VERSION,
      ...result,
    });
  });

  // --- Conversation Persistence Endpoints (/api/conversations) ---
  app.post('/api/conversations', async (c) => {
    const traceId = c.get('traceId');
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:write');
    const body = await c.req.json().catch(() => null);
    const parsed = createConversationSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        errorResponse('validation_error', 'Invalid conversation payload', traceId, {
          issues: parsed.error.issues,
        }),
        400,
      );
    }
    if (parsed.data.workspace_id) {
      const ws = workspaces.getById(parsed.data.workspace_id);
      assertResourceOwnership(ws.owner_id, principal.user_id, 'workspace');
    }
    const conv = conversations.create({
      title: parsed.data.title,
      workspace_id: parsed.data.workspace_id ?? null,
      ownerId: principal.user_id,
    });
    return c.json({ schema_version: SCHEMA_VERSION, conversation: conv }, 201);
  });

  app.get('/api/conversations', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:read');
    const items = conversations.list(principal.user_id);
    return c.json({ schema_version: SCHEMA_VERSION, conversations: items });
  });

  app.get('/api/conversations/:id', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:read');
    const data = conversations.getWithMessages(c.req.param('id'));
    assertResourceOwnership(
      data.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    return c.json({ schema_version: SCHEMA_VERSION, ...data });
  });

  app.post('/api/conversations/:id/messages', async (c) => {
    const traceId = c.get('traceId');
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:write');
    const existing = conversations.getWithMessages(c.req.param('id'));
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    const body = await c.req.json().catch(() => null);
    const parsed = appendMessageSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        errorResponse('validation_error', 'Invalid message payload', traceId, {
          issues: parsed.error.issues,
        }),
        400,
      );
    }
    const msg = conversations.appendMessage(c.req.param('id'), {
      role: parsed.data.role,
      content: parsed.data.content,
      ...(parsed.data.metadata ? { metadata: parsed.data.metadata } : {}),
    });
    return c.json({ schema_version: SCHEMA_VERSION, message: msg }, 201);
  });

  app.delete('/api/conversations/:id', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:write');
    const existing = conversations.getWithMessages(c.req.param('id'));
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    conversations.delete(c.req.param('id'));
    return c.json({ schema_version: SCHEMA_VERSION, deleted: true });
  });

  // --- Providers Health & Settings ---
  app.get('/v1/providers/health', async (c) => {
    const providers = await router.healthCheckAll();
    return c.json({
      schema_version: SCHEMA_VERSION,
      execution_mode: router.getExecutionMode(),
      providers,
    });
  });

  app.get('/v1/providers/settings', (c) => {
    return c.json({
      schema_version: SCHEMA_VERSION,
      execution_mode: router.getExecutionMode(),
      providers: router.listProviders().map((p) => ({
        provider_id: p.id,
        model: p.config.model,
        is_cli: Boolean(p.isCliProvider),
        enabled: p.config.enabled,
        supports_streaming: Boolean(p.config.supports_streaming),
      })),
    });
  });

  app.put('/v1/providers/settings', async (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'credential:manage');
    const body = (await c.req.json().catch(() => null)) as {
      execution_mode?: 'auto' | 'opencode_cli' | 'direct_api';
      provider_id?: string;
      model?: string;
    } | null;
    if (!body) {
      return c.json({ error: 'Invalid settings body' }, 400);
    }
    if (
      body.execution_mode === 'auto' ||
      body.execution_mode === 'opencode_cli' ||
      body.execution_mode === 'direct_api'
    ) {
      router.setExecutionMode(body.execution_mode);
    }
    if (body.provider_id && body.model) {
      const updated = router.selectModel(body.provider_id, body.model);
      if (!updated) {
        return c.json({ error: `Unknown provider_id: ${body.provider_id}` }, 404);
      }
    }
    return c.json({
      schema_version: SCHEMA_VERSION,
      execution_mode: router.getExecutionMode(),
      providers: router.listProviders().map((p) => ({
        provider_id: p.id,
        model: p.config.model,
        is_cli: Boolean(p.isCliProvider),
        enabled: p.config.enabled,
      })),
    });
  });

  // --- GitHub Settings & Read-Only Research ---
  app.get('/v1/github/status', (c) => {
    const principal = c.get('principal');
    return c.json({
      schema_version: SCHEMA_VERSION,
      ...githubAuth.getStatus(principal.user_id),
      rate_limit: githubClient.rateLimiter.getState(),
    });
  });

  app.post('/v1/github/connect', async (c) => {
    const traceId = c.get('traceId');
    const principal = c.get('principal');
    assertPermission(principal, 'credential:manage');
    const body = (await c.req.json().catch(() => null)) as {
      token?: string;
      authorized_private_repos?: string[];
    } | null;
    if (!body?.token) {
      return c.json(
        errorResponse('validation_error', 'GitHub token is required', traceId),
        400,
      );
    }
    const status = githubAuth.connectToken(
      body.token,
      body.authorized_private_repos ?? [],
      traceId,
      principal.user_id,
    );
    return c.json({ schema_version: SCHEMA_VERSION, ...status });
  });

  app.delete('/v1/github/disconnect', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'credential:manage');
    const status = githubAuth.disconnect(c.get('traceId'), principal.user_id);
    return c.json({ schema_version: SCHEMA_VERSION, ...status });
  });

  app.get('/v1/github/rate-limit', async (c) => {
    const data = await githubClient.getRateLimit(c.get('traceId'));
    return c.json({ schema_version: SCHEMA_VERSION, rate_limit: data });
  });

  app.post('/v1/research', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      query?: string;
      required_technologies?: string[];
      optional_technologies?: string[];
      max_repositories?: number;
      weights?: Record<string, number>;
      conversation_id?: string;
      run_id?: string;
    } | null;
    if (!body?.query) {
      return c.json(
        errorResponse('validation_error', 'Research query is required', traceId),
        400,
      );
    }
    const report = await research.executeResearch({
      query: body.query,
      ...(body.required_technologies
        ? { requiredTechnologies: body.required_technologies }
        : {}),
      ...(body.optional_technologies
        ? { optionalTechnologies: body.optional_technologies }
        : {}),
      ...(body.max_repositories ? { maxRepositories: body.max_repositories } : {}),
      ...(body.weights ? { weights: body.weights } : {}),
      ...(body.conversation_id ? { conversationId: body.conversation_id } : {}),
      ...(body.run_id ? { runId: body.run_id } : {}),
      traceId,
    });
    return c.json({ schema_version: SCHEMA_VERSION, report });
  });

  app.get('/v1/research/:id', (c) => {
    const traceId = c.get('traceId');
    const report = research.getReport(c.req.param('id'));
    if (!report) {
      return c.json(
        errorResponse('not_found', `Research report not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.json({ schema_version: SCHEMA_VERSION, report });
  });

  app.post('/v1/research/:id/rerank', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      weights?: Record<string, number>;
    } | null;
    const report = research.rerankReport(c.req.param('id'), body?.weights ?? {});
    if (!report) {
      return c.json(
        errorResponse('not_found', `Research report not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.json({ schema_version: SCHEMA_VERSION, report });
  });

  // --- Diagrams Endpoints ---
  app.get('/v1/workspaces/:id/diagram', async (c) => {
    const traceId = c.get('traceId');
    const actor = c.get('actor');
    const ws = workspaces.requireAuthorized(c.req.param('id'), traceId, actor);
    const type = c.req.query('type') ?? 'architecture';
    let index = indexer.getPersistedIndex(ws.id);
    if (!index) {
      index = indexer.indexWorkspace(
        {
          workspaceId: ws.id,
          canonicalRoot: ws.canonical_root,
          traceId,
          actor,
        },
        ws.name,
      );
    }

    const diagram =
      type === 'dependency'
        ? await generateDependencyDiagram({
            workspaceId: ws.id,
            workspaceName: ws.name,
            treeHash: ws.tree_hash,
            index,
            timezone: config.timezone,
          })
        : await generateWorkspaceArchitectureDiagram({
            workspaceId: ws.id,
            workspaceName: ws.name,
            treeHash: ws.tree_hash,
            index,
            timezone: config.timezone,
          });

    diagrams.saveDiagram(diagram);
    return c.json({ schema_version: SCHEMA_VERSION, diagram, stale: false });
  });

  app.get('/v1/diagrams/:id', (c) => {
    const traceId = c.get('traceId');
    const result = diagrams.getDiagram(c.req.param('id'));
    if (!result) {
      return c.json(
        errorResponse('not_found', `Diagram not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.json({ schema_version: SCHEMA_VERSION, ...result });
  });

  app.patch('/v1/diagrams/:id/positions', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      positions?: Record<string, { x: number; y: number }>;
      renderer_preference?: 'react_flow' | 'mermaid';
      layout_mode?: LayoutMode;
    } | null;
    const result = diagrams.updateVisualPositions(c.req.param('id'), body ?? {});
    if (!result) {
      return c.json(
        errorResponse('not_found', `Diagram not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.json({ schema_version: SCHEMA_VERSION, ...result });
  });

  app.post('/v1/diagrams/:id/layout', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      layout_mode?: LayoutMode;
    } | null;
    const result = await diagrams.relayout(
      c.req.param('id'),
      body?.layout_mode ?? 'LR',
    );
    if (!result) {
      return c.json(
        errorResponse('not_found', `Diagram not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.json({ schema_version: SCHEMA_VERSION, ...result });
  });

  app.get('/v1/diagrams/:id/export/svg', (c) => {
    const traceId = c.get('traceId');
    const svg = diagrams.exportSvg(c.req.param('id'));
    if (!svg) {
      return c.json(
        errorResponse('not_found', `Diagram not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.body(svg, 200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
    });
  });

  // --- Evaluation Endpoints ---
  app.post('/v1/evaluations', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      conversation_id?: string;
      run_id?: string;
      workspace_id?: string;
    } | null;

    if (!body?.conversation_id) {
      return c.json(
        errorResponse('validation_error', 'conversation_id is required', traceId),
        400,
      );
    }

    const report = evaluations.evaluateConversation({
      conversationId: body.conversation_id,
      ...(body.run_id ? { runId: body.run_id } : {}),
      ...(body.workspace_id ? { workspaceId: body.workspace_id } : {}),
    });
    return c.json({ schema_version: SCHEMA_VERSION, report });
  });

  app.get('/v1/evaluations/:id', (c) => {
    const traceId = c.get('traceId');
    const report = evaluations.getReport(c.req.param('id'));
    if (!report) {
      return c.json(
        errorResponse('not_found', `Evaluation report not found: ${c.req.param('id')}`, traceId),
        404,
      );
    }
    return c.json({ schema_version: SCHEMA_VERSION, report });
  });

  app.get('/api/conversations/:id/evaluations', (c) => {
    const convId = c.req.param('id');
    conversations.getWithMessages(convId);
    const reports = evaluations.listReportsForConversation(convId);
    return c.json({ schema_version: SCHEMA_VERSION, evaluations: reports });
  });

  app.post('/v1/evaluations/regression', async (c) => {
    const traceId = c.get('traceId');
    const body = (await c.req.json().catch(() => null)) as {
      workspace_id?: string;
    } | null;
    if (!body?.workspace_id) {
      return c.json(
        errorResponse('validation_error', 'workspace_id is required', traceId),
        400,
      );
    }
    const report = evaluations.evaluateRetrievalDataset({
      workspaceId: body.workspace_id,
    });
    return c.json({ schema_version: SCHEMA_VERSION, report });
  });

  // --- Orchestration Runs & Durable SSE ---
  app.post('/api/conversations/:id/runs', async (c) => {
    const traceId = c.get('traceId');
    const principal = c.get('principal');
    assertPermission(principal, 'run:create');
    const convId = c.req.param('id');
    const existing = conversations.getWithMessages(convId);
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    const body = await c.req.json().catch(() => null);
    const parsed = startRunSchema.safeParse(body);
    if (!parsed.success) {
      return c.json(
        errorResponse('validation_error', 'Invalid run request payload', traceId, {
          issues: parsed.error.issues,
        }),
        400,
      );
    }

    const { run } = orchestrator.startRun({
      conversationId: convId,
      userRequest: parsed.data.message,
      ...(parsed.data.workspace_id !== undefined
        ? { workspaceId: parsed.data.workspace_id }
        : {}),
      traceId,
    });

    return c.json({ schema_version: SCHEMA_VERSION, run }, 202);
  });

  app.get('/api/conversations/:id/runs', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:read');
    const convId = c.req.param('id');
    const existing = conversations.getWithMessages(convId);
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    const data = orchestrator.listRunsForConversation(convId);
    return c.json({ schema_version: SCHEMA_VERSION, ...data });
  });

  app.get('/api/conversations/:id/runs/:runId', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:read');
    const existing = conversations.getWithMessages(c.req.param('id'));
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    const run = orchestrator.getRun(c.req.param('runId'));
    return c.json({ schema_version: SCHEMA_VERSION, run });
  });

  app.post('/api/conversations/:id/runs/:runId/cancel', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'run:cancel');
    const existing = conversations.getWithMessages(c.req.param('id'));
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    const run = orchestrator.cancelRun(c.req.param('runId'));
    return c.json({ schema_version: SCHEMA_VERSION, run });
  });

  app.get('/api/conversations/:id/runs/:runId/events', (c) => {
    const principal = c.get('principal');
    assertPermission(principal, 'conversation:read');
    const existing = conversations.getWithMessages(c.req.param('id'));
    assertResourceOwnership(
      existing.conversation.owner_id,
      principal.user_id,
      'conversation',
    );
    const runId = c.req.param('runId');
    const run = orchestrator.getRun(runId);
    const lastEventId =
      c.req.header('Last-Event-ID') ?? c.req.query('after_event_id');

    return streamSSE(c, async (stream) => {
      const seen = new Set<string>();
      const TERMINAL = new Set([
        'run.completed',
        'run.failed',
        'run.cancelled',
      ]);

      let terminalReached = false;
      const sendEvent = async (ev: import('../types/contracts.js').StreamEvent) => {
        if (seen.has(ev.event_id)) return;
        seen.add(ev.event_id);
        await stream.writeSSE({
          id: ev.event_id,
          event: ev.event_type,
          data: JSON.stringify(ev),
        });
        if (TERMINAL.has(ev.event_type)) {
          terminalReached = true;
        }
      };

      // Replay persisted events first
      const backlog = eventStore.listEvents(runId, lastEventId);
      for (const ev of backlog) {
        await sendEvent(ev);
      }

      if (
        terminalReached ||
        run.status === 'completed' ||
        run.status === 'failed' ||
        run.status === 'cancelled'
      ) {
        return;
      }

      await new Promise<void>((resolve) => {
        let closed = false;
        let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
        const finish = () => {
          if (closed) return;
          closed = true;
          if (heartbeatTimer) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
          unsubscribe();
          resolve();
        };

        heartbeatTimer = setInterval(() => {
          if (closed) return;
          void stream.write(': keepalive\n\n').catch(() => {
            finish();
          });
        }, 15_000);

        const unsubscribe = eventStore.subscribe(runId, (ev) => {
          void sendEvent(ev)
            .then(() => {
              if (TERMINAL.has(ev.event_type)) {
                finish();
              }
            })
            .catch(() => {
              finish();
            });
        });

        stream.onAbort(() => {
          finish();
        });
      });
    });
  });

  // --- Persistent Learning / Memory ---
  app.post('/v1/learning', async (c) => {
    const traceId = c.get('traceId');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    if (!deps.learning) {
      return c.json(errorResponse('internal_error', 'Learning service unavailable', traceId), 500);
    }
    const body = (await c.req.json().catch(() => null)) as {
      concept_key?: string;
      title?: string;
      content?: string;
      tags?: string[];
      metadata?: Record<string, unknown>;
    } | null;
    if (!body?.concept_key?.trim() || !body?.title?.trim() || !body?.content) {
      return c.json(
        errorResponse('validation_error', 'concept_key, title, and content are required', traceId),
        400,
      );
    }
    const record = deps.learning.saveConcept({
      conceptKey: body.concept_key,
      title: body.title,
      content: body.content,
      ...(Array.isArray(body.tags) ? { tags: body.tags } : {}),
      ...(body.metadata ? { metadata: body.metadata } : {}),
      ownerId: principal.user_id,
      traceId,
    });
    return c.json({ schema_version: SCHEMA_VERSION, record }, 201);
  });

  app.get('/v1/learning', (c) => {
    const traceId = c.get('traceId');
    const principal = c.get('principal');
    assertPermission(principal, 'workspace:read');
    if (!deps.learning) {
      return c.json(errorResponse('internal_error', 'Learning service unavailable', traceId), 500);
    }
    const q = c.req.query('q') ?? '';
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 10) || 10, 1), 50);
    const records = deps.learning.retrieveConcepts(q, principal.user_id, limit);
    return c.json({ schema_version: SCHEMA_VERSION, records });
  });

  // Global error handler
  app.onError((err, c) => {
    const traceId = c.get('traceId') || createId('task');
    if (err instanceof AuthenticationError) {
      return c.json(errorResponse('unauthorized', err.message, traceId), 401);
    }
    if (err instanceof ForbiddenError) {
      return c.json(errorResponse('unauthorized', err.message, traceId), 403);
    }
    if (err instanceof RateLimitExceededError) {
      c.header('Retry-After', String(err.retryAfterSeconds));
      return c.json(
        errorResponse('conflict', err.message, traceId),
        429,
      );
    }
    if (
      err instanceof FsGatewayError ||
      err instanceof WorkspaceError ||
      err instanceof ConversationError
    ) {
      return c.json(
        errorResponse(err.code, err.message, traceId),
        err.httpStatus as 400 | 401 | 403 | 404 | 409 | 500,
      );
    }
    if (err instanceof RunConflictError) {
      return c.json(
        errorResponse('conflict', err.message, traceId, { run_id: err.runId }),
        409,
      );
    }
    if (err instanceof RunNotFoundError) {
      return c.json(errorResponse('not_found', err.message, traceId), 404);
    }
    return c.json(
      errorResponse('internal_error', 'Internal runtime error', traceId),
      500,
    );
  });

  return app;
}

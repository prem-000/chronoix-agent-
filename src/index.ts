import { serve } from '@hono/node-server';
import { AutonomousCodingAgent } from './agents/coding/codingAgent.js';
import { PlannerAgent } from './agents/planner/plannerAgent.js';
import { WorkspaceAgent } from './agents/workspace/workspaceAgent.js';
import { ExecutionService } from './execution/executionService.js';
import { AuditLogger } from './audit/auditLogger.js';
import { createChronixApp, type ChronixRuntime } from './api/server.js';
import { loadConfig, type RuntimeConfig } from './config.js';
import { ContractValidator } from './contracts/validator.js';
import { ConversationService } from './conversations/conversationService.js';
import { openSqliteStore } from './db/sqlite.js';
import { DiagramService } from './diagrams/persistence/diagramService.js';
import { EvaluationService } from './evaluation/reporting/evaluationService.js';
import { DurableJobQueue } from './execution/queue/durableJobQueue.js';
import { DurableEventStore } from './events/eventStore.js';
import { ReadOnlyFsGateway } from './fs/readOnlyFsGateway.js';
import { GitHubAuthStore } from './github/auth/githubAuth.js';
import { GitHubReadOnlyClient } from './github/client/githubClient.js';
import { validateEnvConfig } from './infrastructure/config/envConfig.js';
import { WorkspaceIndexer } from './intelligence/workspaceIndexer.js';
import {
  BIG_PICKLE_MODEL_ID,
  createBigPickleOpenCodeConfig,
} from './llm/providers/bigPickle.config.js';
import { OpenAICompatibleProvider } from './llm/providers/openaiCompatible.provider.js';
import { OpenCodeCliProvider } from './llm/providers/opencodeCli.provider.js';
import type { LLMProvider } from './llm/providers/provider.interface.js';
import { type ExecutionMode, LLMRouter } from './llm/router/llmRouter.js';
import { LearningService } from './learning/learningService.js';
import { ChronixOrchestrator } from './orchestration/orchestrator.js';
import { ResearchService } from './research/researchService.js';
import { KeyRing } from './security/encryption/keyRing.js';
import { SlidingWindowRateLimiter } from './security/rate-limits/rateLimiter.js';
import { SessionManager } from './security/sessions/sessionManager.js';
import { SCHEMA_VERSION } from './utils/runtime.js';
import { LocalProjectDiscoveryService } from './workspace/localProjectDiscoveryService.js';
import { WorkspaceService } from './workspace/workspaceService.js';

function resolveExecutionMode(): ExecutionMode {
  const raw = process.env.CHRONIX_EXECUTION_MODE;
  if (raw === 'opencode_cli' || raw === 'direct_api' || raw === 'auto') {
    return raw;
  }
  return 'auto';
}

function buildConfiguredProviders(): LLMProvider[] {
  const providers: LLMProvider[] = [];
  const mode = resolveExecutionMode();
  if (process.env.OPENCODE_CLI_ENABLED === 'true' || mode === 'opencode_cli') {
    providers.push(
      new OpenCodeCliProvider({
        config: createBigPickleOpenCodeConfig({
          model: process.env.OPENCODE_MODEL || BIG_PICKLE_MODEL_ID,
        }),
        ...(process.env.OPENCODE_BIN ? { binaryPath: process.env.OPENCODE_BIN } : {}),
      }),
    );
  }
  if (process.env.OPENCODE_BASE_URL) {
    providers.push(
      new OpenAICompatibleProvider({
        config: {
          schema_version: SCHEMA_VERSION,
          provider_id: 'opencode',
          model: process.env.OPENCODE_MODEL || BIG_PICKLE_MODEL_ID,
          base_url: process.env.OPENCODE_BASE_URL,
          enabled: true,
          priority: 1,
          timeout_ms: 15000,
          max_retries: 1,
          supports_streaming: true,
        },
        ...(process.env.OPENCODE_API_KEY
          ? { apiKey: process.env.OPENCODE_API_KEY }
          : {}),
      }),
    );
  }
  if (process.env.OPENAI_COMPAT_BASE_URL) {
    providers.push(
      new OpenAICompatibleProvider({
        config: {
          schema_version: SCHEMA_VERSION,
          provider_id: 'openai_compat',
          model: process.env.OPENAI_COMPAT_MODEL || 'gpt-4o-mini',
          base_url: process.env.OPENAI_COMPAT_BASE_URL,
          enabled: true,
          priority: 2,
          timeout_ms: 15000,
          max_retries: 1,
          supports_streaming: true,
        },
        ...(process.env.OPENAI_COMPAT_API_KEY
          ? { apiKey: process.env.OPENAI_COMPAT_API_KEY }
          : {}),
      }),
    );
  }
  return providers;
}

export function bootstrapRuntime(
  overrides: Partial<RuntimeConfig> & {
    providers?: LLMProvider[];
    githubFetch?: typeof fetch;
    encryptionKey?: string;
    encryptionKeyVersion?: string;
    workerConcurrency?: number;
  } = {},
): ChronixRuntime {
  const env = validateEnvConfig(process.env, {
    ...(overrides.dataDir ? { dataDir: overrides.dataDir } : {}),
    ...(overrides.dbPath ? { dbPath: overrides.dbPath } : {}),
    ...(overrides.sessionSecret ? { sessionSecret: overrides.sessionSecret } : {}),
    ...(overrides.encryptionKey ? { encryptionKey: overrides.encryptionKey } : {}),
    ...(overrides.workerConcurrency ? { workerConcurrency: overrides.workerConcurrency } : {}),
    ...(overrides.encryptionKeyVersion
      ? { encryptionKeyVersion: overrides.encryptionKeyVersion }
      : {}),
    ...(overrides.timezone ? { timezone: overrides.timezone } : {}),
  });
  const config = loadConfig(overrides);
  const store = openSqliteStore(config.dbPath);
  const audit = new AuditLogger(store.db, config.timezone);
  const fsGateway = new ReadOnlyFsGateway(audit, {
    maxFileSizeBytes: config.maxFileSizeBytes,
    maxDirDepth: config.maxDirDepth,
  });
  const workspaces = new WorkspaceService(
    store.db,
    audit,
    fsGateway,
    config.timezone,
  );
  const validator = new ContractValidator();
  const indexer = new WorkspaceIndexer(store.db, fsGateway, config.timezone);
  const discovery = new LocalProjectDiscoveryService({
    workspaces,
    fsGateway,
    audit,
    indexer,
    validator,
  });
  const conversations = new ConversationService(
    store.db,
    validator,
    config.timezone,
  );
  const router = new LLMRouter({
    providers: overrides.providers ?? buildConfiguredProviders(),
    audit,
    executionMode: resolveExecutionMode(),
  });
  const planner = new PlannerAgent(validator, router);
  const workspaceAgent = new WorkspaceAgent(
    { workspaces, indexer, fsGateway },
    audit,
  );
  const eventStore = new DurableEventStore(store.db, validator, config.timezone);
  const keyRing = new KeyRing(
    { [env.encryptionKeyVersion]: env.encryptionKey },
    env.encryptionKeyVersion,
  );
  const sessions = new SessionManager(store.db, config.sessionSecret);
  const rateLimiter = new SlidingWindowRateLimiter();
  const jobQueue = new DurableJobQueue(store.db);

  const githubAuth = new GitHubAuthStore(
    store.db,
    keyRing,
    audit,
    config.timezone,
  );
  const githubClient = new GitHubReadOnlyClient({
    auth: githubAuth,
    audit,
    ...(overrides.githubFetch ? { fetchImpl: overrides.githubFetch } : {}),
  });
  const research = new ResearchService({
    db: store.db,
    client: githubClient,
    validator,
    eventStore,
    router,
    timezone: config.timezone,
  });
  const learning = new LearningService({
    db: store.db,
    audit,
    timezone: config.timezone,
  });
  const diagrams = new DiagramService({
    db: store.db,
    validator,
    workspaces,
    fsGateway,
    timezone: config.timezone,
  });
  const evaluations = new EvaluationService({
    db: store.db,
    validator,
    conversations,
    workspaces,
    fsGateway,
    indexer,
    research,
    eventStore,
    timezone: config.timezone,
  });
  const executionService = new ExecutionService({
    db: store.db,
    audit,
    timezone: config.timezone,
  });
  const codingAgent = new AutonomousCodingAgent({
    executionService,
    fsGateway,
    originalWorkspaceRoot: process.cwd(),
    router,
  });
  const orchestrator = new ChronixOrchestrator({
    db: store.db,
    conversations,
    planner,
    workspaceAgent,
    codingAgent,
    eventStore,
    validator,
    router,
    researchService: research,
    diagramService: diagrams,
    workspaces,
    discoveryService: discovery,
    indexer,
    maxConcurrentExecutions: env.workerConcurrency,
    timezone: config.timezone,
  });

  const defaultWsPath = process.env.CHRONIX_DEFAULT_WORKSPACE?.trim();
  if (defaultWsPath && workspaces.list(true).length === 0) {
    try {
      const bootActor = { type: 'system' as const, id: 'bootstrap' };
      const ws = workspaces.authorize({
        path: defaultWsPath,
        traceId: 'boot_default_workspace',
        actor: bootActor,
        ownerId: 'local_user',
      });
      indexer.indexWorkspace(
        {
          workspaceId: ws.id,
          canonicalRoot: ws.canonical_root,
          traceId: 'boot_default_workspace',
          actor: bootActor,
        },
        ws.name,
      );
    } catch (err) {
      console.warn(
        `Warning: failed to auto-attach default workspace "${defaultWsPath}": ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  const app = createChronixApp({
    config,
    store,
    audit,
    fsGateway,
    workspaces,
    discovery,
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
    learning,
    sessions,
    rateLimiter,
    maxRequestBodyBytes: env.maxRequestBodyBytes,
  });

  return {
    app,
    config,
    store,
    audit,
    fsGateway,
    workspaces,
    discovery,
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
    learning,
    sessions,
    keyRing,
    rateLimiter,
    jobQueue,
  };
}

// Start HTTP server only when executed directly
const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/'));

if (isMain) {
  const runtime = bootstrapRuntime();
  const recovered = runtime.orchestrator.recoverInterruptedRuns();
  if (recovered > 0) {
    console.log(`Recovered ${recovered} interrupted orchestration run(s) from SQLite.`);
  }
  const server = serve(
    {
      fetch: runtime.app.fetch,
      hostname: runtime.config.host,
      port: runtime.config.port,
    },
    (info) => {
      console.log(
        `Chronix local runtime listening on http://${runtime.config.host}:${info.port}`,
      );
      console.log(`Session token (bearer): ${runtime.config.sessionSecret}`);
    },
  );
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      console.error(
        `Error: API port ${runtime.config.port} on ${runtime.config.host} is already in use. ` +
          `Chronoix will not silently switch ports. Set CHRONIX_PORT_API to an available port or free port ${runtime.config.port}.`,
      );
    } else {
      console.error(`Chronix API server failed to start: ${err.message}`);
    }
    process.exit(1);
  });

  let draining = false;
  const gracefulShutdown = async (signalName: string) => {
    if (draining) return;
    draining = true;
    console.log(`Received ${signalName}; draining ${runtime.orchestrator.activeRunCount()} active run(s)...`);
    server.close();
    await runtime.orchestrator.drain(30_000);
    runtime.store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
  process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
}

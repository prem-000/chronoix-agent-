import type Database from 'better-sqlite3';
import type { ContractValidator } from '../contracts/validator.js';
import type { DurableEventStore } from '../events/eventStore.js';
import type { GitHubRawRepo, GitHubReadOnlyClient } from '../github/client/githubClient.js';
import { redactCliSensitiveText } from '../llm/providers/opencodeCli.provider.js';
import type { LLMRouter } from '../llm/router/llmRouter.js';
import type {
  GitHubCompatibility,
  GitHubEvidence,
  GitHubRepository,
  GitHubResearchReport,
} from '../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../utils/runtime.js';
import { analyzeCompatibility } from './compatibility/compatibilityAnalyzer.js';
import { verifyRepositoryEvidence } from './evidence/evidenceValidator.js';
import {
  DEFAULT_FRESHNESS_CONFIG,
  type FreshnessConfig,
  buildRepositoryRecord,
} from './freshness/freshnessAnalyzer.js';
import { type RankingWeights, rankRepositories } from './ranking/rankingEngine.js';
import {
  evaluateRepositorySuitability,
  isCliTaskRequest,
} from './suitabilityGate.js';

const KNOWN_TECH_KEYWORDS = [
  'LangGraph.js',
  'LangGraph',
  'Mastra',
  'TypeScript',
  'JavaScript',
  'Next.js',
  'Hono',
  'Redis',
  'Python',
  'FastAPI',
  'Django',
  'Rust',
  'Go',
  'React',
];

export function extractTechnologiesFromQuery(query: string): string[] {
  const lower = query.toLowerCase();
  const found: string[] = [];
  for (const tech of KNOWN_TECH_KEYWORDS) {
    if (lower.includes(tech.toLowerCase())) {
      if (tech === 'LangGraph' && found.includes('LangGraph.js')) continue;
      found.push(tech);
    }
  }
  return found;
}

const RESEARCH_QUERY_STOPWORDS = new Set([
  'find',
  'search',
  'look',
  'show',
  'list',
  'get',
  'recent',
  'open',
  'source',
  'open-source',
  'projects',
  'project',
  'using',
  'with',
  'that',
  'this',
  'github',
  'repos',
  'repo',
  'repositories',
  'repository',
  'relevant',
  'for',
  'the',
  'and',
  'implementing',
  'implement',
  'implementation',
  'system',
  'systems',
  'production',
  'ready',
  'production-ready',
  'best',
  'good',
  'suitable',
  'available',
  'approaches',
  'compare',
  'most',
  'how',
  'build',
  'create',
  'make',
  'into',
  'from',
  'what',
  'which',
  'about',
  'analyze',
  'analyse',
  'analysis',
  'dependencies',
  'dependency',
  'routes',
  'route',
  'workspace',
  'then',
  'research',
]);

export function buildFocusedQueries(
  userQuery: string,
  requiredTechs: string[],
  optionalTechs: string[],
  workspaceStack: string[] = [],
): string[] {
  const queries: string[] = [];
  if (requiredTechs.length > 0) {
    const cleanDomain = userQuery
      .replace(/[^\w\s-]/g, ' ')
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          !RESEARCH_QUERY_STOPWORDS.has(w.toLowerCase()) &&
          !requiredTechs.some((t) => t.toLowerCase() === w.toLowerCase()),
      )
      .slice(0, 2)
      .join(' ');
    const primary = cleanDomain
      ? `${requiredTechs.slice(0, 2).join(' ')} ${cleanDomain}`
      : requiredTechs.slice(0, 3).join(' ');
    queries.push(primary);
    if (optionalTechs.length > 0) {
      queries.push(`${requiredTechs.slice(0, 2).join(' ')} ${optionalTechs[0]}`);
    }
  }

  if (queries.length === 0) {
    const clean = Array.from(new Set(userQuery
      .replace(/\bsession\s+routes?\b/gi, ' ')
      .replace(/[^\w\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !RESEARCH_QUERY_STOPWORDS.has(w.toLowerCase()))
      .map((w) => w.toLowerCase())))
      .slice(0, 4)
      .join(' ');
    const baseQuery = clean || userQuery.slice(0, 80);
    const lowerStack = workspaceStack.map((s) => s.toLowerCase());
    const prefersTypeScript =
      lowerStack.some((s) => s.includes('typescript')) &&
      !/\b(python|rust|go|golang|ruby|php|java|elixir)\b/i.test(userQuery);
    const prefersNode =
      lowerStack.some((s) => s.includes('node') || s.includes('javascript')) &&
      !/\b(python|rust|go|golang|ruby|php|java|elixir)\b/i.test(userQuery);

    if (prefersTypeScript) {
      queries.push(`${baseQuery} language:TypeScript`);
    } else if (prefersNode) {
      queries.push(`${baseQuery} language:JavaScript`);
    } else {
      queries.push(baseQuery);
    }
  }

  return Array.from(new Set(queries)).map((q) => q.slice(0, 256));
}

export interface ResearchExecutionInput {
  query: string;
  requiredTechnologies?: string[];
  optionalTechnologies?: string[];
  maxRepositories?: number;
  weights?: Partial<RankingWeights>;
  freshnessConfig?: FreshnessConfig;
  workspaceStack?: string[];
  conversationId?: string | null;
  runId?: string | null;
  traceId?: string;
}

export interface SelectedRepository {
  full_name: string;
  html_url: string;
  clone_url: string;
  primary_language: string | null;
  default_branch: string;
  score: number;
  suitability_status: string;
  evidence_refs: string[];
  rationale: string;
}

export interface ModelInvocationRecord {
  agent_id: string;
  execution_id: string;
  provider: string;
  model: string;
  /** `succeeded` is used for a completed model generation; `completed` is
   * retained for historical evidence records. */
  status: 'succeeded' | 'completed' | 'failed';
  duration_ms: number;
  response_excerpt: string;
  error?: string;
}

export class ResearchService {
  private readonly db: Database.Database;
  private readonly client: GitHubReadOnlyClient;
  private readonly validator: ContractValidator;
  private readonly eventStore: DurableEventStore | undefined;
  private readonly router: LLMRouter | undefined;
  private readonly timezone: string;
  private readonly modelInvocations = new Map<string, ModelInvocationRecord>();
  private readonly selectedRepositories = new Map<string, SelectedRepository>();

  constructor(deps: {
    db: Database.Database;
    client: GitHubReadOnlyClient;
    validator: ContractValidator;
    eventStore?: DurableEventStore;
    router?: LLMRouter;
    timezone?: string;
  }) {
    this.db = deps.db;
    this.client = deps.client;
    this.validator = deps.validator;
    this.eventStore = deps.eventStore;
    this.router = deps.router;
    this.timezone = deps.timezone || 'UTC';
  }

  getModelInvocation(reportId: string): ModelInvocationRecord | null {
    return this.modelInvocations.get(reportId) ?? null;
  }

  getSelectedRepository(reportId: string): SelectedRepository | null {
    return this.selectedRepositories.get(reportId) ?? null;
  }

  private emit(
    input: ResearchExecutionInput,
    eventType: import('../types/contracts.js').StreamEvent['event_type'],
    payload: Record<string, unknown>,
  ): void {
    if (!this.eventStore || !input.conversationId || !input.runId) return;
    this.eventStore.publish({
      event_type: eventType,
      conversation_id: input.conversationId,
      run_id: input.runId,
      ...(input.traceId ? { trace_id: input.traceId } : {}),
      payload,
    });
  }

  async executeResearch(input: ResearchExecutionInput): Promise<GitHubResearchReport> {
    const traceId = input.traceId ?? createId('task');
    const reportId = createId('rr');
    const searchTs = nowRuntimeTimestamp(this.timezone);
    const searchedAt = searchTs.utc;

    const extracted = extractTechnologiesFromQuery(input.query);
    const requiredTechs =
      input.requiredTechnologies && input.requiredTechnologies.length > 0
        ? input.requiredTechnologies
        : extracted;
    const optionalTechs = input.optionalTechnologies ?? [];
    const queries = buildFocusedQueries(
      input.query,
      requiredTechs,
      optionalTechs,
      input.workspaceStack ?? [],
    );
    const maxRepos = Math.min(Math.max(input.maxRepositories ?? 5, 1), 25);

    this.emit(input, 'research.started', {
      report_id: reportId,
      query: input.query,
      queries,
      searched_at: searchedAt,
    });

    const discoveredMap = new Map<string, GitHubRawRepo>();
    let incompleteResults = false;
    const incompleteReasons: string[] = [];
    const uncertainties: string[] = [];

    // 1. Discovery across focused queries
    for (const q of queries) {
      this.emit(input, 'research.query.started', { query: q });
      try {
        const res = await this.client.searchRepositories(q, maxRepos, traceId);
        if (res.incomplete_results) {
          incompleteResults = true;
          incompleteReasons.push(`GitHub returned incomplete_results=true for query "${q}"`);
        }
        for (const item of res.items) {
          const key = item.full_name.toLowerCase();
          if (!discoveredMap.has(key)) {
            discoveredMap.set(key, item);
          }
        }
        this.emit(input, 'research.query.completed', {
          query: q,
          returned: res.items.length,
          incomplete_results: res.incomplete_results,
        });
      } catch (err) {
        incompleteResults = true;
        const msg = err instanceof Error ? err.message : 'GitHub search failed';
        incompleteReasons.push(`Query "${q}" failed: ${msg}`);
        uncertainties.push(`Search query "${q}" failed: ${msg}`);
      }
    }

    const candidates = Array.from(discoveredMap.values()).slice(0, maxRepos);
    const repositories: GitHubRepository[] = [];
    const allEvidence: GitHubEvidence[] = [];
    const compatibilityList: GitHubCompatibility[] = [];
    const repoManifests = new Map<string, string>();
    const repoRootEntries = new Map<string, string[]>();

    // 2. Enrichment, existence revalidation, freshness, evidence & compatibility
    for (const rawCandidate of candidates) {
      const owner = rawCandidate.owner.login;
      const repoName = rawCandidate.name;

      this.emit(input, 'repository.discovered', {
        full_name: rawCandidate.full_name,
        html_url: rawCandidate.html_url,
      });

      let verifiedRaw: GitHubRawRepo;
      try {
        // Revalidate existence & authorization before inspecting
        verifiedRaw = await this.client.getRepository(owner, repoName, traceId);
      } catch (err) {
        incompleteResults = true;
        const msg = err instanceof Error ? err.message : 'Repository verification failed';
        uncertainties.push(`Skipped ${rawCandidate.full_name}: ${msg}`);
        continue;
      }

      let languages: Record<string, number> = {};
      try {
        languages = await this.client.getLanguages(owner, repoName, traceId);
      } catch (err) {
        uncertainties.push(
          `Languages unavailable for ${verifiedRaw.full_name}: ${err instanceof Error ? err.message : 'error'}`,
        );
      }

      let lastCommitAt: string | null = null;
      try {
        const commits = await this.client.getLatestCommits(owner, repoName, 1, traceId);
        const topDate =
          commits[0]?.commit?.committer?.date ?? commits[0]?.commit?.author?.date ?? null;
        lastCommitAt = topDate;
      } catch (err) {
        uncertainties.push(
          `Latest commit timestamp unavailable for ${verifiedRaw.full_name}: ${err instanceof Error ? err.message : 'error'}`,
        );
      }

      const retrievedAt = nowRuntimeTimestamp(this.timezone).utc;
      const repoRecord = buildRepositoryRecord({
        raw: verifiedRaw,
        languages,
        lastCommitAt,
        searchedAt,
        retrievedAt,
        config: input.freshnessConfig ?? DEFAULT_FRESHNESS_CONFIG,
      });
      repositories.push(repoRecord);

      this.emit(input, 'repository.inspected', {
        full_name: repoRecord.full_name,
        freshness: repoRecord.freshness.classification,
      });

      const { evidence, uncertainties: evUncertainties } =
        await verifyRepositoryEvidence({
          client: this.client,
          repo: repoRecord,
          technologies: [...requiredTechs, ...optionalTechs],
          traceId,
        });

      allEvidence.push(...evidence);
      uncertainties.push(...evUncertainties);

      // Capture root entries and manifest content for strict suitability gate
      try {
        if (typeof this.client.listRootContents === 'function') {
          const entries = await this.client.listRootContents(repoRecord.owner, repoRecord.name, traceId);
          repoRootEntries.set(repoRecord.full_name, entries.map((e) => e.name));
          const manifestName = entries.find((e) =>
            ['pyproject.toml', 'setup.py', 'package.json'].includes(e.name.toLowerCase()),
          )?.path;
          if (manifestName) {
            const mf = await this.client.getFileContent(repoRecord.owner, repoRecord.name, manifestName, traceId);
            if (mf) repoManifests.set(repoRecord.full_name, mf.content);
          }
        }
      } catch {
        // Recorded via suitability gate as missing manifest/root evidence
      }

      for (const ev of evidence) {
        this.emit(input, 'evidence.verified', {
          repository: ev.repository,
          technology: ev.technology,
          strength: ev.strength,
          status: ev.status,
          file_path: ev.file_path,
        });
      }

      compatibilityList.push(
        analyzeCompatibility({
          repo: repoRecord,
          evidence,
          requiredTechnologies: requiredTechs,
          ...(input.workspaceStack ? { workspaceStack: input.workspaceStack } : {}),
        }),
      );
    }

    // 3. Transparent weighted ranking
    const comparison = rankRepositories({
      repositories,
      evidence: allEvidence,
      technologies: [...requiredTechs, ...optionalTechs],
      ...(input.weights ? { weights: input.weights } : {}),
    });

    // 4. Recommendations with explicit caveats
    const recommendations = comparison.entries.slice(0, 3).map((entry) => {
      const repo = repositories.find((r) => r.full_name === entry.repository)!;
      const verifiedCount = allEvidence.filter(
        (e) => e.repository === entry.repository && e.status === 'verified',
      ).length;
      const weakCount = allEvidence.filter(
        (e) => e.repository === entry.repository && e.status === 'weak',
      ).length;

      const caveats: string[] = [];
      if (repo.archived) caveats.push('Repository is archived on GitHub.');
      if (repo.freshness.classification === 'Stale') {
        caveats.push(repo.freshness.reason);
      }
      if (verifiedCount === 0 && weakCount > 0) {
        caveats.push('Only README mentions were found; source usage is not verified.');
      } else if (verifiedCount === 0) {
        caveats.push('No manifest or source implementation evidence was verified.');
      }
      if (incompleteResults) {
        caveats.push('Search or enrichment returned partial results.');
      }

      return {
        repository: entry.repository,
        rationale: `Score ${entry.total_score}/100 (Freshness: ${repo.freshness.classification}, Verified evidence: ${verifiedCount}).`,
        caveats,
      };
    });

    if (discoveredMap.size === 0 || repositories.length === 0) {
      incompleteResults = true;
      if (discoveredMap.size === 0) {
        incompleteReasons.push('No GitHub repositories were discovered for the search query');
      } else {
        incompleteReasons.push(
          `Discovered ${discoveredMap.size} repositories, but 0 could be inspected`,
        );
      }
    }

    const report: GitHubResearchReport = {
      schema_version: SCHEMA_VERSION,
      report_id: reportId,
      conversation_id: input.conversationId ?? null,
      run_id: input.runId ?? null,
      query: input.query,
      searched_at: searchedAt,
      timezone: searchTs.timezone,
      queries_executed: queries,
      discovered_count: discoveredMap.size,
      inspected_count: repositories.length,
      incomplete_results: incompleteResults,
      incomplete_reason:
        incompleteReasons.length > 0 ? incompleteReasons.join('; ') : null,
      repositories,
      evidence: allEvidence,
      compatibility: compatibilityList,
      comparison,
      recommendations,
      uncertainties: Array.from(new Set(uncertainties)),
    };

    const check = this.validator.validate('github-research-report.schema.json', report);
    if (!check.valid) {
      throw new Error(
        `Research report failed schema validation: ${check.errors.join('; ')}`,
      );
    }

    this.persistReport(report);

    // Build structured repository selection passing strict suitability gate
    for (const entry of comparison.entries) {
      const candidateRepo = repositories.find((r) => r.full_name === entry.repository);
      if (!candidateRepo) continue;
      const gate = evaluateRepositorySuitability({
        repo: candidateRepo,
        evidence: allEvidence,
        query: input.query,
        manifestContent: repoManifests.get(candidateRepo.full_name) ?? '',
        rootEntries: repoRootEntries.get(candidateRepo.full_name) ?? [],
      });
      if (!gate.suitable) {
        uncertainties.push(
          `Rejected ${candidateRepo.full_name} for autonomous execution: ${gate.reasons.join('; ')}`,
        );
        continue;
      }
      const compat = compatibilityList.find((c) => c.repository === entry.repository);
      const rec = recommendations.find((r) => r.repository === entry.repository);
      const repoEvIds = allEvidence
        .filter((e) => e.repository === entry.repository)
        .map((e) => e.evidence_id);
      if (/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(candidateRepo.html_url)) {
        this.selectedRepositories.set(report.report_id, {
          full_name: candidateRepo.full_name,
          html_url: candidateRepo.html_url,
          clone_url: `${candidateRepo.html_url}.git`,
          primary_language: candidateRepo.primary_language ?? null,
          default_branch: candidateRepo.default_branch,
          score: entry.total_score,
          // This record is only created after the strict autonomous-execution
          // suitability gate has passed. Compatibility remains in the report;
          // do not overwrite verified suitability with its descriptive label.
          suitability_status: 'suitable',
          evidence_refs: repoEvIds,
          rationale: rec?.rationale ?? `Passed suitability gate (${entry.total_score}/100)`,
        });
        break;
      }
    }
    if (isCliTaskRequest(input.query) && !this.selectedRepositories.has(report.report_id) && repositories.length > 0) {
      uncertainties.push('No discovered repository satisfied the strict CLI suitability gate.');
    }

    // Optional LLM suitability synthesis via LLMRouter (e.g. OpenCode Big Pickle)
    if (this.router && this.router.listProviders().length > 0 && repositories.length > 0) {
      const execId = createId('exec');
      const invStart = Date.now();
      try {
        const repoLines = repositories
          .map((r) => `- ${r.full_name} (${r.primary_language ?? 'unknown'}, ${r.freshness.classification})`)
          .join('\n');
        const llmRes = await this.router.generate({
          schema_version: SCHEMA_VERSION,
          messages: [
            {
              role: 'system',
              content:
                'You are the Chronix ResearchAgent. Briefly assess library suitability for the user query using ONLY the inspected repositories below. Do not invent repositories or files.',
            },
            {
              role: 'user',
              content: `Query: ${input.query}\nInspected repositories:\n${repoLines}`,
            },
          ],
          temperature: 0.1,
          max_tokens: 300,
          trace_id: traceId,
        });
        this.modelInvocations.set(report.report_id, {
          agent_id: 'github_research_engine',
          execution_id: execId,
          provider: llmRes.provider_id,
          model: llmRes.model,
          status: 'completed',
          duration_ms: llmRes.latency_ms,
          response_excerpt: redactCliSensitiveText(llmRes.content).slice(0, 600),
        });
      } catch (err) {
        this.modelInvocations.set(report.report_id, {
          agent_id: 'github_research_engine',
          execution_id: execId,
          provider: this.router.listProviders()[0]?.id ?? 'unknown',
          model: this.router.listProviders()[0]?.config.model ?? 'unknown',
          status: 'failed',
          duration_ms: Date.now() - invStart,
          response_excerpt: '',
          error: redactCliSensitiveText(err instanceof Error ? err.message : String(err)),
        });
      }
    }

    if (incompleteResults) {
      this.emit(input, 'research.partial', {
        report_id: report.report_id,
        reason: report.incomplete_reason,
      });
    }
    if (report.discovered_count === 0 || report.inspected_count === 0) {
      this.emit(input, 'research.failed', {
        report_id: report.report_id,
        discovered_count: report.discovered_count,
        inspected_count: report.inspected_count,
        reason: report.incomplete_reason,
      });
    } else {
      this.emit(input, 'research.completed', {
        report_id: report.report_id,
        discovered_count: report.discovered_count,
        inspected_count: report.inspected_count,
        incomplete_results: report.incomplete_results,
      });
    }

    return report;
  }

  private persistReport(report: GitHubResearchReport): void {
    const now = nowRuntimeTimestamp(this.timezone).utc;
    this.db
      .prepare(
        `INSERT INTO research_reports (
          report_id, conversation_id, run_id, query, searched_at, report_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(report_id) DO UPDATE SET report_json = excluded.report_json`,
      )
      .run(
        report.report_id,
        report.conversation_id ?? null,
        report.run_id ?? null,
        report.query,
        report.searched_at,
        JSON.stringify(report),
        now,
      );
  }

  getReport(reportId: string): GitHubResearchReport | null {
    const row = this.db
      .prepare('SELECT report_json FROM research_reports WHERE report_id = ?')
      .get(reportId) as { report_json: string } | undefined;
    return row ? (JSON.parse(row.report_json) as GitHubResearchReport) : null;
  }

  listReportsForConversation(conversationId: string): GitHubResearchReport[] {
    const rows = this.db
      .prepare(
        'SELECT report_json FROM research_reports WHERE conversation_id = ? ORDER BY created_at DESC',
      )
      .all(conversationId) as Array<{ report_json: string }>;
    return rows.map((r) => JSON.parse(r.report_json) as GitHubResearchReport);
  }

  rerankReport(
    reportId: string,
    weights: Partial<RankingWeights>,
  ): GitHubResearchReport | null {
    const existing = this.getReport(reportId);
    if (!existing) return null;

    const techs = extractTechnologiesFromQuery(existing.query);
    const updatedComparison = rankRepositories({
      repositories: existing.repositories,
      evidence: existing.evidence,
      technologies: techs,
      weights,
    });

    const updated: GitHubResearchReport = {
      ...existing,
      comparison: updatedComparison,
    };
    this.persistReport(updated);
    return updated;
  }
}

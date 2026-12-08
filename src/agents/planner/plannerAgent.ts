import type { ContractValidator } from '../../contracts/validator.js';
import type { LLMRouter } from '../../llm/router/llmRouter.js';
import type { RequestClassification } from '../../orchestration/requestClassifier.js';
import type { Plan, PlanStep, ProjectDiscoveryResult } from '../../types/contracts.js';
import {
  SCHEMA_VERSION,
  createId,
  nowRuntimeTimestamp,
} from '../../utils/runtime.js';

export interface PlannerInput {
  conversationId: string;
  taskId: string;
  userRequest: string;
  workspaceId: string | null;
  classification?: RequestClassification;
  discoveryResult?: ProjectDiscoveryResult | null;
  timezone?: string;
}

export interface PlannerOutput {
  plan: Plan;
  provider_metadata?: {
    provider_id: string;
    model: string;
    latency_ms: number;
  };
}

const SUPPORTED_AGENTS = ['workspace', 'research', 'execution', 'planner', 'system'] as const;

export class InvalidAgentAssignmentError extends Error {}

function isResearchRequest(userRequest: string): boolean {
  const lower = userRequest.toLowerCase();
  return /\bgithub\b|\bexternal\s+repositor(?:y|ies)\b|\bopen[- ]source\b|\brepos?\b|\brepositories\b/.test(lower) ||
    (lower.includes('find') && (lower.includes('project') || lower.includes('library') || lower.includes('agent')));
}

function isAutonomousExecutionRequest(userRequest: string): boolean {
  const lower = userRequest.toLowerCase();
  return /\bclone\b|\bvenv\b|\bvirtual\s+environment\b|\binstall\s+dependencies\b|\bimplement\s+(?:a\s+)?feature\b|\brun\s+tests\b|\bautonomous\b/.test(lower);
}

function buildDeterministicSteps(
  userRequest: string,
  hasWorkspace: boolean,
  classification?: RequestClassification,
  discoveryResult?: ProjectDiscoveryResult | null,
): Array<{
  title: string;
  description: string;
  agent: PlanStep['agent'];
}> {
  const lower = userRequest.toLowerCase();
  const steps: Array<{
    title: string;
    description: string;
    agent: PlanStep['agent'];
  }> = [];

  if (discoveryResult) {
    if (discoveryResult.status === 'FOUND') {
      steps.push({
        title: 'Discover and resolve local project',
        description: `Resolved local project "${discoveryResult.projectName ?? 'workspace'}" (${discoveryResult.workspaceId}) via ${discoveryResult.matchMethod} (score ${discoveryResult.matchScore}).`,
        agent: 'workspace',
      });
      steps.push({
        title: 'Inspect workspace',
        description: 'Retrieve workspace authorization status and project index.',
        agent: 'workspace',
      });
      steps.push({
        title: 'Prepare discovery summary',
        description: 'Return resolved project identity and preserved analysis scope without modifying source files.',
        agent: 'system',
      });
      return steps;
    }

    if (discoveryResult.status === 'MULTIPLE_MATCHES') {
      steps.push({
        title: 'Resolve ambiguous local project selection',
        description: `Multiple authorized local projects matched "${discoveryResult.projectName ?? 'request'}". Ask user to select one while preserving task context.`,
        agent: 'planner',
      });
      return steps;
    }

    if (discoveryResult.status === 'NOT_FOUND') {
      steps.push({
        title: 'Search authorized local workspaces',
        description: `No matching authorized local project found for "${discoveryResult.projectName ?? 'request'}". Offer workspace connection/authorization.`,
        agent: 'planner',
      });
      return steps;
    }

    steps.push({
      title: 'Validate local project authorization and path safety',
      description: `Local project discovery rejected (${discoveryResult.status}).`,
      agent: 'planner',
    });
    return steps;
  }

  if (!hasWorkspace && classification?.mode === 'ambiguous') {
    steps.push({
      title: 'Request targeted clarification',
      description:
        classification.clarification_question ??
        'Ask one targeted clarification question to disambiguate Mode A vs Mode B.',
      agent: 'planner',
    });
    return steps;
  }

  if (!hasWorkspace && classification?.mode === 'mode_a_new_project') {
    steps.push({
      title: 'Research technologies and reference repositories',
      description: `Research open-source technologies and architecture patterns for ${classification.analysis_scopes.join(', ')}.`,
      agent: 'research',
    });
    if (isAutonomousExecutionRequest(userRequest)) {
      steps.push({
        title: 'Execute autonomous repository development',
        description:
          'Clone selected repository in isolated temp directory, create environment, install dependencies, implement feature, run tests, and clean up.',
        agent: 'execution',
      });
    }
    steps.push({
      title: 'Synthesize Mode A planning deliverables',
      description:
        'Plan architecture, business logic, requirements, and testing strategy without requiring a local workspace.',
      agent: 'system',
    });
    return steps;
  }

  if (!hasWorkspace && classification?.mode === 'mode_b_existing_project') {
    steps.push({
      title: 'Capture existing-project analysis scope',
      description: `Record Mode B target project (${classification.project_name ?? 'unspecified'}) and scopes (${classification.analysis_scopes.join(', ')}) for Phase 16 discovery.`,
      agent: 'planner',
    });
    if (isResearchRequest(userRequest)) {
      steps.push({
        title: 'Research GitHub repositories',
        description:
          'Search public GitHub repositories, verify evidence, check freshness, and rank candidates.',
        agent: 'research',
      });
    }
    if (isAutonomousExecutionRequest(userRequest)) {
      steps.push({
        title: 'Execute autonomous repository development',
        description:
          'Clone selected repository in isolated temp directory, create environment, install dependencies, implement feature, run tests, and clean up.',
        agent: 'execution',
      });
    }
    steps.push({
      title: 'Prepare Phase 16 discovery handoff',
      description:
        'Return structured Mode B request classification without modifying any external application.',
      agent: 'system',
    });
    return steps;
  }

  const needsResearch = isResearchRequest(userRequest);

  if (hasWorkspace) {
    steps.push({
      title: 'Inspect workspace',
      description: 'Retrieve workspace authorization status and project index.',
      agent: 'workspace',
    });

    if (
      lower.includes('depend') ||
      lower.includes('package') ||
      lower.includes('auth') ||
      lower.includes('session') ||
      lower.includes('issue') ||
      lower.includes('problem') ||
      lower.includes('architect')
    ) {
      steps.push({
        title: 'Analyze dependencies',
        description: 'Inspect dependency graph, direct/transitive edges, cycles, and unresolved references.',
        agent: 'workspace',
      });
    }

    if (
      lower.includes('architect') ||
      lower.includes('module') ||
      lower.includes('structure') ||
      lower.includes('explain') ||
      lower.includes('how') ||
      lower.includes('file')
    ) {
      steps.push({
        title: 'Inspect architecture and key modules',
        description: 'Retrieve architecture summary and search relevant source files for evidence.',
        agent: 'workspace',
      });
    }

    if (steps.length === 1 && !needsResearch) {
      steps.push({
        title: 'Search workspace evidence',
        description: 'Search indexed project chunks for files relevant to the request.',
        agent: 'workspace',
      });
    }
  } else if (!needsResearch) {
    steps.push({
      title: 'Check workspace context',
      description: 'No workspace is attached; clarify scope or answer from available context.',
      agent: 'planner',
    });
  }

  if (needsResearch) {
    steps.push({
      title: 'Research GitHub repositories',
      description: 'Search public GitHub repositories, verify evidence, check freshness, and rank candidates.',
      agent: 'research',
    });
  }

  if (isAutonomousExecutionRequest(userRequest)) {
    steps.push({
      title: 'Execute autonomous repository development',
      description: 'Clone selected repository in isolated temp directory, create environment, install dependencies, implement feature, run tests, and clean up.',
      agent: 'execution',
    });
  }

  steps.push({
    title: 'Validate findings',
    description: 'Verify every factual claim has supporting file or tool evidence.',
    agent: 'system',
  });
  steps.push({
    title: 'Prepare evidence-backed response',
    description: 'Synthesize verified findings into a concise engineering response.',
    agent: 'system',
  });

  return steps;
}

export class PlannerAgent {
  readonly id = 'mastra_planner_agent';
  private readonly validator: ContractValidator;
  private readonly router: LLMRouter | undefined;

  constructor(validator: ContractValidator, router?: LLMRouter) {
    this.validator = validator;
    this.router = router;
  }

  async createPlan(
    input: PlannerInput,
    signal?: AbortSignal,
  ): Promise<PlannerOutput> {
    if (signal?.aborted) {
      throw new Error('Planner cancelled');
    }
    const ts = nowRuntimeTimestamp(input.timezone);
    const planId = createId('plan');
    let providerMeta: PlannerOutput['provider_metadata'];
    let rawSteps = buildDeterministicSteps(
      input.userRequest,
      input.workspaceId !== null,
      input.classification,
      input.discoveryResult,
    );

    const skipLlmForModeClarificationOrHandoff =
      Boolean(input.discoveryResult) ||
      (input.workspaceId === null &&
        (input.classification?.mode === 'ambiguous' ||
          input.classification?.mode === 'mode_b_existing_project'));

    // Optionally ask LLM Router to refine step decomposition when providers are enabled
    if (!skipLlmForModeClarificationOrHandoff && this.router && this.router.listProviders().length > 0) {
      try {
        const llmRes = await this.router.generate(
          {
            schema_version: SCHEMA_VERSION,
            messages: [
              {
                role: 'system',
                content:
                  'You are the Chronix Planner. Return ONLY a JSON array of 3-6 steps, each with {"title": string, "description": string, "agent": "workspace"|"research"|"execution"|"planner"|"system"}. Explicit GitHub or external repository research requires a research step. Cloning/installing/implementing/testing requires an execution step. Never invent files or mark steps completed.',
              },
              {
                role: 'user',
                content: `Workspace attached: ${input.workspaceId !== null}. Request: ${input.userRequest}`,
              },
            ],
            temperature: 0.1,
            max_tokens: 600,
          },
          signal,
        );

        providerMeta = {
          provider_id: llmRes.provider_id,
          model: llmRes.model,
          latency_ms: llmRes.latency_ms,
        };

        const parsed = JSON.parse(llmRes.content) as unknown;
        if (Array.isArray(parsed)) {
          for (const step of parsed) {
            if (!step || typeof step !== 'object' || !SUPPORTED_AGENTS.includes((step as { agent: typeof SUPPORTED_AGENTS[number] }).agent)) {
              throw new InvalidAgentAssignmentError(`Unsupported planner agent assignment: ${String((step as { agent?: unknown } | null)?.agent)}`);
            }
          }
        }
        if (
          Array.isArray(parsed) &&
          parsed.length >= 2 &&
          parsed.length <= 8 &&
          parsed.every(
            (s) =>
              s &&
              typeof s === 'object' &&
              typeof (s as Record<string, unknown>).title === 'string' &&
              SUPPORTED_AGENTS.includes(
                (s as { agent: typeof SUPPORTED_AGENTS[number] }).agent,
              ),
          )
        ) {
          rawSteps = parsed.map((s) => {
            const obj = s as Record<string, unknown>;
            return {
              title: String(obj.title).slice(0, 120),
              description: typeof obj.description === 'string' ? obj.description : '',
              agent: obj.agent as PlanStep['agent'],
            };
          });
        }
      } catch (err) {
        if (err instanceof InvalidAgentAssignmentError) throw err;
        // Deterministic decomposition fallback if LLM is unavailable or returns non-JSON
      }
    }

    if (isResearchRequest(input.userRequest) && !rawSteps.some((step) => step.agent === 'research')) {
      const researchStep = buildDeterministicSteps(input.userRequest, input.workspaceId !== null)
        .find((step) => step.agent === 'research');
      if (researchStep) rawSteps.push(researchStep);
    }

    if (isAutonomousExecutionRequest(input.userRequest) && !rawSteps.some((step) => step.agent === 'execution')) {
      const execStep = buildDeterministicSteps(input.userRequest, input.workspaceId !== null)
        .find((step) => step.agent === 'execution');
      if (execStep) {
        const lastNonSystemIdx = rawSteps.findIndex((s) => s.agent === 'system');
        if (lastNonSystemIdx >= 0) {
          rawSteps.splice(lastNonSystemIdx, 0, execStep);
        } else {
          rawSteps.push(execStep);
        }
      }
    }

    const steps: PlanStep[] = rawSteps.map((s, idx) => ({
      schema_version: SCHEMA_VERSION,
      step_id: createId('step'),
      index: idx,
      title: s.title,
      ...(s.description ? { description: s.description } : {}),
      agent: s.agent,
      // Planner must NEVER mark steps completed
      status: 'pending',
    }));

    // Link execution steps to depend on the preceding research step if present
    const researchStepId = steps.find((s) => s.agent === 'research')?.step_id;
    if (researchStepId) {
      for (const s of steps) {
        if (s.agent === 'execution') {
          s.depends_on = [researchStepId];
        }
      }
    }

    const plan: Plan = {
      schema_version: SCHEMA_VERSION,
      plan_id: planId,
      conversation_id: input.conversationId,
      task_id: input.taskId,
      goal: input.userRequest.slice(0, 200),
      status: 'draft',
      steps,
      created_at: ts.utc,
      updated_at: ts.utc,
    };

    const validation = this.validator.validate('plan.schema.json', plan);
    if (!validation.valid) {
      throw new Error(
        `Planner generated invalid plan: ${validation.errors.join('; ')}`,
      );
    }

    return {
      plan,
      ...(providerMeta ? { provider_metadata: providerMeta } : {}),
    };
  }
}

import { z } from 'zod';
import type { LLMRouter } from '../llm/router/llmRouter.js';
import { SCHEMA_VERSION } from '../utils/runtime.js';

export const RequestModeSchema = z.enum([
  'mode_a_new_project',
  'mode_b_existing_project',
  'ambiguous',
]);
export type RequestMode = z.infer<typeof RequestModeSchema>;

export const AnalysisScopeSchema = z.enum([
  'architecture',
  'business_logic',
  'security',
  'performance',
  'ui_ux',
  'testing',
  'dependencies',
  'feature_addition',
  'improvement_planning',
  'general_analysis',
]);
export type AnalysisScope = z.infer<typeof AnalysisScopeSchema>;

export const RequestClassificationSchema = z.object({
  schema_version: z.string().min(1),
  mode: RequestModeSchema,
  confidence: z.enum(['high', 'medium', 'low']),
  project_name: z.string().min(1).nullable(),
  analysis_scopes: z.array(AnalysisScopeSchema).min(1),
  constraints: z.array(z.string()),
  desired_outcome: z.string().min(1).nullable(),
  workspace_required: z.boolean(),
  ready_for_phase_16_discovery: z.boolean(),
  clarification_question: z.string().min(1).nullable(),
  rationale: z.string().min(1),
});
export type RequestClassification = z.infer<typeof RequestClassificationSchema>;

const GENERIC_PROJECT_WORDS = new Set([
  'my',
  'our',
  'the',
  'this',
  'that',
  'existing',
  'current',
  'local',
  'new',
  'project',
  'app',
  'application',
  'repo',
  'repository',
  'codebase',
  'system',
  'platform',
  'service',
  'workspace',
  'a',
  'an',
  'for',
  'with',
  'in',
  'on',
  'of',
  'to',
  'and',
  'or',
  'is',
  'are',
  'was',
  'which',
  'using',
  'has',
  'have',
  'from',
  'named',
  'called',
  'check',
  'analyze',
  'analyse',
  'evaluate',
]);

export function extractProjectName(userRequest: string): string | null {
  const patterns = [
    /\b(?:my|our|the)\s+(?:existing\s+|current\s+|local\s+)?["'`]?([A-Za-z][A-Za-z0-9_.-]{1,40})["'`]?\s+(?:project|app|application|repo|repository|codebase|system)\b/i,
    /\b(?:project|app|application|repo|repository|codebase)\s+(?:named|called)\s+["'`]?([A-Za-z][A-Za-z0-9_.-]{1,40})["'`]?/i,
    /\b(?:called|named)\s+["'`]?([A-Za-z][A-Za-z0-9_.-]{1,40})["'`]?/i,
    /\b(?:my|our|the)\s+(?:existing\s+|current\s+|local\s+)?(?:project|app|application|repo|repository|codebase|system)\s+["'`]?([A-Za-z][A-Za-z0-9_.-]{1,40})["'`]?(?=\s|$|[.,;!?])/i,
  ];

  for (const re of patterns) {
    const m = re.exec(userRequest);
    const candidate = m?.[1]?.trim();
    if (candidate && !GENERIC_PROJECT_WORDS.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return null;
}

export function extractAnalysisScopes(
  userRequest: string,
  mode: RequestMode,
): AnalysisScope[] {
  const lower = userRequest.toLowerCase();
  const scopes = new Set<AnalysisScope>();

  if (/\b(security|vulnerab\w*|xss|csrf|ssrf|injection|owasp|secret\w*|auth(?:entication|orization)?)\b/.test(lower)) {
    scopes.add('security');
  }
  if (/\b(performance|latency|throughput|scalab\w*|memory|cpu|speed|optimi[sz]\w*)\b/.test(lower)) {
    scopes.add('performance');
  }
  if (/\b(business\s+logic|domain\s+rule\w*|workflow\w*|state\s+machine\w*|billing|invoic\w*|payment\w*|attendance)\b/.test(lower)) {
    scopes.add('business_logic');
  }
  if (/\b(ui\/ux|ui|ux|user\s+interface|accessibility|wcag|responsive|layout|frontend)\b/.test(lower)) {
    scopes.add('ui_ux');
  }
  if (/\b(architect\w*|structure|module\w*|system\s+design|diagram\w*|component\w*)\b/.test(lower)) {
    scopes.add('architecture');
  }
  if (/\b(test\w*|qa|coverage|regression|pytest|vitest|unit\s+test\w*|integration)\b/.test(lower)) {
    scopes.add('testing');
  }
  if (/\b(dependenc\w*|package\w*|librar\w*|tech\s+stack|stack|github|repositor\w*)\b/.test(lower)) {
    scopes.add('dependencies');
  }
  if (/\badd\b[\s\w-]{0,40}\b(feature|functionality|support|integration|module|endpoint|payment)\b|\bimplement\b|\bintegrate\b/.test(lower)) {
    scopes.add('feature_addition');
  }
  if (/\b(improv\w*|refactor\w*|upgrade\w*|moderni[sz]\w*|enhanc\w*)\b/.test(lower)) {
    scopes.add('improvement_planning');
  }

  if (scopes.size === 0) {
    if (mode === 'mode_a_new_project') {
      return ['architecture', 'business_logic', 'dependencies', 'testing'];
    }
    return ['general_analysis'];
  }
  return Array.from(scopes);
}

export function extractConstraints(userRequest: string): string[] {
  const constraints = new Set<string>();
  const lower = userRequest.toLowerCase();

  if (/\bai[- ]powered\b/.test(lower)) {
    constraints.add('AI-powered');
  }
  if (/\bread[- ]only\b/.test(lower)) {
    constraints.add('read-only');
  }
  for (const match of userRequest.matchAll(/\b(?:using|with|without|must\s+(?:support|use|have))\s+([^.,;!?]{3,60})/gi)) {
    const item = match[1]?.trim();
    if (item) constraints.add(item);
  }
  return Array.from(constraints);
}

export function classifyUserRequestDeterministic(input: {
  userRequest: string;
  hasWorkspace?: boolean;
}): RequestClassification {
  const trimmed = input.userRequest.trim();
  const lower = trimmed.toLowerCase();
  const hasWorkspace = Boolean(input.hasWorkspace);
  const projectName = extractProjectName(trimmed);

  // Explicit existing-project indicators (Mode B)
  const hasExistingOwnerCue =
    /\bmy\s+(?:existing\s+|current\s+|local\s+)?(?:[^\s]+\s+)?(?:project|app|application|repo|repository|codebase|system)\b/i.test(trimmed) ||
    /\b(?:existing|current|local)\s+(?:project|app|application|repo|repository|codebase|system)\b/i.test(trimmed) ||
    /\bthis\s+(?:project|app|application|repo|repository|codebase|workspace)\b/i.test(trimmed) ||
    /\bto\s+my\s+(?:project|app|application|codebase)\b/i.test(trimmed);

  const hasExplicitGithubOnlyResearch =
    /\bgithub\b|\bopen[- ]source\b|\bexternal\s+repositor/i.test(trimmed) && !hasExistingOwnerCue;

  // Greenfield / New-project cues (Mode A)
  const hasCreationVerb =
    /\b(build|create|design|plan|architect|develop|make|propose|scaffold|start)\b/i.test(trimmed);
  const hasAppDomainNoun =
    /\b(app|application|system|platform|portal|dashboard|service|tool|website|saas|assistant|engine)\b/i.test(trimmed);

  // Ambiguity cues: very short or vague pronoun/verb requests with neither clear Mode A domain nor Mode B cue
  const isVaguePronounOnly =
    /\b(it|this|that|the\s+app|the\s+project|something)\b/i.test(trimmed) &&
    !hasExistingOwnerCue &&
    !hasWorkspace &&
    !hasExplicitGithubOnlyResearch &&
    !(hasCreationVerb && hasAppDomainNoun);

  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const isTooUnderspecified =
    !hasExistingOwnerCue &&
    !hasWorkspace &&
    !hasExplicitGithubOnlyResearch &&
    !(hasCreationVerb && hasAppDomainNoun) &&
    (wordCount <= 5 || isVaguePronounOnly);

  if (isTooUnderspecified || isVaguePronounOnly) {
    return {
      schema_version: SCHEMA_VERSION,
      mode: 'ambiguous',
      confidence: 'low',
      project_name: projectName,
      analysis_scopes: ['general_analysis'],
      constraints: extractConstraints(trimmed),
      desired_outcome: null,
      workspace_required: false,
      ready_for_phase_16_discovery: false,
      clarification_question:
        'Are you planning a new application from scratch, or analyzing an existing local project (if existing, please share its project name and what you want checked)?',
      rationale: 'Request is underspecified and lacks clear new-application scope or existing-project reference.',
    };
  }

  if (hasExistingOwnerCue || (hasWorkspace && !hasCreationVerb)) {
    const scopes = extractAnalysisScopes(trimmed, 'mode_b_existing_project');
    return {
      schema_version: SCHEMA_VERSION,
      mode: 'mode_b_existing_project',
      confidence: projectName || hasExistingOwnerCue ? 'high' : 'medium',
      project_name: projectName,
      analysis_scopes: scopes,
      constraints: extractConstraints(trimmed),
      desired_outcome: projectName
        ? `Analyze existing project "${projectName}" (${scopes.join(', ')})`
        : `Analyze existing local project (${scopes.join(', ')})`,
      workspace_required: true,
      ready_for_phase_16_discovery: true,
      clarification_question: null,
      rationale: projectName
        ? `Detected Mode B existing-project request targeting "${projectName}".`
        : 'Detected Mode B existing-project request without an explicit project name.',
    };
  }

  // Mode A — New Project Planning (or research-driven ideation)
  const scopes = extractAnalysisScopes(trimmed, 'mode_a_new_project');
  return {
    schema_version: SCHEMA_VERSION,
    mode: 'mode_a_new_project',
    confidence: hasCreationVerb && hasAppDomainNoun ? 'high' : 'medium',
    project_name: projectName,
    analysis_scopes: scopes,
    constraints: extractConstraints(trimmed),
    desired_outcome: `Research technologies and plan architecture, business logic, requirements, and testing for: ${trimmed.slice(0, 120)}`,
    workspace_required: false,
    ready_for_phase_16_discovery: false,
    clarification_question: null,
    rationale: 'Detected Mode A greenfield application planning request; no local workspace is required.',
  };
}

export async function classifyUserRequest(
  input: {
    userRequest: string;
    hasWorkspace?: boolean;
    router?: LLMRouter;
  },
  signal?: AbortSignal,
): Promise<RequestClassification> {
  const baseline = classifyUserRequestDeterministic(input);

  if (!input.router || input.router.listProviders().length === 0) {
    return baseline;
  }

  try {
    const llmRes = await input.router.generate(
      {
        schema_version: SCHEMA_VERSION,
        messages: [
          {
            role: 'system',
            content:
              'Classify the user request into JSON with keys: {"mode":"mode_a_new_project"|"mode_b_existing_project"|"ambiguous","confidence":"high"|"medium"|"low","project_name":string|null,"analysis_scopes":string[],"constraints":string[],"desired_outcome":string|null,"clarification_question":string|null,"rationale":string}. Return JSON only.',
          },
          {
            role: 'user',
            content: `Workspace attached: ${Boolean(input.hasWorkspace)}. Request: ${input.userRequest}`,
          },
        ],
        temperature: 0,
        max_tokens: 350,
      },
      signal,
    );

    const parsed = JSON.parse(llmRes.content) as Record<string, unknown>;
    const candidate: RequestClassification = {
      schema_version: SCHEMA_VERSION,
      mode: RequestModeSchema.parse(parsed.mode ?? baseline.mode),
      confidence: z.enum(['high', 'medium', 'low']).parse(parsed.confidence ?? baseline.confidence),
      project_name:
        typeof parsed.project_name === 'string' && parsed.project_name.trim()
          ? parsed.project_name.trim()
          : baseline.project_name,
      analysis_scopes: Array.isArray(parsed.analysis_scopes)
        ? z.array(AnalysisScopeSchema).min(1).parse(parsed.analysis_scopes)
        : baseline.analysis_scopes,
      constraints: Array.isArray(parsed.constraints)
        ? parsed.constraints.map((c) => String(c))
        : baseline.constraints,
      desired_outcome:
        typeof parsed.desired_outcome === 'string' && parsed.desired_outcome.trim()
          ? parsed.desired_outcome.trim()
          : baseline.desired_outcome,
      workspace_required: (parsed.mode ?? baseline.mode) === 'mode_b_existing_project',
      ready_for_phase_16_discovery:
        (parsed.mode ?? baseline.mode) === 'mode_b_existing_project',
      clarification_question:
        (parsed.mode ?? baseline.mode) === 'ambiguous'
          ? (typeof parsed.clarification_question === 'string' && parsed.clarification_question.trim()
              ? parsed.clarification_question.trim()
              : baseline.clarification_question ??
                'Could you clarify whether you are planning a new project or analyzing an existing local project?')
          : null,
      rationale:
        typeof parsed.rationale === 'string' && parsed.rationale.trim()
          ? parsed.rationale.trim()
          : baseline.rationale,
    };
    return RequestClassificationSchema.parse(candidate);
  } catch {
    return baseline;
  }
}

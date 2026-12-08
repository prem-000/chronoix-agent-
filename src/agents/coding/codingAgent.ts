import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import type {
  CommandExecutionResult,
  ExecutionService,
  ExecutionStatus,
} from '../../execution/executionService.js';
import type { ReadOnlyFsGateway } from '../../fs/readOnlyFsGateway.js';
import { redactCliSensitiveText } from '../../llm/providers/opencodeCli.provider.js';
import type { LLMRouter } from '../../llm/router/llmRouter.js';
import type { ModelInvocationRecord, SelectedRepository } from '../../research/researchService.js';
import { isCliTaskRequest } from '../../research/suitabilityGate.js';
import { SCHEMA_VERSION, createId } from '../../utils/runtime.js';
import type { AgentExecutionRecord, ToolCallRecord } from '../mastraAdapter.js';
import {
  type PatchSnapshot,
  applyPatchWithSnapshot,
  parseLlmPatchResponse,
  rollbackPatch,
} from './patchManager.js';

export interface CodingStageRecord {
  stage:
    | 'clone'
    | 'venv'
    | 'install'
    | 'baseline_test'
    | 'regression_test'
    | 'inspect'
    | 'llm_generate'
    | 'implement'
    | 'test'
    | 'quality'
    | 'docs_generate'
    | 'docs_render'
    | 'cli_verify'
    | 'cleanup';
  status: ExecutionStatus;
  execution_id?: string;
  command?: string;
  exit_code?: number | null;
  evidence?: string;
  error?: string;
}

export interface RepairAttemptRecord {
  attempt: number;
  execution_id: string;
  status: 'completed' | 'failed';
  error_summary?: string;
  patch_diff?: string;
  duration_ms: number;
}

export interface CodingAgentResult {
  record: AgentExecutionRecord;
  stages: CodingStageRecord[];
  commands: CommandExecutionResult[];
  model_invocations: ModelInvocationRecord[];
  repair_attempts: RepairAttemptRecord[];
  files_inspected: string[];
  modified_upstream_files: string[];
  created_test_files: string[];
  generated_patch_diff: string;
  /** Every generated diff is retained, including rolled-back repair attempts. */
  generated_patch_history?: Array<{
    attempt: number;
    execution_id: string;
    diff: string;
    model_response: string;
    applied: boolean;
    validation_error?: string;
  }>;
  findings: string[];
  evidenceItems: Array<{
    evidence_id: string;
    locator: string;
    note: string;
  }>;
  rendered_documentation_evidence?: {
    source_file: string;
    rendered_file: string;
    hierarchy: string[];
    section_id: string;
    heading: string;
    heading_level: string;
    description: string;
    command_example: string;
    html_excerpt: string;
  };
  cleanup_verified: boolean;
  workspace_integrity_verified: boolean;
  workspace_tree_hash_before?: string;
  workspace_tree_hash_after?: string;
  cleanup_path?: string;
}

export type RenderedDocumentationEvidence = NonNullable<
  CodingAgentResult['rendered_documentation_evidence']
>;

function findUpstreamPythonFiles(repoDir: string): string[] {
  const found: string[] = [];
  const skipDirs = new Set([
    '.git',
    '.github',
    '.venv',
    'node_modules',
    '__pycache__',
    'docs',
    'tests',
    'test',
    'chronix_ext',
  ]);
  const skipFiles = new Set(['setup.py', 'bench.py', 'conftest.py', 'noxfile.py']);

  const walk = (current: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) {
          walk(path.join(current, ent.name));
        }
      } else if (ent.name.endsWith('.py') && !skipFiles.has(ent.name) && !ent.name.startsWith('test_')) {
        found.push(path.join(current, ent.name));
      }
    }
  };
  walk(repoDir);
  return found.sort((a, b) => {
    const score = (p: string) =>
      p.endsWith('cli.py') ? 0 : p.includes(`${path.sep}src${path.sep}`) ? 1 : 2;
    return score(a) - score(b);
  });
}

function findFirstTestFile(repoDir: string): string | null {
  for (const dirName of ['tests', 'test']) {
    const tdir = path.join(repoDir, dirName);
    if (!fs.existsSync(tdir)) continue;
    try {
      const entries = fs.readdirSync(tdir, { withFileTypes: true });
      const match = entries.find((e) => e.isFile() && e.name.startsWith('test_') && e.name.endsWith('.py'));
      if (match) return path.join(tdir, match.name);
    } catch {}
  }
  return null;
}

function detectCliScriptName(repoDir: string): string | null {
  const pyproject = path.join(repoDir, 'pyproject.toml');
  if (!fs.existsSync(pyproject)) return null;
  const content = fs.readFileSync(pyproject, 'utf8');
  const scriptsSection = /\[project\.scripts\]([\s\S]*?)(?:\n\[|$)/.exec(content);
  if (!scriptsSection?.[1]) return null;
  const lineMatch = /^\s*([A-Za-z0-9_.-]+)\s*=/m.exec(scriptsSection[1]);
  return lineMatch?.[1] ?? null;
}

function excerptFile(content: string, maxHeadLines = 160, maxTailLines = 60): string {
  const lines = content.split(/\r?\n/);
  if (lines.length <= maxHeadLines + maxTailLines) {
    return content;
  }
  return [
    ...lines.slice(0, maxHeadLines),
    `# ... (${lines.length - maxHeadLines - maxTailLines} lines omitted) ...`,
    ...lines.slice(-maxTailLines),
  ].join('\n');
}

/** Keep credentials out of source context sent to the coding model. */
function redactSourceContext(content: string): string {
  return redactCliSensitiveText(content).replace(
    /\b([A-Z][A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE_KEY)[A-Z0-9_]*)\s*=\s*[^\r\n]+/g,
    '$1 = [REDACTED]',
  );
}

export function failureReferencedPythonFiles(errorText: string): string[] {
  const found = new Set<string>();
  // Pytest commonly reports `tests/test_file.py:line`. Only retain a normal
  // repository-relative Python path; absolute and traversal paths are ignored.
  const re = /(?:^|\s)([A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)+\.py)(?::\d+)?/gm;
  for (const match of errorText.matchAll(re)) {
    const rel = match[1]?.replace(/\\/g, '/');
    if (
      rel &&
      !path.isAbsolute(rel) &&
      !rel.split('/').some((part) => part === '..' || part.length === 0)
    ) {
      found.add(rel);
    }
  }
  return [...found].slice(0, 3);
}

export function documentationPathsReferencedByTest(content: string): string[] {
  const found = new Set<string>();
  const re = /(?:docs[\\/][A-Za-z0-9_.-]+(?:[\\/][A-Za-z0-9_.-]+)*\.(?:md|rst|txt)|README(?:\.[A-Za-z0-9_-]+)?)/g;
  for (const match of content.matchAll(re)) {
    const rel = match[0].replace(/\\/g, '/');
    if (!rel.split('/').some((part) => part === '..' || part.length === 0)) found.add(rel);
  }
  if (/documented_commands|commands_are_documented/.test(content)) {
    for (const match of content.matchAll(/["']([A-Za-z0-9_.-]+\.rst)["']/g)) {
      found.add(`docs/${match[1]}`);
    }
  }
  return [...found].slice(0, 3);
}

export function discoverIntegrationFiles(repoDir: string, task: string, limit = 12): string[] {
  const terms = Array.from(new Set(task.toLowerCase().match(/[a-z][a-z0-9_-]{3,}/g) ?? []));
  const candidates: Array<{ rel: string; score: number }> = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 4) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!['.git', '.venv', 'node_modules', '__pycache__', 'build', 'dist'].includes(entry.name)) {
          walk(path.join(dir, entry.name), depth + 1);
        }
        continue;
      }
      if (!/\.(py|md|rst|txt|toml)$/i.test(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = path.relative(repoDir, abs).replace(/\\/g, '/');
      if (/(?:\.egg-info|\.dist-info)(?:\/|$)/i.test(rel) || /(?:^|\/)(?:SOURCES|top_level|dependency_links)\.txt$/i.test(rel)) continue;
      let content: string;
      try {
        if (fs.statSync(abs).size > 250_000) continue;
        content = fs.readFileSync(abs, 'utf8');
      } catch {
        continue;
      }
      const lower = content.toLowerCase();
      const name = rel.toLowerCase();
      let score = 0;
      if (task.toLowerCase().includes(name)) score += 100;
      if (name.includes('cli')) score += 5;
      if (name.includes('command')) score += 4;
      if (name.includes('doc')) score += 3;
      if (/tests?\//.test(name) && /(document|command|cli)/i.test(content)) score += 6;
      if (/\.md$|\.rst$/.test(name) && /(cli|command|subcommand)/i.test(content)) score += 2;
      if (/\.py$/.test(name) && /@\w+\.command|@\w+\.group|click\.Group/.test(content)) score += 4;
      for (const term of terms) if (lower.includes(term)) score += 1;
      if (score > 0) candidates.push({ rel, score });
    }
  };
  walk(repoDir, 0);
  return candidates
    .sort((a, b) => b.score - a.score || a.rel.localeCompare(b.rel))
    .slice(0, limit)
    .map(({ rel }) => rel);
}

export function boundModelContext(integrationMap: string[], fileBlocks: string[], maxChars = 18_000): string {
  const mapSection = `Repository integration map:\n${integrationMap.join('\n')}\n\n`.slice(0, maxChars);
  const remaining = Math.max(0, maxChars - mapSection.length);
  let context = '';
  for (const block of prioritizeRepositoryContext(fileBlocks)) {
    const separator = context ? '\n\n' : '';
    const available = remaining - context.length - separator.length;
    if (available <= 0) break;
    context += separator + (block.length > available ? `${block.slice(0, available)}\n[context truncated]` : block);
  }
  return `${mapSection}${context}`.slice(0, maxChars);
}

export function numberedRelevantContext(rel: string, content: string, maxChars = 8_000): string {
  const lines = content.split(/\r?\n/);
  if (rel.replace(/\\/g, '/').toLowerCase() === 'docs/cli.rst') {
    const tail: string[] = [];
    let size = 0;
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const entry = `${index + 1}: ${lines[index]}`;
      if (size + entry.length + 1 > maxChars - 100) break;
      tail.push(entry);
      size += entry.length + 1;
    }
    return [`### ${rel} (actual CLI documentation command examples near the file end)`, ...tail.reverse()].join('\n');
  }
  if (rel.replace(/\\/g, '/').toLowerCase() === 'docs/cli-reference.rst') {
    const anchors = lines.flatMap((line, index) => /^\s*\.\.\s+_cli_ref_[^:]+:/.test(line) ? [index] : []);
    const selectedAnchors = [...new Set([...anchors.slice(0, 3), ...anchors.slice(-8)])];
    const indexes = new Set<number>();
    // The beginning of sqlite-utils' CLI reference contains the Cog program
    // and its narrative-reference map. Without those real lines a model can
    // only guess at generated output that the next Cog run would overwrite.
    for (let index = 0; index < Math.min(lines.length, 95); index += 1) indexes.add(index);
    for (const anchor of selectedAnchors) {
      for (let j = Math.max(0, anchor - 2); j <= Math.min(lines.length - 1, anchor + 5); j += 1) indexes.add(j);
    }
    const output = [`### ${rel} (actual command registry lines; neighboring entries)`];
    for (const index of [...indexes].sort((a, b) => a - b)) {
      const entry = `${index + 1}: ${lines[index]}`;
      if (output.join('\n').length + entry.length + 1 > maxChars) break;
      output.push(entry);
    }
    return output.join('\n');
  }
  const relevant = new Set<number>();
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*(=+|-+|#+)\s*$/.test(lines[i]!) || /command|subcommand|CLI reference|usage/i.test(lines[i]!)) {
      for (let j = Math.max(0, i - 4); j <= Math.min(lines.length - 1, i + 8); j += 1) relevant.add(j);
    }
  }
  const selected = relevant.size ? [...relevant].sort((a, b) => a - b) : lines.map((_, i) => i);
  const output = [`### ${rel} (actual repository lines)`];
  for (const index of selected) {
    const entry = `${index + 1}: ${lines[index]}`;
    if (output.join('\n').length + entry.length + 1 > maxChars) break;
    output.push(entry);
  }
  return output.join('\n');
}

export function numberedCliContext(rel: string, content: string, maxChars = 5_000): string {
  const lines = content.split(/\r?\n/);
  const selected = new Set<number>();
  const blocks: Array<{ start: number; score: number }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*@cli\.(?:command|group)\b/.test(lines[i]!)) {
      const end = Math.min(lines.length, i + 18);
      const text = lines.slice(i, end).join('\n').toLowerCase();
      const score = (/json|click\.echo/.test(text) ? 4 : 0) + (/version|info|plugins/.test(text) ? 2 : 0);
      blocks.push({ start: i, score });
    }
  }
  for (let i = 0; i < Math.min(45, lines.length); i += 1) selected.add(i);
  const preferred = blocks.sort((a, b) => b.score - a.score || b.start - a.start).slice(0, 12);
  for (const { start } of preferred) {
    for (let i = Math.max(0, start - 2); i < Math.min(lines.length, start + 14); i += 1) selected.add(i);
  }
  for (let i = Math.max(0, lines.length - 36); i < lines.length; i += 1) selected.add(i);
  const output = [`### ${rel} (actual Click command contexts)`];
  for (const index of [...selected].sort((a, b) => a - b)) {
    const entry = `${index + 1}: ${lines[index]}`;
    if (output.join('\n').length + entry.length + 1 > maxChars) break;
    output.push(entry);
  }
  return output.join('\n');
}

function prioritizeRepositoryContext(blocks: string[]): string[] {
  const priority = (block: string): number => {
    const header = block.slice(0, 220).toLowerCase();
    if (header.includes('sqlite_utils/cli.py')) return 100;
    if (header.includes('docs/cli-reference.rst')) return 95;
    if (header.includes('docs/cli.rst')) return 92;
    if (header.includes('tests/test_docs.py')) return 90;
    if (header.includes('tests/test_cli.py')) return 80;
    if (header.includes('pyproject.toml')) return 60;
    if (/tests\/.*\.py/.test(header)) return 50;
    if (/\.py/.test(header)) return 40;
    return 10;
  };
  return [...blocks].sort((a, b) => priority(b) - priority(a));
}

export function composeRepairPrompt(input: {
  attempt: number;
  maxAttempts: number;
  failureEvidence: string;
  featureRequest: string;
  integrationMap: string[];
  fileContextBlocks: string[];
}): string {
  return `Repair attempt ${input.attempt}/${input.maxAttempts}.\nThe previous edit failed. Correct only the failed file edit using the new evidence below. Do not repeat rejected search/replace text. Return a unified_diff hunk based only on the actual numbered file lines provided. Other previous edits will be retained automatically.\n\n${input.failureEvidence.slice(-10_000)}\n\nFeature request: ${input.featureRequest}\n\n${boundModelContext(input.integrationMap, input.fileContextBlocks, 14_000)}\n\nReturn a JSON patch plan containing the corrected edit for the failed file.`;
}

export function numberedLineWindow(rel: string, content: string, line: number, radius = 24): string {
  const lines = content.split(/\r?\n/);
  const start = Math.max(0, line - radius - 1);
  const end = Math.min(lines.length, line + radius);
  return [`### ${rel} exact mismatch context`, ...lines.slice(start, end).map((text, offset) => `${start + offset + 1}: ${text}`)].join('\n');
}

/** Extract source lines closest to a rejected snippet, without echoing guessed context. */
export function numberedClosestContext(rel: string, content: string, rejectedSnippet: string, maxChars = 6_000): string {
  const lines = content.split(/\r?\n/);
  const terms = Array.from(
    new Set(
      (rejectedSnippet.toLowerCase().match(/[a-z][a-z0-9_-]{2,}/g) ?? []).filter(
        (term) => !['self', 'return', 'click', 'echo', 'command'].includes(term),
      ),
    ),
  );
  const scored = lines.map((line, index) => ({
    index,
    score: terms.reduce((score, term) => score + (line.toLowerCase().includes(term) ? 1 : 0), 0),
  }));
  const best = scored.sort((a, b) => b.score - a.score || a.index - b.index)[0];
  const line = best?.score ? best.index + 1 : 1;
  const radius = best?.score ? 18 : Math.min(30, lines.length);
  return numberedLineWindow(rel, content, line, radius).slice(0, maxChars);
}

export function integrationRole(rel: string, content: string): string {
  const lower = content.toLowerCase();
  if (/tests?\//.test(rel) && /document/.test(lower)) return 'tests command/documentation registration';
  if (/tests?\//.test(rel)) return 'existing regression-test convention';
  if (/\.md$|\.rst$/.test(rel)) return 'CLI or feature documentation';
  if (/\.py$/.test(rel) && /@\w+\.command|click\.Group/.test(content)) return 'CLI command registration and implementation';
  return 'project configuration or contribution convention';
}

export function integrationContextGaps(paths: string[]): string[] {
  const normalized = paths.map((entry) => entry.replace(/\\/g, '/').toLowerCase());
  const gaps: string[] = [];
  if (!normalized.some((entry) => /\.py$/.test(entry) && !/^tests?\//.test(entry))) gaps.push('command implementation/registration');
  if (!normalized.some((entry) => /\.(rst|md)$/.test(entry) && /(cli|command|reference)/.test(entry))) gaps.push('CLI documentation registry');
  if (!normalized.some((entry) => /^tests?\//.test(entry) && entry.endsWith('.py'))) gaps.push('regression-test convention');
  return gaps;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function requestedCliSubcommand(request: string): string | undefined {
  const explicit = /\bsubcommand\s+[`"']([a-z0-9][a-z0-9-]*)[`"']/i.exec(request)?.[1];
  if (explicit) return explicit;
  return /`([a-z0-9][a-z0-9-]*)`/.exec(request)?.[1];
}

function requestsRenderedDocumentation(request: string): boolean {
  return /\b(?:docs?|document(?:ation|ed)?|restructuredtext|rst|render(?:ed|ing)?)\b/i.test(request);
}

function htmlText(fragment: string): string {
  return fragment
    .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchingHtmlSection(html: string, sectionStart: number): string {
  const tagPattern = /<\/?section\b[^>]*>/gi;
  tagPattern.lastIndex = sectionStart;
  let depth = 0;
  let sawOpeningTag = false;
  for (let match = tagPattern.exec(html); match; match = tagPattern.exec(html)) {
    if (/^<\/section/i.test(match[0])) {
      depth -= 1;
      if (sawOpeningTag && depth === 0) return html.slice(sectionStart, tagPattern.lastIndex);
    } else {
      sawOpeningTag = true;
      depth += 1;
    }
  }
  throw new Error('Rendered documentation section was not closed');
}

/**
 * Proves that a CLI guide is a real top-level RST section and survives a
 * Sphinx HTML build as visible prose and a command example.
 */
export function validateRenderedCliDocumentation(input: {
  rstSource: string;
  indexSource: string;
  renderedHtml: string;
  command: string;
  cliScript: string;
}): RenderedDocumentationEvidence {
  const lines = input.rstSource.replace(/\r\n/g, '\n').split('\n');
  const headingIndex = lines.findIndex(
    (line, index) =>
      line === input.command &&
      index + 1 < lines.length &&
      /^=+$/.test(lines[index + 1] ?? '') &&
      (lines[index + 1]?.length ?? 0) >= input.command.length,
  );
  if (headingIndex < 0) {
    throw new Error(
      `Visible documentation validation failed: docs/cli.rst needs an unindented "${input.command}" heading with a top-level '=' underline`,
    );
  }

  let sectionEnd = lines.length;
  for (let index = headingIndex + 2; index < lines.length - 1; index += 1) {
    if (lines[index] && !/^\s/.test(lines[index]!) && /^=+$/.test(lines[index + 1] ?? '')) {
      sectionEnd = index;
      break;
    }
  }
  const sourceSection = lines.slice(headingIndex, sectionEnd).join('\n');
  if (/^\s*\.\.\s+(?:raw|only|include|literalinclude)::/im.test(sourceSection)) {
    throw new Error('Visible documentation validation failed: hidden, raw, or included content is not accepted');
  }
  if (/^\s*\.\.(?:\s+[^:]+)?\s*$/m.test(sourceSection)) {
    throw new Error('Visible documentation validation failed: RST comments are not accepted');
  }

  const codeBlockIndex = lines.findIndex(
    (line, index) => index > headingIndex && index < sectionEnd && /^\.\. code-block:: bash\s*$/.test(line),
  );
  if (codeBlockIndex < 0) {
    throw new Error('Visible documentation validation failed: a real bash code-block example is required');
  }
  const descriptionLines = lines
    .slice(headingIndex + 2, codeBlockIndex)
    .filter((line) => line.trim() && !line.trimStart().startsWith('.. '));
  if (descriptionLines.join(' ').trim().length < 12) {
    throw new Error('Visible documentation validation failed: a prose description is required');
  }
  const commandExample = `${input.cliScript} ${input.command}`;
  if (!lines.slice(codeBlockIndex + 1, sectionEnd).some((line) => /^\s{4,}/.test(line) && line.trim() === commandExample)) {
    throw new Error(`Visible documentation validation failed: code block must contain exactly "${commandExample}"`);
  }
  if (!/^\s{3,}cli\s*$/m.test(input.indexSource)) {
    throw new Error('Rendered documentation hierarchy failed: docs/cli.rst is not in the index toctree');
  }

  const sectionPattern = new RegExp(`<section\\s+id=["']${escapeRegExp(input.command)}["'][^>]*>`, 'i');
  const sectionMatch = sectionPattern.exec(input.renderedHtml);
  if (!sectionMatch || sectionMatch.index < 0) {
    throw new Error(`Rendered documentation validation failed: #${input.command} is absent from cli.html`);
  }
  const htmlSection = matchingHtmlSection(input.renderedHtml, sectionMatch.index);
  const headingMatch = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/i.exec(htmlSection);
  const renderedHeading = headingMatch
    ? htmlText(
        (headingMatch[2] ?? '').replace(
          /<a\b[^>]*class=["'][^"']*headerlink[^"']*["'][^>]*>[\s\S]*?<\/a>/gi,
          '',
        ),
      )
    : '';
  if (!headingMatch || headingMatch[1] !== '2' || renderedHeading !== input.command) {
    throw new Error(
      `Rendered documentation hierarchy failed: expected h2 "${input.command}", found ${headingMatch ? `h${headingMatch[1]} "${renderedHeading}"` : 'no heading'}`,
    );
  }
  const paragraphMatch = /<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(htmlSection);
  const description = paragraphMatch ? htmlText(paragraphMatch[1] ?? '') : '';
  if (description.length < 12 || description === commandExample) {
    throw new Error('Rendered documentation validation failed: visible descriptive prose is absent');
  }
  if (!htmlText(htmlSection).includes(commandExample)) {
    throw new Error(`Rendered documentation validation failed: visible example "${commandExample}" is absent`);
  }

  return {
    source_file: 'docs/cli.rst',
    rendered_file: 'docs/_build/chronix-html/cli.html',
    hierarchy: ['index', 'cli', input.command],
    section_id: input.command,
    heading: renderedHeading,
    heading_level: 'h2',
    description,
    command_example: commandExample,
    html_excerpt: htmlSection.slice(0, 4_000),
  };
}

function hasSuccessfulModelInvocation(status: ModelInvocationRecord['status']): boolean {
  return status === 'succeeded' || status === 'completed';
}

export function isRepeatedPatch(patch: unknown, previousFingerprints: Set<string>): boolean {
  const value = patch && typeof patch === 'object' && 'edits' in patch
    ? (patch as { edits: unknown }).edits
    : patch;
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  if (previousFingerprints.has(fingerprint)) return true;
  previousFingerprints.add(fingerprint);
  return false;
}

function mergeRepairPlan(
  previous: ReturnType<typeof parseLlmPatchResponse>,
  correction: ReturnType<typeof parseLlmPatchResponse>,
): ReturnType<typeof parseLlmPatchResponse> {
  const edits = new Map(previous.edits.map((edit) => [edit.file_path, edit]));
  for (const edit of correction.edits) edits.set(edit.file_path, edit);
  return {
    ...previous,
    ...correction,
    edits: [...edits.values()],
    ...((correction.feature_verify_args ?? previous.feature_verify_args)
      ? { feature_verify_args: correction.feature_verify_args ?? previous.feature_verify_args }
      : {}),
  };
}

export class AutonomousCodingAgent {
  readonly id = 'autonomous_coding_agent';
  private readonly executionService: ExecutionService;
  private readonly fsGateway: ReadOnlyFsGateway | undefined;
  private readonly originalWorkspaceRoot: string | undefined;
  private readonly router: LLMRouter | undefined;
  private readonly maxRepairAttempts: number;

  constructor(deps: {
    executionService: ExecutionService;
    fsGateway?: ReadOnlyFsGateway;
    originalWorkspaceRoot?: string;
    router?: LLMRouter;
    maxRepairAttempts?: number;
  }) {
    this.executionService = deps.executionService;
    this.fsGateway = deps.fsGateway;
    this.originalWorkspaceRoot = deps.originalWorkspaceRoot;
    this.router = deps.router;
    this.maxRepairAttempts = Math.min(Math.max(deps.maxRepairAttempts ?? 3, 0), 3);
  }

  async executeAutonomousRepoTask(input: {
    selectedRepo: SelectedRepository;
    userRequest: string;
    runId: string;
    taskId: string;
    stepId: string;
    extraAllowedRoots?: string[];
    signal?: AbortSignal;
  }): Promise<CodingAgentResult> {
    const startedAt = new Date().toISOString();
    const stages: CodingStageRecord[] = [];
    const commands: CommandExecutionResult[] = [];
    const modelInvocations: ModelInvocationRecord[] = [];
    const repairAttempts: RepairAttemptRecord[] = [];
    const generatedPatchHistory: NonNullable<CodingAgentResult['generated_patch_history']> = [];
    const toolCalls: ToolCallRecord[] = [];
    const findings: string[] = [];
    const evidenceItems: CodingAgentResult['evidenceItems'] = [];
    const errors: string[] = [];
    const filesInspected: string[] = [];
    let modifiedUpstreamFiles: string[] = [];
    let createdTestFiles: string[] = [];
    let generatedPatchDiff = '';
    let renderedDocumentationEvidence: RenderedDocumentationEvidence | undefined;
    const requestedCommand = requestedCliSubcommand(input.userRequest);
    const documentationRequested = requestsRenderedDocumentation(input.userRequest);
    let renderedDocumentationRequired = false;

    const beforeTreeHash =
      this.fsGateway && this.originalWorkspaceRoot
        ? this.fsGateway.computeWorkspaceTreeHash(this.originalWorkspaceRoot)
        : undefined;

    const { execution_id: wsExecId, tempDir } = this.executionService.createTempWorkspace('coding');
    const repoDir = path.join(tempDir, 'repo');
    let cleanupVerified = false;
    const isCliTask = isCliTaskRequest(input.userRequest);

    const recordCommand = (
      stage: CodingStageRecord['stage'],
      cmdRes: CommandExecutionResult,
      evidenceNote: string,
      recordFailureAsError = true,
    ) => {
      commands.push(cmdRes);
      toolCalls.push({
        tool_name: stage,
        input: { command: cmdRes.command, cwd: cmdRes.cwd },
        output_summary: `status=${cmdRes.status}, exit_code=${cmdRes.exit_code ?? 'null'}`,
        started_at: startedAt,
        completed_at: new Date().toISOString(),
        duration_ms: cmdRes.duration_ms,
        ...(cmdRes.error ? { error: cmdRes.error } : {}),
      });
      stages.push({
        stage,
        status: cmdRes.status,
        execution_id: cmdRes.execution_id,
        command: cmdRes.command,
        exit_code: cmdRes.exit_code,
        evidence: evidenceNote,
        ...(cmdRes.error ? { error: cmdRes.error } : {}),
      });
      if (cmdRes.status === 'COMPLETED') {
        evidenceItems.push({
          evidence_id: createId('ev'),
          locator: `exec:${cmdRes.execution_id}`,
          note: `${evidenceNote} (exit=0, ${cmdRes.duration_ms}ms)`,
        });
      } else if (recordFailureAsError) {
        errors.push(cmdRes.error ?? `${stage} failed (exit=${cmdRes.exit_code ?? 'null'})`);
      }
    };

    const recordAuxiliaryCommand = (name: string, cmdRes: CommandExecutionResult) => {
      commands.push(cmdRes);
      toolCalls.push({
        tool_name: name,
        input: { command: cmdRes.command, cwd: cmdRes.cwd },
        output_summary: `status=${cmdRes.status}, exit_code=${cmdRes.exit_code ?? 'null'}`,
        started_at: startedAt,
        completed_at: new Date().toISOString(),
        duration_ms: cmdRes.duration_ms,
        ...(cmdRes.error ? { error: cmdRes.error } : {}),
      });
    };

    try {
      // 0. Require configured LLM provider (no deterministic template fallback)
      const providers =
        this.router && typeof (this.router as unknown as { listProviders?: unknown }).listProviders === 'function'
          ? this.router.listProviders()
          : undefined;
      if (!this.router || (providers !== undefined && providers.length === 0)) {
        stages.push({
          stage: 'llm_generate',
          status: 'BLOCKED',
          error: 'No LLM provider configured for autonomous LLM coding',
        });
        throw new Error('No LLM provider configured for autonomous LLM coding');
      }

      // 1. Clone selected repository
      const cloneRes = await this.executionService.runCommand({
        command: 'git',
        args: ['clone', '--depth', '1', input.selectedRepo.clone_url, 'repo'],
        cwd: tempDir,
        allowedRoot: tempDir,
        ...(input.extraAllowedRoots ? { extraAllowedRoots: input.extraAllowedRoots } : {}),
        agentId: this.id,
        runId: input.runId,
        taskId: input.taskId,
        stepId: input.stepId,
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 120_000,
      });
      recordCommand('clone', cloneRes, `Cloned ${input.selectedRepo.full_name}`);
      if (cloneRes.status !== 'COMPLETED') {
        throw new Error(cloneRes.error ?? 'Repository clone failed');
      }
      renderedDocumentationRequired = Boolean(
        documentationRequested &&
          requestedCommand &&
          fs.existsSync(path.join(repoDir, 'docs', 'conf.py')) &&
          fs.existsSync(path.join(repoDir, 'docs', 'cli.rst')) &&
          fs.existsSync(path.join(repoDir, 'docs', 'index.rst')),
      );

      // 2. Create virtual environment
      const venvRes = await this.executionService.runCommand({
        command: 'python',
        // Reuse already-installed test tooling to avoid an unnecessary PyPI
        // download; repository dependencies are still installed into this
        // venv below. This is not represented as an OS-level sandbox.
        args: ['-m', 'venv', '--system-site-packages', '.venv'],
        cwd: repoDir,
        allowedRoot: tempDir,
        agentId: this.id,
        runId: input.runId,
        taskId: input.taskId,
        stepId: input.stepId,
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 60_000,
      });
      recordCommand('venv', venvRes, 'Created Python virtual environment .venv');
      if (venvRes.status !== 'COMPLETED') {
        throw new Error(venvRes.error ?? 'Virtual environment creation failed');
      }

      const venvScriptsDir =
        process.platform === 'win32'
          ? path.join(repoDir, '.venv', 'Scripts')
          : path.join(repoDir, '.venv', 'bin');
      const venvPython = path.join(
        venvScriptsDir,
        process.platform === 'win32' ? 'python.exe' : 'python',
      );

      // 3. Install dependencies & editable package
      const pipArgs = ['-m', 'pip', 'install', '--quiet'];
      let hasInstallTarget = false;
      if (fs.existsSync(path.join(repoDir, 'requirements.txt'))) {
        pipArgs.push('-r', 'requirements.txt');
        hasInstallTarget = true;
      }
      if (fs.existsSync(path.join(repoDir, 'pyproject.toml'))) {
        const pyproj = fs.readFileSync(path.join(repoDir, 'pyproject.toml'), 'utf8');
        for (const extraDep of ['hypothesis', 'pytest-mock', 'pytest-cov']) {
          if (pyproj.toLowerCase().includes(extraDep)) {
            pipArgs.push(extraDep);
          }
        }
        const hasTestExtra =
          pyproj.includes('[project.optional-dependencies]') && /^\s*test\s*=/m.test(pyproj);
        pipArgs.push('-e', hasTestExtra ? '.[test]' : '.');
        hasInstallTarget = true;
      } else if (fs.existsSync(path.join(repoDir, 'setup.py'))) {
        pipArgs.push('-e', '.');
        hasInstallTarget = true;
      }
      if (!hasInstallTarget) pipArgs.push('pytest');

      const installRes = await this.executionService.runCommand({
        command: venvPython,
        args: pipArgs,
        cwd: repoDir,
        allowedRoot: tempDir,
        agentId: this.id,
        runId: input.runId,
        taskId: input.taskId,
        stepId: input.stepId,
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 120_000,
      });
      recordCommand('install', installRes, 'Installed pytest, dependencies, and editable package in .venv');
      if (installRes.status !== 'COMPLETED') {
        throw new Error(installRes.error ?? 'Dependency installation failed');
      }

      // 4. Baseline test enforcement BEFORE modifications
      const baselineRes = await this.executionService.runCommand({
        command: venvPython,
        args: ['-m', 'pytest', '-q'],
        cwd: repoDir,
        allowedRoot: tempDir,
        agentId: this.id,
        runId: input.runId,
        taskId: input.taskId,
        stepId: input.stepId,
        ...(input.signal ? { signal: input.signal } : {}),
        timeoutMs: 120_000,
      });
      recordCommand('baseline_test', baselineRes, `Baseline upstream pytest passed: ${baselineRes.stdout.slice(-200).trim()}`);
      if (baselineRes.status !== 'COMPLETED') {
        throw new Error(baselineRes.error ?? 'Baseline upstream test suite failed; aborting modifications');
      }

      if (renderedDocumentationRequired) {
        const docsInstallRes = await this.executionService.runCommand({
          command: venvPython,
          args: [
            '-m',
            'pip',
            'install',
            '--quiet',
            'sphinx',
            'furo',
            'sphinx-copybutton',
            'pygments-csv-lexer',
            'cogapp',
          ],
          cwd: repoDir,
          allowedRoot: tempDir,
          agentId: this.id,
          runId: input.runId,
          taskId: input.taskId,
          stepId: input.stepId,
          ...(input.signal ? { signal: input.signal } : {}),
          timeoutMs: 120_000,
        });
        recordCommand('install', docsInstallRes, 'Installed isolated Sphinx and Cog documentation toolchain');
        if (docsInstallRes.status !== 'COMPLETED') {
          throw new Error(docsInstallRes.error ?? 'Documentation toolchain installation failed');
        }
      }

      // 5. Inspect genuine upstream source files, pyproject.toml, and existing test patterns
      const upstreamPyFiles = findUpstreamPythonFiles(repoDir).slice(0, 3);
      if (upstreamPyFiles.length === 0) {
        stages.push({
          stage: 'inspect',
          status: 'FAILED',
          error: 'No genuine upstream Python source files found to inspect',
        });
        throw new Error('No genuine upstream Python source files found');
      }

      const fileContextBlocks: string[] = [];
      if (fs.existsSync(path.join(repoDir, 'pyproject.toml'))) {
        const pyprojRead = this.executionService.readFile(repoDir, 'pyproject.toml', [tempDir]);
        filesInspected.push('pyproject.toml');
        fileContextBlocks.push(`### pyproject.toml\n\`\`\`toml\n${excerptFile(redactSourceContext(pyprojRead.content), 60, 20)}\n\`\`\``);
      }

      for (const abs of upstreamPyFiles) {
        const rel = path.relative(repoDir, abs).replace(/\\/g, '/');
        const readRes = this.executionService.readFile(repoDir, rel, [tempDir]);
        filesInspected.push(rel);
        const sourceText = redactSourceContext(readRes.content);
        const sourceContext = rel.toLowerCase().includes('cli')
          ? numberedCliContext(rel, sourceText, 2_800)
          : excerptFile(sourceText, 60, 12);
        fileContextBlocks.push(`### ${rel}\n\`\`\`python\n${sourceContext}\n\`\`\``);
        evidenceItems.push({
          evidence_id: createId('ev'),
          locator: `${input.selectedRepo.full_name}/${rel}`,
          note: `Inspected upstream source (${readRes.content.split(/\r?\n/).length} lines, ${readRes.execution_id})`,
        });
      }

      const sampleTestAbs = findFirstTestFile(repoDir);
      if (sampleTestAbs) {
        const testRel = path.relative(repoDir, sampleTestAbs).replace(/\\/g, '/');
        const testRead = this.executionService.readFile(repoDir, testRel, [tempDir]);
        filesInspected.push(testRel);
        fileContextBlocks.push(`### ${testRel} (existing test example)\n\`\`\`python\n${excerptFile(redactSourceContext(testRead.content), 60, 0)}\n\`\`\``);
      }

      // Build a repository-specific integration map from actual command,
      // documentation, test, and contribution files before asking the model
      // to write code. Filename and content scoring keeps the context bounded.
      const integrationFiles = discoverIntegrationFiles(repoDir, input.userRequest, 8);
      const integrationMap: string[] = [];
      for (const rel of integrationFiles) {
        try {
          const readRes = this.executionService.readFile(repoDir, rel, [tempDir]);
          if (!filesInspected.includes(rel)) filesInspected.push(rel);
          const language = rel.endsWith('.py') ? 'python' : rel.endsWith('.toml') ? 'toml' : 'text';
          const contextText = /\.(rst|md)$/.test(rel)
            ? numberedRelevantContext(rel, redactSourceContext(readRes.content), rel === 'docs/cli-reference.rst' ? 3_200 : rel === 'docs/cli.rst' ? 2_000 : 1_600)
            : rel.toLowerCase().includes('cli') && rel.endsWith('.py')
              ? numberedCliContext(rel, redactSourceContext(readRes.content), 2_800)
              : excerptFile(redactSourceContext(readRes.content), 40, 10);
          if (!fileContextBlocks.some((block) => block.startsWith(`### ${rel}\n`) || block.startsWith(`### ${rel} (`))) {
            fileContextBlocks.push(
              `### ${rel} (repository integration evidence)\n\`\`\`${language}\n${contextText}\n\`\`\``,
            );
          }
          integrationMap.push(`- ${rel}: ${integrationRole(rel, readRes.content)}`);
        } catch {
          // Ignore candidate files that changed or cannot be read.
        }
      }
      for (const rel of filesInspected) {
        if (integrationMap.some((entry) => entry.startsWith(`- ${rel}:`))) continue;
        try {
          const readRes = this.executionService.readFile(repoDir, rel, [tempDir]);
          integrationMap.push(`- ${rel}: ${integrationRole(rel, readRes.content)}`);
        } catch {
          // Already-inspected evidence may have changed or been removed.
        }
      }
      const contextGaps = integrationContextGaps(integrationMap.map((entry) => entry.slice(2, entry.indexOf(':'))));

      stages.push({
        stage: 'inspect',
        status: 'COMPLETED',
        evidence: `Inspected ${filesInspected.join(', ')}; integration map: ${integrationMap.join('; ')}; context gaps: ${contextGaps.join(', ') || 'none'}`,
      });

      const cliScript = detectCliScriptName(repoDir);
      const systemPrompt = [
        'You are Chronix AutonomousCodingAgent.',
        'You have no direct filesystem access in this coding request. Work only from the named selected repository and its actual file contents included in the user message. The process working directory belongs to Chronioix and is unrelated; do not inspect it, claim it is the target repository, or ask for another checkout path.',
        'Generate a valid JSON patch plan ONLY (no prose outside JSON) matching:',
        '{"summary": string, "edits": [{"file_path": string, "action": "modify"|"create", "unified_diff"?: string, "search"?: string, "replace"?: string, "content"?: string}], "feature_verify_args"?: string[]}',
        'Rules:',
        '- Use unified_diff edits against the exact numbered file context provided. Include standard @@ hunks with exact context lines; do not invent search snippets.',
        '- unified_diff contains hunk text only, without file headers; file_path names its target.',
        '- Must create or modify at least one pytest file under tests/ (e.g. "tests/test_chronix_feature.py").',
        '- For a CLI feature, include feature_verify_args containing the exact installed-CLI arguments that demonstrate the requested behavior (not only --help).',
        '- Preserve repository-specific command documentation requirements; inspect any command-documentation tests and update the documented command list when adding a CLI command.',
        '- Documentation must be rendered user-visible reStructuredText sections with headings, descriptions, and examples. Never add command text only inside an RST comment to satisfy a raw-text documentation test.',
        '- For sqlite-utils docs/cli.rst, use an unindented command-name heading with an = underline so it renders as an h2 in the CLI page hierarchy, followed by prose and a bash code-block.',
        '- docs/cli-reference.rst is Cog-generated: update its Cog source mapping when needed; do not fake a generated command section outside the Cog block.',
        '- Use the repository integration map to update every implementation, registration, documentation, and test location required by the feature.',
        '- Preserve all existing tests and CLI behavior.',
        '- Never use absolute paths or path traversal.',
      ].join('\n');

      // 6. LLM generation + up to 3 repair attempts
      let lastFailureContext = '';
      let patchSucceeded = false;
      const patchFingerprints = new Set<string>();
      const rejectedFileEdits = new Map<string, string>();
      let latestCandidatePlan: ReturnType<typeof parseLlmPatchResponse> | undefined;

      for (let attempt = 0; attempt <= this.maxRepairAttempts; attempt++) {
        const execId = createId('exec');
        const llmStart = Date.now();
        let llmContent = '';
        let activePatchPlan: ReturnType<typeof parseLlmPatchResponse> | undefined;
        const configuredProvider = providers?.[0] as
          | { id?: string; provider_id?: string; config?: { model?: string }; model?: string }
          | undefined;
        let providerId = configuredProvider?.id ?? configuredProvider?.provider_id ?? 'opencode_cli';
        let modelName = configuredProvider?.config?.model ?? configuredProvider?.model ?? 'opencode/big-pickle';

        const userPrompt =
          attempt === 0
            ? `Repository: ${input.selectedRepo.full_name}\nCLI script: ${cliScript ?? 'none'}\nFeature request: ${input.userRequest}\nRepository-context gaps to resolve from inspected files: ${contextGaps.join(', ') || 'none'}\n\n${boundModelContext(integrationMap, fileContextBlocks, 10_000)}`
            : composeRepairPrompt({
                attempt,
                maxAttempts: this.maxRepairAttempts,
                failureEvidence: lastFailureContext,
                featureRequest: input.userRequest,
                integrationMap,
                fileContextBlocks,
              });

        try {
          const llmRes = await this.router.generate(
            {
              schema_version: SCHEMA_VERSION,
              messages: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userPrompt },
              ],
              temperature: 0.1,
              max_tokens: 2_800,
              timeout_ms: 240_000,
              trace_id: input.runId,
            },
            input.signal,
          );
          // LLMRouter returns `content`. `text` is accepted for historical
          // persisted integrations but never synthesized by this agent.
          const rawLlmRes = llmRes as unknown as Record<string, unknown>;
          llmContent =
            typeof rawLlmRes.content === 'string'
              ? rawLlmRes.content
              : typeof rawLlmRes.text === 'string'
                ? rawLlmRes.text
                : '';
          if (!llmContent.trim()) {
            throw new Error('LLM returned an empty patch response');
          }
          providerId =
            (typeof rawLlmRes.provider_id === 'string' && rawLlmRes.provider_id) ||
            (typeof rawLlmRes.provider === 'string' && rawLlmRes.provider) ||
            providerId;
          modelName = (typeof rawLlmRes.model === 'string' && rawLlmRes.model) || modelName;
          const latencyMs =
            typeof rawLlmRes.latency_ms === 'number' ? rawLlmRes.latency_ms : Date.now() - llmStart;
          modelInvocations.push({
            agent_id: this.id,
            execution_id: execId,
            provider: providerId,
            model: modelName,
            status: 'succeeded',
            duration_ms: latencyMs,
            response_excerpt: redactCliSensitiveText(llmContent).slice(0, 600),
          });
          stages.push({
            stage: 'llm_generate',
            status: 'COMPLETED',
            execution_id: execId,
            evidence: `${providerId}/${modelName} generated patch plan (attempt ${attempt})`,
          });
          generatedPatchHistory.push({
            attempt,
            execution_id: execId,
            diff: '',
            model_response: redactCliSensitiveText(llmContent),
            applied: false,
          });
        } catch (err) {
          const errMsg = redactCliSensitiveText(err instanceof Error ? err.message : String(err));
          modelInvocations.push({
            agent_id: this.id,
            execution_id: execId,
            provider: providerId,
            model: modelName,
            status: 'failed',
            duration_ms: Date.now() - llmStart,
            response_excerpt: '',
            error: errMsg,
          });
          stages.push({
            stage: 'llm_generate',
            status: 'FAILED',
            execution_id: execId,
            error: errMsg,
          });
          throw new Error(`LLM code generation failed: ${errMsg}`);
        }

        let snapshot: PatchSnapshot | null = null;
        try {
          const patchPlan = parseLlmPatchResponse(llmContent);
          activePatchPlan = patchPlan;
          if (attempt > 0 && rejectedFileEdits.size > 0) {
            for (const [rel, rejectedFingerprint] of rejectedFileEdits) {
              const edit = patchPlan.edits.find((candidate) => candidate.file_path === rel);
              if (edit && crypto.createHash('sha256').update(JSON.stringify(edit)).digest('hex') === rejectedFingerprint) {
                throw new Error(`Repeated identical edit rejected for ${rel}; use the newly supplied exact repository context`);
              }
              if (edit && edit.search) {
                throw new Error(`Repair for ${rel} must use a unified_diff against the exact current file context; search/replace is not accepted for a previously mismatched target`);
              }
            }
          }
          if (isRepeatedPatch(patchPlan, patchFingerprints)) {
            throw new Error('Repeated identical patch rejected; repair must respond to new validation evidence');
          }
          latestCandidatePlan = latestCandidatePlan ? mergeRepairPlan(latestCandidatePlan, patchPlan) : patchPlan;
          if (isCliTask && (!latestCandidatePlan.feature_verify_args || latestCandidatePlan.feature_verify_args.length === 0)) {
            throw new Error('CLI feature patch did not provide feature_verify_args for behavior verification');
          }
          if (
            renderedDocumentationRequired &&
            !latestCandidatePlan.edits.some((edit) => edit.file_path.replace(/\\/g, '/') === 'docs/cli.rst')
          ) {
            throw new Error(
              'Visible documentation patch missing: Big Pickle must edit docs/cli.rst with the real command section, description, and bash example',
            );
          }
          const applied = applyPatchWithSnapshot(latestCandidatePlan, repoDir, tempDir, this.executionService);
          snapshot = applied.snapshot;

          if (renderedDocumentationRequired) {
            const cliReferenceRel = 'docs/cli-reference.rst';
            const cliReferencePath = path.join(repoDir, cliReferenceRel);
            if (fs.existsSync(cliReferencePath) && fs.readFileSync(cliReferencePath, 'utf8').includes('.. [[[cog')) {
              if (!snapshot.originals.has(cliReferenceRel)) {
                snapshot.originals.set(cliReferenceRel, fs.readFileSync(cliReferencePath, 'utf8'));
              }
              const cogRes = await this.executionService.runCommand({
                command: venvPython,
                args: ['-m', 'cogapp', '-r', cliReferenceRel],
                cwd: repoDir,
                allowedRoot: tempDir,
                agentId: this.id,
                runId: input.runId,
                taskId: input.taskId,
                stepId: input.stepId,
                ...(input.signal ? { signal: input.signal } : {}),
                timeoutMs: 60_000,
              });
              recordCommand(
                'docs_generate',
                cogRes,
                'Regenerated docs/cli-reference.rst from its checked-in Cog source',
                false,
              );
              if (cogRes.status !== 'COMPLETED') {
                throw new Error(
                  `Cog documentation generation failed (exit=${cogRes.exit_code}):\n${cogRes.stdout}\n${cogRes.stderr}`,
                );
              }
            }
          }

          // Intent-to-add makes a newly created regression test visible in
          // `git diff` without staging its content for commit.
          if (snapshot.created.length > 0) {
            const intentRes = await this.executionService.runCommand({
              command: 'git',
              args: ['add', '--intent-to-add', '--', ...snapshot.created],
              cwd: repoDir,
              allowedRoot: tempDir,
              agentId: this.id,
              runId: input.runId,
              taskId: input.taskId,
              stepId: input.stepId,
            });
            recordAuxiliaryCommand('capture_patch_diff', intentRes);
            if (intentRes.status !== 'COMPLETED') {
              throw new Error(`Could not capture created files in patch diff: ${intentRes.stderr}`);
            }
          }

          const diffRes = await this.executionService.runCommand({
            command: 'git',
            args: ['diff'],
            cwd: repoDir,
            allowedRoot: tempDir,
            agentId: this.id,
            runId: input.runId,
            taskId: input.taskId,
            stepId: input.stepId,
          });
          recordAuxiliaryCommand('capture_patch_diff', diffRes);
          if (diffRes.status !== 'COMPLETED') {
            throw new Error(`Could not capture generated patch diff: ${diffRes.stderr}`);
          }
          generatedPatchDiff = diffRes.stdout.slice(0, 12_000);

          const diffNamesRes = await this.executionService.runCommand({
            command: 'git',
            args: ['diff', '--name-only'],
            cwd: repoDir,
            allowedRoot: tempDir,
            agentId: this.id,
            runId: input.runId,
            taskId: input.taskId,
            stepId: input.stepId,
          });
          recordAuxiliaryCommand('capture_patch_diff', diffNamesRes);
          if (diffNamesRes.status !== 'COMPLETED') {
            throw new Error(`Could not list generated patch files: ${diffNamesRes.stderr}`);
          }
          modifiedUpstreamFiles = diffNamesRes.stdout
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter((s) => Boolean(s) && s.endsWith('.py') && !s.startsWith('tests/') && !s.startsWith('test/'));
          createdTestFiles = Array.from(new Set(latestCandidatePlan.edits
            .filter((e) => e.file_path.startsWith('tests/') || e.file_path.startsWith('test/'))
            .map((e) => e.file_path)));

          const patchHistoryEntry = generatedPatchHistory.find(
            (entry) => entry.execution_id === execId,
          );
          if (patchHistoryEntry) {
            patchHistoryEntry.diff = generatedPatchDiff;
            patchHistoryEntry.applied = true;
          }

          if (modifiedUpstreamFiles.length === 0) {
            throw new Error('No genuine upstream source file was modified');
          }

          stages.push({
            stage: 'implement',
            status: 'COMPLETED',
            execution_id: applied.executionIds[0] ?? execId,
            evidence: `Modified ${modifiedUpstreamFiles.join(', ')}; tests: ${createdTestFiles.join(', ')}`,
          });

          // Run new regression tests first, then full post-change suite
          if (createdTestFiles.length > 0) {
            const regRes = await this.executionService.runCommand({
              command: venvPython,
              args: ['-m', 'pytest', '-q', ...createdTestFiles],
              cwd: repoDir,
              allowedRoot: tempDir,
              agentId: this.id,
              runId: input.runId,
              taskId: input.taskId,
              stepId: input.stepId,
              ...(input.signal ? { signal: input.signal } : {}),
              timeoutMs: 60_000,
            });
            recordCommand(
              'regression_test',
              regRes,
              `Regression tests for generated files: ${createdTestFiles.join(', ')}`,
              false,
            );
            if (regRes.status !== 'COMPLETED') {
              throw new Error(`Regression test failed (exit=${regRes.exit_code}):\n${regRes.stdout}\n${regRes.stderr}`);
            }
          }

          const postTestRes = await this.executionService.runCommand({
            command: venvPython,
            args: ['-m', 'pytest', '-q'],
            cwd: repoDir,
            allowedRoot: tempDir,
            agentId: this.id,
            runId: input.runId,
            taskId: input.taskId,
            stepId: input.stepId,
            ...(input.signal ? { signal: input.signal } : {}),
            timeoutMs: 120_000,
          });
          recordCommand('test', postTestRes, `Post-change full pytest: ${postTestRes.stdout.slice(-200).trim()}`, false);
          if (postTestRes.status !== 'COMPLETED') {
            const focusedTest = /FAILED\s+([^\s]+\.py(?:::\S+)?)/.exec(postTestRes.stdout)?.[1];
            let focusedEvidence = '';
            if (focusedTest) {
              const focusedRes = await this.executionService.runCommand({
                command: venvPython,
                args: ['-m', 'pytest', '-q', '-x', focusedTest],
                cwd: repoDir,
                allowedRoot: tempDir,
                agentId: this.id,
                runId: input.runId,
                taskId: input.taskId,
                stepId: input.stepId,
                ...(input.signal ? { signal: input.signal } : {}),
                timeoutMs: 60_000,
                maxOutputBytes: 96 * 1024,
              });
              recordCommand('regression_test', focusedRes, `Focused failing test: ${focusedTest}`, false);
              focusedEvidence = `\nFocused test ${focusedTest}, exit=${focusedRes.exit_code}:\n${focusedRes.stdout}\n${focusedRes.stderr}`;
            }
            throw new Error(`Post-change full pytest failed (exit=${postTestRes.exit_code}):\n${postTestRes.stdout}\n${postTestRes.stderr}${focusedEvidence}`);
          }

          // Deterministic syntax/build validation. This deliberately does not
          // execute a command proposed by the model.
          const qualityTarget = fs.existsSync(path.join(repoDir, 'src')) ? 'src' : path.dirname(modifiedUpstreamFiles[0]!);
          const qualityRes = await this.executionService.runCommand({
            command: venvPython,
            args: ['-m', 'compileall', '-q', qualityTarget],
            cwd: repoDir,
            allowedRoot: tempDir,
            agentId: this.id,
            runId: input.runId,
            taskId: input.taskId,
            stepId: input.stepId,
            ...(input.signal ? { signal: input.signal } : {}),
            timeoutMs: 60_000,
          });
          recordCommand('quality', qualityRes, `Compiled changed Python source (${qualityTarget})`, false);
          if (qualityRes.status !== 'COMPLETED') {
            throw new Error(`Python compilation check failed (exit=${qualityRes.exit_code}):\n${qualityRes.stdout}\n${qualityRes.stderr}`);
          }

          if (renderedDocumentationRequired) {
            if (!requestedCommand || !cliScript) {
              throw new Error('Rendered CLI documentation validation requires a detected command and CLI script');
            }
            const docsBuildRes = await this.executionService.runCommand({
              command: venvPython,
              args: [
                '-m',
                'sphinx',
                '-W',
                '--keep-going',
                '-E',
                '-a',
                '-b',
                'html',
                'docs',
                'docs/_build/chronix-html',
              ],
              cwd: repoDir,
              allowedRoot: tempDir,
              agentId: this.id,
              runId: input.runId,
              taskId: input.taskId,
              stepId: input.stepId,
              ...(input.signal ? { signal: input.signal } : {}),
              timeoutMs: 120_000,
              maxOutputBytes: 96 * 1024,
            });
            recordCommand(
              'docs_render',
              docsBuildRes,
              'Rendered complete Sphinx HTML documentation with warnings treated as errors',
              false,
            );
            if (docsBuildRes.status !== 'COMPLETED') {
              throw new Error(
                `Sphinx documentation render failed (exit=${docsBuildRes.exit_code}):\n${docsBuildRes.stdout}\n${docsBuildRes.stderr}`,
              );
            }
            renderedDocumentationEvidence = validateRenderedCliDocumentation({
              rstSource: fs.readFileSync(path.join(repoDir, 'docs', 'cli.rst'), 'utf8'),
              indexSource: fs.readFileSync(path.join(repoDir, 'docs', 'index.rst'), 'utf8'),
              renderedHtml: fs.readFileSync(
                path.join(repoDir, 'docs', '_build', 'chronix-html', 'cli.html'),
                'utf8',
              ),
              command: requestedCommand,
              cliScript,
            });
            const docsStage = [...stages].reverse().find((stage) => stage.stage === 'docs_render');
            if (docsStage) {
              docsStage.evidence = `Rendered ${renderedDocumentationEvidence.hierarchy.join(' > ')} as ${renderedDocumentationEvidence.heading_level}; description and command example are visible`;
            }
            evidenceItems.push({
              evidence_id: createId('ev'),
              locator: `exec:${docsBuildRes.execution_id}#${renderedDocumentationEvidence.section_id}`,
              note: `Rendered visible ${renderedDocumentationEvidence.heading_level} documentation section with prose and "${renderedDocumentationEvidence.command_example}"`,
            });
          }

          // Installed CLI verification
          if (cliScript) {
            const cliBin = path.join(
              venvScriptsDir,
              process.platform === 'win32' ? `${cliScript}.exe` : cliScript,
            );
            const verifyArgs =
              latestCandidatePlan.feature_verify_args && latestCandidatePlan.feature_verify_args.length > 0
                ? latestCandidatePlan.feature_verify_args
                : ['--help'];
            const cliRes = await this.executionService.runCommand({
              command: cliBin,
              args: verifyArgs,
              cwd: repoDir,
              allowedRoot: tempDir,
              agentId: this.id,
              runId: input.runId,
              taskId: input.taskId,
              stepId: input.stepId,
              ...(input.signal ? { signal: input.signal } : {}),
              timeoutMs: 30_000,
            });
            recordCommand('cli_verify', cliRes, `Verified installed CLI "${cliScript} ${verifyArgs.join(' ')}"`, false);
            if (cliRes.status !== 'COMPLETED') {
              throw new Error(`CLI verification failed (${cliScript} ${verifyArgs.join(' ')} exit=${cliRes.exit_code}):\n${cliRes.stderr}\n${cliRes.stdout}`);
            }
          } else if (isCliTask) {
            throw new Error('CLI task requires a verifiable CLI entry point in pyproject.toml');
          }

          if (attempt > 0) {
            repairAttempts.push({
              attempt,
              execution_id: execId,
              status: 'completed',
              patch_diff: generatedPatchDiff,
              duration_ms: Date.now() - llmStart,
            });
          }

          evidenceItems.push({
            evidence_id: createId('ev'),
            locator: `exec:${execId}`,
            note: `LLM (${providerId}/${modelName}) modified ${modifiedUpstreamFiles.join(', ')}`,
          });
          findings.push(
            `LLM (${providerId}/${modelName}) generated patch modifying ${modifiedUpstreamFiles.join(', ')}; post-change tests and CLI verification passed.`,
          );
          patchSucceeded = true;
          break;
        } catch (err) {
          renderedDocumentationEvidence = undefined;
          const errText = redactCliSensitiveText(err instanceof Error ? err.message : String(err));
          lastFailureContext = errText.slice(-24_000);
          const contextRecovery: string[] = [];
          if (/Search snippet not found|Unified diff .*mismatch|stale|Repeated identical edit|must use a unified_diff/i.test(errText)) {
            const failedPath = /in "([^\"]+)"/.exec(errText)?.[1];
            for (const edit of activePatchPlan?.edits ?? []) {
              if (failedPath && edit.file_path !== failedPath) continue;
              const rel = edit.file_path.replace(/\\/g, '/');
              if (path.isAbsolute(edit.file_path) || rel.split('/').some((part) => part === '..' || part.length === 0)) continue;
              const abs = path.resolve(repoDir, edit.file_path);
              const relToRepo = path.relative(path.resolve(repoDir), abs);
              if (relToRepo.startsWith('..') || path.isAbsolute(relToRepo)) continue;
              if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) continue;
              const current = this.executionService.readFile(repoDir, edit.file_path, [tempDir]);
              const actualContent = redactSourceContext(current.content);
              const numbered = edit.search
                ? numberedClosestContext(edit.file_path, actualContent, edit.search)
                : numberedRelevantContext(edit.file_path, actualContent, 6_000);
              contextRecovery.push(`Rejected edit context (do not reuse):\n${edit.search ?? edit.unified_diff ?? ''}\n\n${numbered}`);
              const mismatchLine = /(?:source line|line) (\d+)/i.exec(errText)?.[1];
              if (mismatchLine) {
                contextRecovery.push(numberedLineWindow(edit.file_path, current.content, Number(mismatchLine)));
              }
              if (!filesInspected.includes(edit.file_path)) filesInspected.push(edit.file_path);
              const fingerprint = crypto.createHash('sha256').update(JSON.stringify(edit)).digest('hex');
              rejectedFileEdits.set(edit.file_path, fingerprint);
            }
            if (contextRecovery.length > 0) {
              fileContextBlocks.push(...contextRecovery);
              lastFailureContext = `${errText}\n\nExact current target context for repair:\n${contextRecovery.join('\n\n')}`.slice(-24_000);
            }
          }
          const patchHistoryEntry = generatedPatchHistory.find(
            (entry) => entry.execution_id === execId,
          );
          if (patchHistoryEntry) {
            patchHistoryEntry.applied = false;
            patchHistoryEntry.validation_error = errText.slice(0, 800);
          }
          if (snapshot) {
            rollbackPatch(snapshot, repoDir, tempDir, this.executionService);
          }
          // A repair receives the real failure plus the exact failing test or
          // source file when pytest named one. This keeps the model grounded
          // in the upstream convention it failed to satisfy (for example a
          // CLI documentation registry) instead of asking it to guess.
          const repairContextPaths = new Set(failureReferencedPythonFiles(errText));
          if (/test_commands_are_documented|commands_are_documented|documentation/i.test(errText)) {
            repairContextPaths.add('docs/cli-reference.rst');
            repairContextPaths.add('docs/cli.rst');
          }
          for (const rel of repairContextPaths) {
          const hasRepairContext = fileContextBlocks.some((block) => block.includes(`### ${rel} (repair context)`));
          if ((filesInspected.includes(rel) && hasRepairContext) || !fs.existsSync(path.join(repoDir, rel))) continue;
            try {
              const readRes = this.executionService.readFile(repoDir, rel, [tempDir]);
              filesInspected.push(rel);
              const repairContents = redactSourceContext(readRes.content);
              const repairExcerpt = /\.(rst|md)$/.test(rel)
                ? numberedRelevantContext(rel, repairContents, 6_000)
                : excerptFile(repairContents, 180, 60);
              fileContextBlocks.push(`### ${rel} (repair context)\n\`\`\`${rel.endsWith('.py') ? 'python' : 'text'}\n${repairExcerpt}\n\`\`\``);
              if (rel.endsWith('.py')) {
                for (const docRel of documentationPathsReferencedByTest(readRes.content)) {
                  repairContextPaths.add(docRel);
                }
              }
              evidenceItems.push({
                evidence_id: createId('ev'),
                locator: `${input.selectedRepo.full_name}/${rel}`,
                note: `Inspected after validation failure (${readRes.execution_id})`,
              });
            } catch {
              // Error text is untrusted input; simply omit an unreadable path.
            }
          }
          if (attempt > 0) {
            repairAttempts.push({
              attempt,
              execution_id: execId,
              status: 'failed',
              error_summary: errText.slice(0, 400),
              ...(generatedPatchDiff ? { patch_diff: generatedPatchDiff } : {}),
              duration_ms: Date.now() - llmStart,
            });
          }
          if (attempt === this.maxRepairAttempts) {
            stages.push({
              stage: 'test',
              status: 'FAILED',
              execution_id: execId,
              error: `Exhausted ${this.maxRepairAttempts} repair attempts: ${errText.slice(0, 400)}`,
            });
            throw new Error(`Failed after ${this.maxRepairAttempts} repair attempts: ${errText.slice(0, 400)}`);
          }
        }
      }

      if (!patchSucceeded) {
        throw new Error('LLM patch loop did not succeed');
      }
    } catch (err) {
      if (errors.length === 0) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    } finally {
      const cleanup = this.executionService.cleanupTempWorkspace(tempDir, wsExecId);
      cleanupVerified = cleanup.verifiedAbsent;
      stages.push({
        stage: 'cleanup',
        status: cleanupVerified ? 'COMPLETED' : 'FAILED',
        execution_id: wsExecId,
        evidence: `Removed ${tempDir} (verifiedAbsent=${cleanupVerified})`,
      });
    }

    const afterTreeHash =
      this.fsGateway && this.originalWorkspaceRoot
        ? this.fsGateway.computeWorkspaceTreeHash(this.originalWorkspaceRoot)
        : undefined;
    const integrityVerified =
      beforeTreeHash !== undefined && afterTreeHash !== undefined
        ? beforeTreeHash === afterTreeHash
        : true;

    const cliVerifiedOrNotRequired =
      !isCliTask || stages.some((s) => s.stage === 'cli_verify' && s.status === 'COMPLETED');
    const documentationVerifiedOrNotRequired =
      !renderedDocumentationRequired ||
      (stages.some((s) => s.stage === 'docs_render' && s.status === 'COMPLETED') &&
        renderedDocumentationEvidence !== undefined);

    const overallSuccess =
      errors.length === 0 &&
      cleanupVerified &&
      integrityVerified &&
      modelInvocations.some((m) => hasSuccessfulModelInvocation(m.status)) &&
      modifiedUpstreamFiles.length > 0 &&
      generatedPatchDiff.length > 0 &&
      stages.some((s) => s.stage === 'baseline_test' && s.status === 'COMPLETED') &&
      stages.some((s) => s.stage === 'test' && s.status === 'COMPLETED') &&
      cliVerifiedOrNotRequired &&
      documentationVerifiedOrNotRequired;

    const completedAt = new Date().toISOString();
    return {
      record: {
        agent_id: this.id,
        run_id: input.runId,
        task_id: input.taskId,
        status: overallSuccess
          ? 'completed'
          : stages.some((stage) => stage.stage === 'llm_generate' && stage.status === 'BLOCKED')
            ? 'blocked'
            : 'failed',
        input_refs: [input.stepId, input.selectedRepo.full_name],
        tool_calls: toolCalls,
        evidence_refs: evidenceItems.map((e) => e.evidence_id),
        findings,
        started_at: startedAt,
        completed_at: completedAt,
        errors,
      },
      stages,
      commands,
      model_invocations: modelInvocations,
      repair_attempts: repairAttempts,
      files_inspected: filesInspected,
      modified_upstream_files: modifiedUpstreamFiles,
      created_test_files: createdTestFiles,
      generated_patch_diff: generatedPatchDiff,
      generated_patch_history: generatedPatchHistory,
      findings,
      evidenceItems,
      ...(renderedDocumentationEvidence
        ? { rendered_documentation_evidence: renderedDocumentationEvidence }
        : {}),
      cleanup_verified: cleanupVerified,
      workspace_integrity_verified: integrityVerified,
      ...(beforeTreeHash ? { workspace_tree_hash_before: beforeTreeHash } : {}),
      ...(afterTreeHash ? { workspace_tree_hash_after: afterTreeHash } : {}),
      cleanup_path: tempDir,
    };
  }
}

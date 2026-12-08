import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { ExecutionService } from '../../execution/executionService.js';

/** Model responses describe file edits, never shell commands. */
const rawPatchEditSchema = z.object({
  // `file` supports persisted Phase 12/13 fixtures. New model prompts use
  // `file_path` plus a unique search/replace edit.
  file_path: z.string().min(1).optional(),
  file: z.string().min(1).optional(),
  action: z.enum(['modify', 'create']),
  search: z.string().max(512_000).optional(),
  replace: z.string().max(512_000).optional(),
  content: z.string().max(1_000_000).optional(),
  unified_diff: z.string().max(512_000).optional(),
});

const rawPatchPlanSchema = z.object({
  summary: z.string().min(1).max(4_000),
  edits: z.array(rawPatchEditSchema).min(1).max(10),
  feature_verify_args: z.array(z.string().max(256)).max(6).optional(),
  // Retained only as evidence for older results. They are never executed.
  test_commands: z.array(z.string().max(512)).max(8).optional(),
  cli_verification_commands: z.array(z.string().max(256)).max(6).optional(),
});

export interface LlmPatchEdit {
  file_path: string;
  action: 'modify' | 'create';
  search?: string;
  replace?: string;
  content?: string;
  unified_diff?: string;
}

export interface LlmPatchPlan {
  summary: string;
  edits: LlmPatchEdit[];
  feature_verify_args?: string[];
  requested_test_commands?: string[];
  requested_cli_verification_args?: string[];
}

export interface PatchSnapshot {
  originals: Map<string, string>;
  created: string[];
}

export class PatchValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PatchValidationError';
  }
}

const FORBIDDEN_PREFIXES = ['.git/', '.venv/', 'node_modules/', 'chronix_ext/', '.github/'];
type PatchPlanInput = LlmPatchPlan | Record<string, unknown>;

function coercePatchPlan(input: PatchPlanInput): LlmPatchPlan {
  const checked = rawPatchPlanSchema.safeParse(input);
  if (!checked.success) {
    throw new PatchValidationError(
      `Invalid patch plan schema: ${checked.error.issues.map((issue) => issue.message).join('; ')}`,
    );
  }
  const edits = checked.data.edits.map((edit) => {
    const filePath = edit.file_path ?? edit.file;
    if (!filePath) throw new PatchValidationError('Every patch edit must include file_path');
    return {
      file_path: filePath,
      action: edit.action,
      ...(edit.search !== undefined ? { search: edit.search } : {}),
      ...(edit.replace !== undefined ? { replace: edit.replace } : {}),
      ...(edit.content !== undefined ? { content: edit.content } : {}),
      ...(edit.unified_diff !== undefined ? { unified_diff: edit.unified_diff } : {}),
    };
  });
  // Legacy fixtures listed separate CLI invocations. The final entry is the
  // feature-specific invocation (the earlier `--help` is informational), so
  // do not accidentally pass both flags in one command and skip the feature.
  const featureVerifyArgs =
    checked.data.feature_verify_args ??
    (checked.data.cli_verification_commands?.length
      ? [checked.data.cli_verification_commands.at(-1)!]
      : undefined);
  return {
    summary: checked.data.summary,
    edits,
    ...(featureVerifyArgs ? { feature_verify_args: featureVerifyArgs } : {}),
    ...(checked.data.test_commands ? { requested_test_commands: checked.data.test_commands } : {}),
    ...(checked.data.cli_verification_commands
      ? { requested_cli_verification_args: checked.data.cli_verification_commands }
      : {}),
  };
}

export function parseLlmPatchResponse(rawText: string): LlmPatchPlan {
  const trimmed = rawText.trim();
  const fenceMatch = /```(?:json)?\s*([\s\S]*?)\s*```/i.exec(trimmed);
  const candidate = fenceMatch?.[1]?.trim() || trimmed;
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start < 0 || end <= start) {
      throw new PatchValidationError('Model response did not contain valid JSON patch plan');
    }
    try {
      parsed = JSON.parse(candidate.slice(start, end + 1));
    } catch {
      throw new PatchValidationError('Model response did not contain valid JSON patch plan');
    }
  }
  return coercePatchPlan(parsed as Record<string, unknown>);
}

function normalizeRelativeRepoPath(rawPath: string): string {
  if (!rawPath || rawPath.includes('\0')) {
    throw new PatchValidationError(`Invalid patch file path: "${rawPath}"`);
  }
  if (path.isAbsolute(rawPath) || /^[A-Za-z]:/.test(rawPath) || rawPath.startsWith('/') || rawPath.startsWith('\\')) {
    throw new PatchValidationError(`Absolute paths are forbidden in patches: "${rawPath}"`);
  }
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (normalized.split('/').some((segment) => segment === '..' || segment === '')) {
    throw new PatchValidationError(`Path traversal is forbidden in patches: "${rawPath}"`);
  }
  if (FORBIDDEN_PREFIXES.some((prefix) => normalized.startsWith(prefix))) {
    throw new PatchValidationError(`Modifications under "${normalized}" are forbidden`);
  }
  return normalized;
}

function safeRepositoryPath(repoDir: string, rel: string): string {
  const root = fs.realpathSync(path.resolve(repoDir));
  const candidate = path.resolve(root, rel);
  const relative = path.relative(root, candidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new PatchValidationError(`Patch path escapes cloned repository: "${rel}"`);
  }
  // Verify the nearest existing ancestor too, blocking symlink escapes before
  // source is read or a parent directory is created.
  let ancestor = candidate;
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (!fs.existsSync(ancestor)) throw new PatchValidationError(`Cannot resolve patch path: "${rel}"`);
  const realAncestor = fs.realpathSync(ancestor);
  const ancestorRelative = path.relative(root, realAncestor);
  if (ancestorRelative.startsWith('..') || path.isAbsolute(ancestorRelative)) {
    throw new PatchValidationError(`Patch path escapes cloned repository through a symlink: "${rel}"`);
  }
  return candidate;
}

function isTestPath(rel: string): boolean {
  return (rel.startsWith('tests/') || rel.startsWith('test/')) && rel.endsWith('.py');
}

export function applyUnifiedDiffToContent(original: string, diffText: string): string {
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const source = original.replace(/\r\n/g, '\n').split('\n');
  if (source.at(-1) === '') source.pop();
  const diffLines = diffText.replace(/\r\n/g, '\n').split('\n');
  const output: string[] = [];
  let sourceCursor = 0;
  let hunkCount = 0;
  for (const line of diffLines) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (!match) continue;
    hunkCount += 1;
    const oldStart = Number(match[1]) - 1;
    if (oldStart < sourceCursor || oldStart > source.length) {
      throw new PatchValidationError('Unified diff has stale or invalid hunk line numbers');
    }
    output.push(...source.slice(sourceCursor, oldStart));
    sourceCursor = oldStart;
    const hunkLines: string[] = [];
    const hunkIndex = diffLines.indexOf(line);
    for (let i = hunkIndex + 1; i < diffLines.length && !diffLines[i]!.startsWith('@@ '); i += 1) {
      const hunkLine = diffLines[i]!;
      if (hunkLine.startsWith('\\ No newline')) continue;
      if (![' ', '+', '-'].includes(hunkLine[0] ?? '')) break;
      hunkLines.push(hunkLine);
    }
    for (const hunkLine of hunkLines) {
      const marker = hunkLine[0];
      const value = hunkLine.slice(1);
      if (marker === ' ') {
        if (source[sourceCursor] !== value) {
          throw new PatchValidationError(`Unified diff context mismatch at source line ${sourceCursor + 1}`);
        }
        output.push(value);
        sourceCursor += 1;
      } else if (marker === '-') {
        if (source[sourceCursor] !== value) {
          throw new PatchValidationError(`Unified diff removal mismatch at source line ${sourceCursor + 1}`);
        }
        sourceCursor += 1;
      } else if (marker === '+') output.push(value);
    }
  }
  if (hunkCount === 0) throw new PatchValidationError('Unified diff contains no hunks');
  output.push(...source.slice(sourceCursor));
  return `${output.join(newline)}${newline}`;
}

function validateFeatureVerifyArgs(args: string[] | undefined): void {
  for (const arg of args ?? []) {
    if (!arg || arg.includes('\0') || /[\r\n]/.test(arg) || arg.length > 256) {
      throw new PatchValidationError('Invalid feature verification argument');
    }
    if (path.isAbsolute(arg) || /(^|[\\/])\.\.([\\/]|$)/.test(arg)) {
      throw new PatchValidationError('Feature verification arguments may not contain absolute paths or traversal');
    }
  }
}

/**
 * `repoDir` is optional only for static inspection of an old persisted plan.
 * Applying a patch always supplies it and gets existence plus symlink checks.
 */
export function validatePatchPlan(planInput: PatchPlanInput, repoDir?: string): LlmPatchPlan {
  const plan = coercePatchPlan(planInput);
  const normalizedEdits: LlmPatchEdit[] = [];
  const seenFiles = new Set<string>();
  let hasUpstreamModify = false;
  let hasTestFile = false;
  validateFeatureVerifyArgs(plan.feature_verify_args);

  for (const edit of plan.edits) {
    const rel = normalizeRelativeRepoPath(edit.file_path);
    if (seenFiles.has(rel)) throw new PatchValidationError(`Patch contains multiple edits for "${rel}"`);
    seenFiles.add(rel);

    if (edit.action === 'modify') {
      const hasSearchReplace = typeof edit.search === 'string' && edit.search.length > 0 && typeof edit.replace === 'string';
      // Full-file replacement is compatibility support for existing records;
      // it remains a direct, model-generated source change, not a template.
      const hasFullContent = typeof edit.content === 'string' && edit.content.length > 0;
      const hasUnifiedDiff = typeof edit.unified_diff === 'string' && edit.unified_diff.length > 0;
      if (!hasSearchReplace && !hasFullContent && !hasUnifiedDiff) {
        throw new PatchValidationError(`Modify edit for "${rel}" requires search/replace or replacement content`);
      }
      if (repoDir) {
        const abs = safeRepositoryPath(repoDir, rel);
        if (!fs.existsSync(abs)) throw new PatchValidationError(`Cannot modify non-existent file: "${rel}"`);
        if (hasSearchReplace) {
          const current = fs.readFileSync(abs, 'utf8');
          const firstIndex = current.indexOf(edit.search!);
          if (firstIndex < 0) throw new PatchValidationError(`Search snippet not found in "${rel}"`);
          if (current.indexOf(edit.search!, firstIndex + 1) >= 0) {
            throw new PatchValidationError(`Search snippet matched multiple locations in "${rel}"; it must be unique`);
          }
        } else if (hasUnifiedDiff) {
          applyUnifiedDiffToContent(fs.readFileSync(abs, 'utf8'), edit.unified_diff!);
        }
      }
      if (!isTestPath(rel) && rel.endsWith('.py')) hasUpstreamModify = true;
    } else {
      if (typeof edit.content !== 'string' || edit.content.length === 0) {
        throw new PatchValidationError(`Create edit for "${rel}" requires non-empty content`);
      }
      if (repoDir) safeRepositoryPath(repoDir, rel);
    }
    if (isTestPath(rel)) hasTestFile = true;
    normalizedEdits.push({ ...edit, file_path: rel });
  }
  if (!hasUpstreamModify) {
    throw new PatchValidationError('Patch must modify at least one genuine upstream Python source file outside tests/');
  }
  if (!hasTestFile) throw new PatchValidationError('Patch must include at least one regression test file under tests/');
  return { ...plan, edits: normalizedEdits };
}

function writeEdit(
  repoDir: string,
  edit: LlmPatchEdit,
  tempDir: string | undefined,
  executionService: ExecutionService | undefined,
): string | undefined {
  const replacement = (current: string) =>
    typeof edit.unified_diff === 'string'
      ? applyUnifiedDiffToContent(current, edit.unified_diff)
      : typeof edit.search === 'string' && typeof edit.replace === 'string'
      ? current.replace(edit.search, edit.replace)
      : edit.content!;
  if (executionService && tempDir) {
    if (edit.action === 'modify') {
      return executionService.editFile(repoDir, edit.file_path, replacement, [tempDir]).execution_id;
    }
    return executionService.createFile(repoDir, edit.file_path, edit.content!, [tempDir]).execution_id;
  }
  const abs = safeRepositoryPath(repoDir, edit.file_path);
  if (edit.action === 'modify') fs.writeFileSync(abs, replacement(fs.readFileSync(abs, 'utf8')), 'utf8');
  else {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, edit.content!, 'utf8');
  }
  return undefined;
}

export function applyPatchWithSnapshot(
  plan: LlmPatchPlan,
  repoDir: string,
  tempDir: string,
  executionService: ExecutionService,
): { snapshot: PatchSnapshot; executionIds: string[] };
export function applyPatchWithSnapshot(repoDir: string, plan: LlmPatchPlan): PatchSnapshot;
export function applyPatchWithSnapshot(
  planOrRepoDir: LlmPatchPlan | string,
  repoDirOrPlan: string | LlmPatchPlan,
  tempDir?: string,
  executionService?: ExecutionService,
): { snapshot: PatchSnapshot; executionIds: string[] } | PatchSnapshot {
  const legacyOrder = typeof planOrRepoDir === 'string';
  const repoDir = legacyOrder ? planOrRepoDir : (repoDirOrPlan as string);
  const plan = legacyOrder ? (repoDirOrPlan as LlmPatchPlan) : planOrRepoDir;
  const validated = validatePatchPlan(plan, repoDir);
  const snapshot: PatchSnapshot = { originals: new Map(), created: [] };
  const executionIds: string[] = [];
  try {
    for (const edit of validated.edits) {
      const abs = safeRepositoryPath(repoDir, edit.file_path);
      if (edit.action === 'modify') {
        if (!snapshot.originals.has(edit.file_path)) snapshot.originals.set(edit.file_path, fs.readFileSync(abs, 'utf8'));
      } else if (fs.existsSync(abs)) {
        snapshot.originals.set(edit.file_path, fs.readFileSync(abs, 'utf8'));
      } else {
        snapshot.created.push(edit.file_path);
      }
      const executionId = writeEdit(repoDir, edit, tempDir, executionService);
      if (executionId) executionIds.push(executionId);
    }
    return legacyOrder ? snapshot : { snapshot, executionIds };
  } catch (err) {
    if (executionService && tempDir) rollbackPatch(snapshot, repoDir, tempDir, executionService);
    else rollbackPatch(repoDir, snapshot);
    throw err;
  }
}

export function rollbackPatch(snapshot: PatchSnapshot, repoDir: string, tempDir: string, executionService: ExecutionService): void;
export function rollbackPatch(repoDir: string, snapshot: PatchSnapshot): void;
export function rollbackPatch(
  snapshotOrRepoDir: PatchSnapshot | string,
  repoDirOrSnapshot: string | PatchSnapshot,
  tempDir?: string,
  executionService?: ExecutionService,
): void {
  const legacyOrder = typeof snapshotOrRepoDir === 'string';
  const repoDir = legacyOrder ? snapshotOrRepoDir : (repoDirOrSnapshot as string);
  const snapshot = legacyOrder ? (repoDirOrSnapshot as PatchSnapshot) : snapshotOrRepoDir;
  for (const [rel, originalContent] of snapshot.originals.entries()) {
    try {
      if (executionService && tempDir) executionService.createFile(repoDir, rel, originalContent, [tempDir]);
      else fs.writeFileSync(safeRepositoryPath(repoDir, rel), originalContent, 'utf8');
    } catch {
      // Continue restoring the remaining files. Cleanup still removes the temp workspace.
    }
  }
  for (const rel of snapshot.created) {
    try {
      if (executionService && tempDir) executionService.deleteFile(repoDir, rel, [tempDir]);
      else {
        const abs = safeRepositoryPath(repoDir, rel);
        if (fs.existsSync(abs)) fs.rmSync(abs, { force: true });
      }
    } catch {
      // See above.
    }
  }
}

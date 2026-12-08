import fs from 'node:fs';
import path from 'node:path';
import type { AuditLogger } from '../audit/auditLogger.js';
import type { ContractValidator } from '../contracts/validator.js';
import {
  FsGatewayError,
  type FsContext,
  type FsEntry,
  isPathInside,
  type ReadOnlyFsGateway,
} from '../fs/readOnlyFsGateway.js';
import type { WorkspaceIndexer } from '../intelligence/workspaceIndexer.js';
import type {
  AuditActor,
  ProjectDiscoveryCandidate,
  ProjectDiscoveryResult,
  ProjectMatchMethod,
  WorkspaceRecord,
} from '../types/contracts.js';
import { SCHEMA_VERSION } from '../utils/runtime.js';
import {
  extractWorkspaceAliases,
  WorkspaceError,
  type WorkspaceService,
} from './workspaceService.js';

export interface LocalProjectDiscoveryDeps {
  workspaces: WorkspaceService;
  fsGateway: ReadOnlyFsGateway;
  audit: AuditLogger;
  indexer?: WorkspaceIndexer;
  validator?: ContractValidator;
}

export interface LocalProjectDiscoveryInput {
  projectName?: string | null;
  userRequest?: string;
  workspaceId?: string | null;
  requestedPath?: string | null;
  ownerId?: string;
  traceId: string;
  actor: AuditActor;
}

interface InspectedProjectIdentity {
  displayName: string;
  manifestNames: string[];
  detectedLanguage: string | null;
  detectedFramework: string | null;
  projectType: string | null;
  evidenceFiles: string[];
  warnings: string[];
  readmeHeading: string | null;
  escapedSymlinkDetected: boolean;
}

const CONTAINER_DIRS = new Set([
  'apps',
  'packages',
  'services',
  'projects',
  'modules',
  'clients',
  'backend',
  'frontend',
]);

const PROJECT_MANIFEST_NAMES = new Set([
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'composer.json',
]);

const DOTNET_PROJECT_RE = /\.(sln|csproj|fsproj|vbproj)$/i;
const README_RE = /^readme(?:\.(?:md|rst|txt))?$/i;

const NODE_FRAMEWORK_PRIORITY: Array<[string, string, string]> = [
  ['next', 'Next.js', 'web_application'],
  ['nuxt', 'Nuxt', 'web_application'],
  ['@nestjs/core', 'NestJS', 'backend_api'],
  ['svelte', 'Svelte', 'web_application'],
  ['@angular/core', 'Angular', 'web_application'],
  ['vue', 'Vue', 'web_application'],
  ['react', 'React', 'web_application'],
  ['hono', 'Hono', 'backend_api'],
  ['fastify', 'Fastify', 'backend_api'],
  ['express', 'Express', 'backend_api'],
  ['electron', 'Electron', 'desktop_application'],
  ['vite', 'Vite', 'web_application'],
];

const PYTHON_FRAMEWORK_PRIORITY: Array<[string, string, string]> = [
  ['fastapi', 'FastAPI', 'backend_api'],
  ['django', 'Django', 'web_application'],
  ['flask', 'Flask', 'web_application'],
  ['streamlit', 'Streamlit', 'web_application'],
  ['tornado', 'Tornado', 'backend_api'],
  ['aiohttp', 'aiohttp', 'backend_api'],
  ['typer', 'Typer', 'cli_tool'],
  ['click', 'Click', 'cli_tool'],
];

const RUST_FRAMEWORK_PRIORITY: Array<[string, string, string]> = [
  ['axum', 'Axum', 'backend_api'],
  ['actix-web', 'Actix Web', 'backend_api'],
  ['rocket', 'Rocket', 'backend_api'],
  ['tauri', 'Tauri', 'desktop_application'],
  ['clap', 'Clap', 'cli_tool'],
  ['tokio', 'Tokio', 'rust_service'],
];

const GO_FRAMEWORK_PRIORITY: Array<[string, string, string]> = [
  ['github.com/gin-gonic/gin', 'Gin', 'backend_api'],
  ['github.com/gofiber/fiber', 'Fiber', 'backend_api'],
  ['github.com/labstack/echo', 'Echo', 'backend_api'],
  ['github.com/spf13/cobra', 'Cobra', 'cli_tool'],
];

const SECRET_VALUE_RE =
  /(?:ghp_[A-Za-z0-9]{12,}|github_pat_[A-Za-z0-9_]{12,}|sk-[A-Za-z0-9]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}|-----BEGIN\s+[A-Z ]*PRIVATE\s+KEY-----)/i;

function sanitizeExtractedName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 140) return null;
  if (SECRET_VALUE_RE.test(trimmed)) return null;
  return trimmed;
}

function normalizeMatchToken(value: string): string {
  return value.trim().toLowerCase().replace(/[-_.\s]+/g, '');
}

function addUnique(list: string[], value: string | null): void {
  if (!value) return;
  if (!list.includes(value)) list.push(value);
}

function hasPathTraversalOrDangerousPattern(raw: string): string | null {
  if (raw.includes('\0')) return 'null_byte_in_path';
  const lower = raw.toLowerCase();
  if (lower.includes('%2e') || lower.includes('%2f') || lower.includes('%5c')) {
    return 'encoded_traversal';
  }
  if (raw.startsWith('\\\\') || raw.startsWith('//')) {
    return 'unc_path';
  }
  if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(raw)) {
    return 'path_traversal';
  }
  return null;
}

function detectSuspiciousPathInRequest(userRequest?: string): string | null {
  if (!userRequest) return null;
  if (userRequest.includes('\0')) return 'null_byte_in_path';
  const lower = userRequest.toLowerCase();
  if (lower.includes('%2e%2e') || lower.includes('%2e/') || lower.includes('%2e\\')) {
    return 'encoded_traversal';
  }
  if (/(?:^|\s|["'`])\.\.(?:[\\/])/.test(userRequest)) {
    return 'path_traversal';
  }
  if (/(?:^|\s|["'`])\\\\[^\s]+/.test(userRequest)) {
    return 'unc_path';
  }
  if (/(?:^|\s|["'`])(?:\/etc\/passwd|\/etc\/shadow|\/root\/|[A-Za-z]:\\Windows\\)/i.test(userRequest)) {
    return 'forbidden_system_path';
  }
  return null;
}

function isProjectNameTraversalOrAbsolute(projectName: string): string | null {
  const dangerous = hasPathTraversalOrDangerousPattern(projectName);
  if (dangerous) return dangerous;
  // Scoped packages like @acme/qualix are allowed; arbitrary paths / drive prefixes are rejected
  if (path.isAbsolute(projectName) || /^[a-zA-Z]:/.test(projectName)) {
    return 'absolute_path_rejected';
  }
  if (projectName.includes('\\') || (projectName.includes('/') && !projectName.startsWith('@'))) {
    return 'path_separator_in_project_name';
  }
  return null;
}

function parsePackageJsonIdentity(content: string): {
  names: string[];
  language: string | null;
  framework: string | null;
  projectType: string | null;
} {
  try {
    const pkg = JSON.parse(content) as Record<string, unknown>;
    const names: string[] = [];
    const fullName = sanitizeExtractedName(pkg.name);
    if (fullName) {
      addUnique(names, fullName);
      if (fullName.startsWith('@') && fullName.includes('/')) {
        const unscoped = sanitizeExtractedName(fullName.split('/')[1]);
        addUnique(names, unscoped);
      }
    }

    const deps = {
      ...((pkg.dependencies && typeof pkg.dependencies === 'object' ? pkg.dependencies : {}) as Record<string, unknown>),
      ...((pkg.devDependencies && typeof pkg.devDependencies === 'object' ? pkg.devDependencies : {}) as Record<string, unknown>),
      ...((pkg.peerDependencies && typeof pkg.peerDependencies === 'object' ? pkg.peerDependencies : {}) as Record<string, unknown>),
    };

    const depKeys = new Set(Object.keys(deps));
    const language = depKeys.has('typescript') ? 'TypeScript' : 'JavaScript';

    let framework: string | null = null;
    let projectType: string | null = null;
    for (const [dep, fwName, typeName] of NODE_FRAMEWORK_PRIORITY) {
      if (depKeys.has(dep)) {
        framework = fwName;
        projectType = typeName;
        break;
      }
    }

    if (!projectType) {
      if (pkg.bin) projectType = 'cli_tool';
      else if (Array.isArray(pkg.workspaces) || (pkg.workspaces && typeof pkg.workspaces === 'object')) {
        projectType = 'monorepo';
      } else if (pkg.main || pkg.exports) {
        projectType = 'nodejs_package';
      } else {
        projectType = 'nodejs_project';
      }
    }

    return { names, language, framework, projectType };
  } catch {
    return { names: [], language: null, framework: null, projectType: null };
  }
}

function parseTomlSectionName(content: string, sections: string[]): string | null {
  const lines = content.split(/\r?\n/);
  let currentSection = '';
  for (const rawLine of lines) {
    const line = rawLine.split('#')[0]?.trim() ?? '';
    if (!line) continue;
    const secMatch = line.match(/^\[([^\]]+)\]$/);
    if (secMatch?.[1]) {
      currentSection = secMatch[1].trim().toLowerCase();
      continue;
    }
    if (sections.includes(currentSection)) {
      const kv = line.match(/^name\s*=\s*["']([^"']+)["']/);
      if (kv?.[1]) {
        return sanitizeExtractedName(kv[1]);
      }
    }
  }
  return null;
}

function parsePyprojectIdentity(content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  const parsedName = parseTomlSectionName(content, ['project', 'tool.poetry']);
  addUnique(names, parsedName);

  const lower = content.toLowerCase();
  let framework: string | null = null;
  let projectType = 'python_project';

  for (const [pkg, fwName, typeName] of PYTHON_FRAMEWORK_PRIORITY) {
    const regex = new RegExp(`["']${pkg}(?:[<>=!~\\s"';\\[]|$)|^\\s*${pkg}\\s*=`, 'im');
    if (regex.test(lower)) {
      framework = fwName;
      projectType = typeName;
      break;
    }
  }
  if (projectType === 'python_project' && /\[project\.scripts\]|\[tool\.poetry\.scripts\]/i.test(content)) {
    projectType = 'cli_tool';
  }

  return { names, language: 'Python', framework, projectType };
}

function parseRequirementsIdentity(content: string): {
  language: string;
  framework: string | null;
  projectType: string;
} {
  const pkgs = new Set<string>();
  for (const raw of content.split(/\r?\n/)) {
    const clean = raw.split('#')[0]?.trim() ?? '';
    if (!clean || clean.startsWith('-')) continue;
    const pkgName = clean.split(/[<>=!~;\s[\]]/)[0]?.toLowerCase() ?? '';
    if (pkgName) pkgs.add(pkgName);
  }
  for (const [pkg, fwName, typeName] of PYTHON_FRAMEWORK_PRIORITY) {
    if (pkgs.has(pkg)) {
      return { language: 'Python', framework: fwName, projectType: typeName };
    }
  }
  return { language: 'Python', framework: null, projectType: 'python_project' };
}

function parseCargoIdentity(content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  addUnique(names, parseTomlSectionName(content, ['package']));
  const lower = content.toLowerCase();

  let framework: string | null = null;
  let projectType = /\[\[bin\]\]/i.test(content)
    ? 'cli_tool'
    : /\[workspace\]/i.test(content)
      ? 'rust_workspace'
      : 'rust_crate';

  for (const [crateName, fwName, typeName] of RUST_FRAMEWORK_PRIORITY) {
    const re = new RegExp(`^\\s*${crateName}\\s*=`, 'im');
    if (re.test(lower)) {
      framework = fwName;
      projectType = typeName;
      break;
    }
  }
  return { names, language: 'Rust', framework, projectType };
}

function parseGoModIdentity(content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  const modMatch = content.match(/^\s*module\s+([^\s]+)\s*$/m);
  if (modMatch?.[1]) {
    const modPath = sanitizeExtractedName(modMatch[1]);
    if (modPath) {
      addUnique(names, modPath);
      const lastSeg = sanitizeExtractedName(modPath.split('/').pop());
      addUnique(names, lastSeg);
    }
  }

  let framework: string | null = null;
  let projectType = 'go_module';
  for (const [mod, fwName, typeName] of GO_FRAMEWORK_PRIORITY) {
    if (content.includes(mod)) {
      framework = fwName;
      projectType = typeName;
      break;
    }
  }
  return { names, language: 'Go', framework, projectType };
}

function parsePomXmlIdentity(content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  // Strip <parent>...</parent> and <dependencies>...</dependencies> so we read the project's own artifactId/name
  const stripped = content
    .replace(/<parent[\s\S]*?<\/parent>/gi, '')
    .replace(/<dependencies[\s\S]*?<\/dependencies>/gi, '')
    .replace(/<build[\s\S]*?<\/build>/gi, '');

  const artifactMatch = stripped.match(/<artifactId>\s*([^<\s]+)\s*<\/artifactId>/i);
  const nameMatch = stripped.match(/<name>\s*([^<]+?)\s*<\/name>/i);
  addUnique(names, sanitizeExtractedName(artifactMatch?.[1]));
  addUnique(names, sanitizeExtractedName(nameMatch?.[1]));

  let framework: string | null = null;
  let projectType = 'jvm_application';
  if (/spring-boot/i.test(content)) {
    framework = 'Spring Boot';
    projectType = 'web_service';
  } else if (/quarkus/i.test(content)) {
    framework = 'Quarkus';
    projectType = 'web_service';
  } else if (/micronaut/i.test(content)) {
    framework = 'Micronaut';
    projectType = 'web_service';
  }
  return { names, language: 'Java', framework, projectType };
}

function parseGradleIdentity(baseName: string, content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  const rootMatch = content.match(/rootProject\.name\s*=\s*["']([^"']+)["']/);
  addUnique(names, sanitizeExtractedName(rootMatch?.[1]));
  const isKotlin = baseName.endsWith('.kts') || /kotlin/i.test(content);
  let framework: string | null = null;
  let projectType = 'jvm_application';
  if (/org\.springframework\.boot|spring-boot/i.test(content)) {
    framework = 'Spring Boot';
    projectType = 'web_service';
  }
  return { names, language: isKotlin ? 'Kotlin' : 'Java', framework, projectType };
}

function parseComposerIdentity(content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  let framework: string | null = null;
  let projectType = 'php_application';
  try {
    const json = JSON.parse(content) as Record<string, unknown>;
    const fullName = sanitizeExtractedName(json.name);
    if (fullName) {
      addUnique(names, fullName);
      if (fullName.includes('/')) {
        addUnique(names, sanitizeExtractedName(fullName.split('/').pop()));
      }
    }
    const req = (json.require && typeof json.require === 'object' ? json.require : {}) as Record<string, unknown>;
    const keys = Object.keys(req);
    if (keys.some((k) => k === 'laravel/framework')) {
      framework = 'Laravel';
      projectType = 'web_application';
    } else if (keys.some((k) => k.startsWith('symfony/'))) {
      framework = 'Symfony';
      projectType = 'web_application';
    }
  } catch {
    // Ignore malformed JSON
  }
  return { names, language: 'PHP', framework, projectType };
}

function parseDotnetIdentity(fileName: string, content: string): {
  names: string[];
  language: string;
  framework: string | null;
  projectType: string;
} {
  const names: string[] = [];
  const ext = path.posix.extname(fileName).toLowerCase();
  const baseNoExt = fileName.slice(0, fileName.length - ext.length);
  addUnique(names, sanitizeExtractedName(baseNoExt));

  const asmMatch = content.match(/<AssemblyName>\s*([^<]+?)\s*<\/AssemblyName>/i);
  const rootNsMatch = content.match(/<RootNamespace>\s*([^<]+?)\s*<\/RootNamespace>/i);
  addUnique(names, sanitizeExtractedName(asmMatch?.[1]));
  addUnique(names, sanitizeExtractedName(rootNsMatch?.[1]));

  const language =
    ext === '.csproj'
      ? 'C#'
      : ext === '.fsproj'
        ? 'F#'
        : ext === '.vbproj'
          ? 'VB.NET'
          : '.NET';

  let framework: string | null = null;
  let projectType = 'dotnet_project';
  if (/Microsoft\.NET\.Sdk\.Web|Microsoft\.AspNetCore/i.test(content)) {
    framework = 'ASP.NET Core';
    projectType = 'web_application';
  } else if (/<OutputType>\s*Exe\s*<\/OutputType>/i.test(content)) {
    projectType = 'console_application';
  }

  return { names, language, framework, projectType };
}

function extractReadmeHeading(content: string): string | null {
  const lines = content.slice(0, 4096).split(/\r?\n/).slice(0, 40);
  for (const line of lines) {
    const m = line.match(/^#\s+(.+)$/);
    if (m?.[1]) {
      return sanitizeExtractedName(m[1].replace(/[`*_#]/g, '').trim());
    }
  }
  return null;
}

function joinRel(base: string, child: string): string {
  return base ? `${base}/${child}` : child;
}

export class LocalProjectDiscoveryService {
  private readonly workspaces: WorkspaceService;
  private readonly fsGateway: ReadOnlyFsGateway;
  private readonly audit: AuditLogger;
  private readonly indexer: WorkspaceIndexer | undefined;
  private readonly validator: ContractValidator | undefined;

  constructor(deps: LocalProjectDiscoveryDeps) {
    this.workspaces = deps.workspaces;
    this.fsGateway = deps.fsGateway;
    this.audit = deps.audit;
    this.indexer = deps.indexer;
    this.validator = deps.validator;
  }

  private finalizeResult(result: ProjectDiscoveryResult): ProjectDiscoveryResult {
    if (this.validator) {
      const check = this.validator.validate('project-discovery-result.schema.json', result);
      if (!check.valid) {
        throw new Error(`ProjectDiscoveryResult failed contract validation: ${check.errors.join('; ')}`);
      }
    }
    return result;
  }

  private emptyResult(
    status: ProjectDiscoveryResult['status'],
    projectName: string | null,
    warnings: string[] = [],
  ): ProjectDiscoveryResult {
    return this.finalizeResult({
      schema_version: SCHEMA_VERSION,
      status,
      projectName,
      workspaceId: null,
      projectRoot: null,
      detectedLanguage: null,
      detectedFramework: null,
      projectType: null,
      matchMethod: 'none',
      matchScore: 0,
      evidenceFiles: [],
      candidateProjects: [],
      warnings,
    });
  }

  private auditDenied(
    traceId: string,
    actor: AuditActor,
    target: string,
    reason: string,
    extra: Record<string, unknown> = {},
  ): void {
    this.audit.append({
      trace_id: traceId,
      actor,
      action: 'fs.access_denied',
      target,
      outcome: 'denied',
      details: { reason, ...extra },
    });
  }

  private verifyWorkspaceRoot(
    ws: WorkspaceRecord & { owner_id: string },
    traceId: string,
    actor: AuditActor,
  ): { ok: true } | { ok: false; status: 'INVALID_PATH' | 'ACCESS_DENIED'; warning: string } {
    let realCanonical: string;
    let realRootPath: string | null = null;
    try {
      realCanonical = fs.realpathSync(path.resolve(ws.canonical_root));
      if (path.isAbsolute(ws.root_path)) {
        realRootPath = fs.realpathSync(path.resolve(ws.root_path));
      }
    } catch {
      this.auditDenied(traceId, actor, ws.id, 'workspace_root_missing');
      return {
        ok: false,
        status: 'INVALID_PATH',
        warning: `Authorized workspace ${ws.id} root path is unavailable on disk.`,
      };
    }

    if (
      realCanonical !== path.resolve(ws.canonical_root) ||
      (realRootPath !== null && realRootPath !== realCanonical)
    ) {
      this.auditDenied(traceId, actor, ws.id, 'symlink_escape_root_mismatch');
      return {
        ok: false,
        status: 'INVALID_PATH',
        warning: `Workspace ${ws.id} root resolved outside its authorized canonical path.`,
      };
    }

    const stat = fs.statSync(realCanonical);
    if (!stat.isDirectory()) {
      this.auditDenied(traceId, actor, ws.id, 'workspace_not_a_directory');
      return {
        ok: false,
        status: 'INVALID_PATH',
        warning: `Workspace ${ws.id} canonical root is not a directory.`,
      };
    }

    return { ok: true };
  }

  /**
   * Checks immediate directory entries inside an already-verified directory
   * inside `ws.canonical_root` to detect symlinks/junctions pointing outside `ws.canonical_root`.
   * Never reads file contents outside authorized roots.
   */
  private detectEscapingSymlinksInDir(
    ctx: FsContext,
    relDir: string,
    targetProjectName: string | null,
  ): { escapedNames: string[]; targetMatchedEscape: boolean } {
    const dirAbs = relDir ? path.resolve(ctx.canonicalRoot, relDir) : ctx.canonicalRoot;
    if (!isPathInside(ctx.canonicalRoot, dirAbs)) {
      return { escapedNames: [], targetMatchedEscape: true };
    }

    let dirents: fs.Dirent[];
    try {
      dirents = fs.readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return { escapedNames: [], targetMatchedEscape: false };
    }

    const escapedNames: string[] = [];
    let targetMatchedEscape = false;
    const targetLower = targetProjectName?.toLowerCase() ?? null;

    for (const dirent of dirents) {
      if (!dirent.isSymbolicLink()) continue;
      const childAbs = path.join(dirAbs, dirent.name);
      let childReal: string | null = null;
      try {
        childReal = fs.realpathSync(childAbs);
      } catch {
        childReal = null;
      }
      if (!childReal || !isPathInside(ctx.canonicalRoot, childReal)) {
        const relEntry = joinRel(relDir, dirent.name);
        this.auditDenied(ctx.traceId, ctx.actor, `${ctx.workspaceId}:${relEntry}`, 'symlink_escape', {
          symlink_name: dirent.name,
        });
        escapedNames.push(relEntry);
        if (targetLower && dirent.name.toLowerCase() === targetLower) {
          targetMatchedEscape = true;
        }
      }
    }

    return { escapedNames, targetMatchedEscape };
  }

  private inspectProjectDirectory(
    ws: WorkspaceRecord & { owner_id: string },
    ctx: FsContext,
    relDir: string,
    entries: FsEntry[],
  ): InspectedProjectIdentity {
    const manifestNames: string[] = [];
    const languages: string[] = [];
    const frameworks: string[] = [];
    const projectTypes: string[] = [];
    const evidenceFiles: string[] = [];
    const warnings: string[] = [];
    let readmeHeading: string | null = null;
    let escapedSymlinkDetected = false;

    const readSafe = (relPath: string): string | null => {
      try {
        const res = this.fsGateway.readFile(ctx, relPath);
        evidenceFiles.push(res.relative_path);
        return res.content;
      } catch (err) {
        if (err instanceof FsGatewayError) {
          if (err.reason.includes('symlink_escape') || err.reason === 'dangling_symlink') {
            escapedSymlinkDetected = true;
            warnings.push(`Rejected unsafe symlink at ${relPath}`);
          } else if (err.reason !== 'secret_excluded') {
            warnings.push(`Skipped unreadable identity file ${relPath}: ${err.reason}`);
          }
        }
        return null;
      }
    };

    const fileEntries = entries.filter((e) => e.type === 'file');
    const byBase = new Map<string, FsEntry>();
    for (const entry of fileEntries) {
      byBase.set(entry.name, entry);
    }

    // 1. package.json
    const pkgEntry = byBase.get('package.json');
    if (pkgEntry) {
      const content = readSafe(pkgEntry.relative_path);
      if (content !== null) {
        const parsed = parsePackageJsonIdentity(content);
        for (const n of parsed.names) addUnique(manifestNames, n);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 2. tsconfig.json
    const tsEntry = byBase.get('tsconfig.json');
    if (tsEntry && readSafe(tsEntry.relative_path) !== null) {
      if (!languages.includes('TypeScript')) {
        languages.unshift('TypeScript');
      }
    }

    // 3. pyproject.toml
    const pyprojEntry = byBase.get('pyproject.toml');
    if (pyprojEntry) {
      const content = readSafe(pyprojEntry.relative_path);
      if (content !== null) {
        const parsed = parsePyprojectIdentity(content);
        for (const n of parsed.names) addUnique(manifestNames, n);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 4. requirements.txt
    const reqEntry = byBase.get('requirements.txt');
    if (reqEntry) {
      const content = readSafe(reqEntry.relative_path);
      if (content !== null) {
        const parsed = parseRequirementsIdentity(content);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 5. Cargo.toml
    const cargoEntry = byBase.get('Cargo.toml');
    if (cargoEntry) {
      const content = readSafe(cargoEntry.relative_path);
      if (content !== null) {
        const parsed = parseCargoIdentity(content);
        for (const n of parsed.names) addUnique(manifestNames, n);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 6. go.mod
    const goEntry = byBase.get('go.mod');
    if (goEntry) {
      const content = readSafe(goEntry.relative_path);
      if (content !== null) {
        const parsed = parseGoModIdentity(content);
        for (const n of parsed.names) addUnique(manifestNames, n);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 7. pom.xml
    const pomEntry = byBase.get('pom.xml');
    if (pomEntry) {
      const content = readSafe(pomEntry.relative_path);
      if (content !== null) {
        const parsed = parsePomXmlIdentity(content);
        for (const n of parsed.names) addUnique(manifestNames, n);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 8. Gradle files
    for (const gradleName of ['settings.gradle.kts', 'settings.gradle', 'build.gradle.kts', 'build.gradle']) {
      const gEntry = byBase.get(gradleName);
      if (gEntry) {
        const content = readSafe(gEntry.relative_path);
        if (content !== null) {
          const parsed = parseGradleIdentity(gradleName, content);
          for (const n of parsed.names) addUnique(manifestNames, n);
          addUnique(languages, parsed.language);
          addUnique(frameworks, parsed.framework);
          addUnique(projectTypes, parsed.projectType);
        }
      }
    }

    // 9. composer.json
    const composerEntry = byBase.get('composer.json');
    if (composerEntry) {
      const content = readSafe(composerEntry.relative_path);
      if (content !== null) {
        const parsed = parseComposerIdentity(content);
        for (const n of parsed.names) addUnique(manifestNames, n);
        addUnique(languages, parsed.language);
        addUnique(frameworks, parsed.framework);
        addUnique(projectTypes, parsed.projectType);
      }
    }

    // 10. .NET solution/project files
    for (const entry of fileEntries) {
      if (DOTNET_PROJECT_RE.test(entry.name)) {
        const content = readSafe(entry.relative_path);
        if (content !== null) {
          const parsed = parseDotnetIdentity(entry.name, content);
          for (const n of parsed.names) addUnique(manifestNames, n);
          addUnique(languages, parsed.language);
          addUnique(frameworks, parsed.framework);
          addUnique(projectTypes, parsed.projectType);
        }
      }
    }

    // 11. README
    const readmeEntry = fileEntries.find((e) => README_RE.test(e.name));
    if (readmeEntry) {
      const content = readSafe(readmeEntry.relative_path);
      if (content !== null) {
        readmeHeading = extractReadmeHeading(content);
      }
    }

    // 12. Existing Chronix persisted workspace index metadata (root only)
    if (relDir === '' && this.indexer) {
      const persisted = this.indexer.getPersistedIndex(ws.id);
      if (persisted && persisted.status === 'indexed') {
        const details = persisted.stack_details as
          | { languages?: Array<{ name: string }>; frameworks?: Array<{ name: string }> }
          | undefined;
        for (const lang of details?.languages ?? []) {
          addUnique(languages, lang.name);
        }
        for (const fw of details?.frameworks ?? []) {
          addUnique(frameworks, fw.name);
        }
      }
    }

    const folderBase = relDir ? path.posix.basename(relDir) : path.basename(ws.canonical_root);
    const displayName = manifestNames[0] ?? (relDir === '' ? ws.name : folderBase) ?? folderBase;

    return {
      displayName,
      manifestNames,
      detectedLanguage: languages[0] ?? null,
      detectedFramework: frameworks[0] ?? null,
      projectType: projectTypes[0] ?? null,
      evidenceFiles: Array.from(new Set(evidenceFiles)),
      warnings,
      readmeHeading,
      escapedSymlinkDetected,
    };
  }

  private evaluateMatch(input: {
    queryName: string;
    ws: WorkspaceRecord;
    relDir: string;
    projectRoot: string;
    identity: InspectedProjectIdentity;
  }): { matchMethod: ProjectMatchMethod; matchScore: number } {
    const { queryName, ws, relDir, projectRoot, identity } = input;
    const isRoot = relDir === '';
    const folderName = path.basename(projectRoot);
    const aliases = isRoot ? extractWorkspaceAliases(ws) : [];
    const queryLower = queryName.toLowerCase();
    const queryNorm = normalizeMatchToken(queryName);

    if (isRoot && ws.name === queryName) {
      return { matchMethod: 'exact_workspace_name', matchScore: 100 };
    }
    if (folderName === queryName) {
      return { matchMethod: 'exact_folder_name', matchScore: 96 };
    }
    if (identity.manifestNames.some((n) => n === queryName)) {
      return { matchMethod: 'exact_manifest_name', matchScore: 94 };
    }
    if (aliases.some((a) => a === queryName)) {
      return { matchMethod: 'exact_alias', matchScore: 92 };
    }
    if (isRoot && ws.name.toLowerCase() === queryLower) {
      return { matchMethod: 'case_insensitive_workspace_name', matchScore: 88 };
    }
    if (folderName.toLowerCase() === queryLower) {
      return { matchMethod: 'case_insensitive_folder_name', matchScore: 85 };
    }
    if (identity.manifestNames.some((n) => n.toLowerCase() === queryLower)) {
      return { matchMethod: 'case_insensitive_manifest_name', matchScore: 83 };
    }
    if (aliases.some((a) => a.toLowerCase() === queryLower)) {
      return { matchMethod: 'case_insensitive_alias', matchScore: 80 };
    }

    if (queryNorm.length >= 2) {
      const candidates = [
        ...(isRoot ? [ws.name, ...aliases] : []),
        folderName,
        ...identity.manifestNames,
      ];
      if (candidates.some((c) => normalizeMatchToken(c) === queryNorm)) {
        return { matchMethod: 'normalized_name', matchScore: 75 };
      }
    }

    if (
      identity.readmeHeading &&
      (identity.readmeHeading === queryName || identity.readmeHeading.toLowerCase() === queryLower)
    ) {
      return { matchMethod: 'readme_heading', matchScore: 70 };
    }

    return { matchMethod: 'none', matchScore: 0 };
  }

  private enumerateWorkspaceCandidates(
    ws: WorkspaceRecord & { owner_id: string },
    targetProjectName: string | null,
    traceId: string,
    actor: AuditActor,
  ): {
    candidates: Array<{
      relDir: string;
      projectRoot: string;
      identity: InspectedProjectIdentity;
    }>;
    targetMatchedEscape: boolean;
    warnings: string[];
  } {
    const ctx: FsContext = {
      workspaceId: ws.id,
      canonicalRoot: ws.canonical_root,
      traceId,
      actor,
    };
    const warnings: string[] = [];
    let targetMatchedEscape = false;

    const rootEntries = this.fsGateway.listDirectory(ctx, '');
    const rootEscape = this.detectEscapingSymlinksInDir(ctx, '', targetProjectName);
    if (rootEscape.targetMatchedEscape) targetMatchedEscape = true;
    for (const esc of rootEscape.escapedNames) {
      warnings.push(`Ignored symlink escaping workspace root: ${esc}`);
    }

    const rootIdentity = this.inspectProjectDirectory(ws, ctx, '', rootEntries);
    if (rootIdentity.escapedSymlinkDetected) {
      targetMatchedEscape = true;
    }
    warnings.push(...rootIdentity.warnings);

    const results: Array<{
      relDir: string;
      projectRoot: string;
      identity: InspectedProjectIdentity;
    }> = [
      {
        relDir: '',
        projectRoot: ws.canonical_root,
        identity: rootIdentity,
      },
    ];

    const subDirs = rootEntries.filter((e) => e.type === 'directory').slice(0, 40);
    for (const dirEntry of subDirs) {
      let subEntries: FsEntry[];
      try {
        subEntries = this.fsGateway.listDirectory(ctx, dirEntry.relative_path);
      } catch {
        continue;
      }

      const subEscape = this.detectEscapingSymlinksInDir(ctx, dirEntry.relative_path, targetProjectName);
      if (subEscape.targetMatchedEscape) targetMatchedEscape = true;
      for (const esc of subEscape.escapedNames) {
        warnings.push(`Ignored symlink escaping workspace root: ${esc}`);
      }

      const hasManifest = subEntries.some(
        (e) => e.type === 'file' && (PROJECT_MANIFEST_NAMES.has(e.name) || DOTNET_PROJECT_RE.test(e.name)),
      );
      const nameMatchesTarget = Boolean(
        targetProjectName && dirEntry.name.toLowerCase() === targetProjectName.toLowerCase(),
      );

      if (hasManifest || nameMatchesTarget) {
        const subAbs = path.resolve(ws.canonical_root, dirEntry.relative_path);
        const subReal = fs.realpathSync(subAbs);
        if (isPathInside(ws.canonical_root, subReal)) {
          const identity = this.inspectProjectDirectory(ws, ctx, dirEntry.relative_path, subEntries);
          if (identity.escapedSymlinkDetected) {
            targetMatchedEscape = true;
          }
          warnings.push(...identity.warnings);
          results.push({
            relDir: dirEntry.relative_path,
            projectRoot: subReal,
            identity,
          });
        }
      }

      if (CONTAINER_DIRS.has(dirEntry.name.toLowerCase())) {
        const nestedDirs = subEntries.filter((e) => e.type === 'directory').slice(0, 30);
        for (const nested of nestedDirs) {
          let nestedEntries: FsEntry[];
          try {
            nestedEntries = this.fsGateway.listDirectory(ctx, nested.relative_path);
          } catch {
            continue;
          }
          const nestedHasManifest = nestedEntries.some(
            (e) => e.type === 'file' && (PROJECT_MANIFEST_NAMES.has(e.name) || DOTNET_PROJECT_RE.test(e.name)),
          );
          const nestedMatches = Boolean(
            targetProjectName && nested.name.toLowerCase() === targetProjectName.toLowerCase(),
          );
          if (nestedHasManifest || nestedMatches) {
            const nestedAbs = path.resolve(ws.canonical_root, nested.relative_path);
            const nestedReal = fs.realpathSync(nestedAbs);
            if (isPathInside(ws.canonical_root, nestedReal)) {
              const identity = this.inspectProjectDirectory(ws, ctx, nested.relative_path, nestedEntries);
              if (identity.escapedSymlinkDetected) {
                targetMatchedEscape = true;
              }
              warnings.push(...identity.warnings);
              results.push({
                relDir: nested.relative_path,
                projectRoot: nestedReal,
                identity,
              });
            }
          }
        }
      }
    }

    return { candidates: results, targetMatchedEscape, warnings };
  }

  resolveByWorkspaceId(input: {
    workspaceId: string;
    projectRoot?: string | null;
    ownerId?: string;
    traceId: string;
    actor: AuditActor;
  }): ProjectDiscoveryResult {
    let ws: WorkspaceRecord & { owner_id: string };
    try {
      ws = this.workspaces.getById(input.workspaceId);
    } catch (err) {
      if (err instanceof WorkspaceError && err.code === 'workspace_not_found') {
        return this.emptyResult('NOT_FOUND', null, [`Workspace not found: ${input.workspaceId}`]);
      }
      throw err;
    }

    if (input.ownerId && ws.owner_id !== input.ownerId) {
      this.auditDenied(input.traceId, input.actor, ws.id, 'cross_tenant_access_denied');
      return this.emptyResult('ACCESS_DENIED', null, [
        `Access denied: workspace ${ws.id} is not authorized for the current user.`,
      ]);
    }
    if (ws.status !== 'authorized') {
      this.auditDenied(input.traceId, input.actor, ws.id, 'workspace_revoked');
      return this.emptyResult('ACCESS_DENIED', null, [
        `Access denied: workspace ${ws.id} authorization has been revoked.`,
      ]);
    }

    const rootCheck = this.verifyWorkspaceRoot(ws, input.traceId, input.actor);
    if (!rootCheck.ok) {
      return this.emptyResult(rootCheck.status, null, [rootCheck.warning]);
    }

    let relDir = '';
    if (input.projectRoot) {
      const dangerous = hasPathTraversalOrDangerousPattern(input.projectRoot);
      if (dangerous) {
        this.auditDenied(input.traceId, input.actor, ws.id, dangerous);
        return this.emptyResult('INVALID_PATH', null, [`Rejected unsafe path: ${dangerous}`]);
      }
      const resolved = path.resolve(input.projectRoot);
      let realTarget: string;
      try {
        realTarget = fs.realpathSync(resolved);
      } catch {
        this.auditDenied(input.traceId, input.actor, ws.id, 'project_root_not_found');
        return this.emptyResult('INVALID_PATH', null, ['Selected project root does not exist on disk.']);
      }
      if (!isPathInside(ws.canonical_root, realTarget)) {
        this.auditDenied(input.traceId, input.actor, ws.id, 'symlink_escape');
        return this.emptyResult('INVALID_PATH', null, [
          'Rejected project root outside authorized workspace root.',
        ]);
      }
      relDir = path.relative(ws.canonical_root, realTarget).split(path.sep).join('/');
    }

    const ctx: FsContext = {
      workspaceId: ws.id,
      canonicalRoot: ws.canonical_root,
      traceId: input.traceId,
      actor: input.actor,
    };
    const entries = this.fsGateway.listDirectory(ctx, relDir);
    const identity = this.inspectProjectDirectory(ws, ctx, relDir, entries);
    if (identity.escapedSymlinkDetected) {
      return this.emptyResult('INVALID_PATH', null, identity.warnings);
    }

    const projectRoot = relDir
      ? fs.realpathSync(path.resolve(ws.canonical_root, relDir))
      : ws.canonical_root;

    const candidate: ProjectDiscoveryCandidate = {
      workspaceId: ws.id,
      workspaceName: ws.name,
      projectName: identity.displayName,
      projectRoot,
      matchMethod: 'explicit_workspace_id',
      matchScore: 100,
      detectedLanguage: identity.detectedLanguage,
      detectedFramework: identity.detectedFramework,
      projectType: identity.projectType,
      evidenceFiles: identity.evidenceFiles,
    };

    return this.finalizeResult({
      schema_version: SCHEMA_VERSION,
      status: 'FOUND',
      projectName: candidate.projectName,
      workspaceId: ws.id,
      projectRoot,
      detectedLanguage: candidate.detectedLanguage,
      detectedFramework: candidate.detectedFramework,
      projectType: candidate.projectType,
      matchMethod: 'explicit_workspace_id',
      matchScore: 100,
      evidenceFiles: candidate.evidenceFiles,
      candidateProjects: [candidate],
      warnings: identity.warnings,
    });
  }

  discover(input: LocalProjectDiscoveryInput): ProjectDiscoveryResult {
    const queryName = input.projectName?.trim() || null;

    // 1. Validate raw inputs for path traversal / dangerous patterns before any filesystem access
    if (input.requestedPath) {
      const dangerous = hasPathTraversalOrDangerousPattern(input.requestedPath);
      if (dangerous) {
        this.auditDenied(input.traceId, input.actor, input.requestedPath, dangerous);
        return this.emptyResult('INVALID_PATH', queryName, [
          `Path validation rejected requested path (${dangerous}).`,
        ]);
      }
    }

    if (queryName) {
      const nameIssue = isProjectNameTraversalOrAbsolute(queryName);
      if (nameIssue) {
        this.auditDenied(input.traceId, input.actor, queryName, nameIssue);
        return this.emptyResult('INVALID_PATH', null, [
          `Rejected unsafe project reference (${nameIssue}).`,
        ]);
      }
    }

    const promptIssue = detectSuspiciousPathInRequest(input.userRequest);
    if (promptIssue) {
      this.auditDenied(input.traceId, input.actor, 'discovery:user_request', promptIssue);
      return this.emptyResult('INVALID_PATH', queryName, [
        `Rejected unsafe path reference in request (${promptIssue}).`,
      ]);
    }

    // 2. If explicit workspaceId is provided, resolve strictly through authorization guard
    if (input.workspaceId) {
      return this.resolveByWorkspaceId({
        workspaceId: input.workspaceId,
        ...(input.requestedPath ? { projectRoot: input.requestedPath } : {}),
        ...(input.ownerId ? { ownerId: input.ownerId } : {}),
        traceId: input.traceId,
        actor: input.actor,
      });
    }

    // 3. If an explicit requestedPath was provided without workspaceId, verify it belongs to an authorized workspace
    if (input.requestedPath) {
      const authorizedWorkspaces = this.workspaces.list(false, input.ownerId);
      const resolvedRequested = path.resolve(input.requestedPath);
      const matchingWs = authorizedWorkspaces.find((ws) => {
        const rootCheck = this.verifyWorkspaceRoot(ws, input.traceId, input.actor);
        if (!rootCheck.ok) return false;
        return isPathInside(ws.canonical_root, resolvedRequested);
      });

      if (!matchingWs) {
        this.auditDenied(input.traceId, input.actor, 'discovery:requested_path', 'unauthorized_path');
        return this.emptyResult('ACCESS_DENIED', queryName, [
          'Requested directory is not inside any authorized workspace.',
        ]);
      }

      // Validate intermediate segments for symlink escapes inside the authorized workspace
      const relFromWs = path.relative(matchingWs.canonical_root, resolvedRequested);
      if (relFromWs !== '') {
        try {
          this.fsGateway.listDirectory(
            {
              workspaceId: matchingWs.id,
              canonicalRoot: matchingWs.canonical_root,
              traceId: input.traceId,
              actor: input.actor,
            },
            relFromWs.split(path.sep).join('/'),
          );
        } catch (err) {
          if (err instanceof FsGatewayError) {
            return this.emptyResult('INVALID_PATH', queryName, [err.message]);
          }
          throw err;
        }
      }
      return this.resolveByWorkspaceId({
        workspaceId: matchingWs.id,
        projectRoot: resolvedRequested,
        ...(input.ownerId ? { ownerId: input.ownerId } : {}),
        traceId: input.traceId,
        actor: input.actor,
      });
    }

    // 4. Search authorized local workspace records owned by the current user
    const authorizedWorkspaces = this.workspaces.list(false, input.ownerId);
    const warnings: string[] = [];
    const matchedCandidates: ProjectDiscoveryCandidate[] = [];
    const seenKeys = new Set<string>();
    let targetMatchedEscape = false;
    let invalidRootReason: string | null = null;

    for (const ws of authorizedWorkspaces) {
      const rootCheck = this.verifyWorkspaceRoot(ws, input.traceId, input.actor);
      if (!rootCheck.ok) {
        warnings.push(rootCheck.warning);
        if (
          queryName &&
          (ws.name.toLowerCase() === queryName.toLowerCase() ||
            extractWorkspaceAliases(ws).some((a) => a.toLowerCase() === queryName.toLowerCase()))
        ) {
          invalidRootReason = rootCheck.warning;
        }
        continue;
      }

      const enumerated = this.enumerateWorkspaceCandidates(ws, queryName, input.traceId, input.actor);
      if (enumerated.targetMatchedEscape) {
        targetMatchedEscape = true;
      }
      warnings.push(...enumerated.warnings);

      if (queryName) {
        for (const item of enumerated.candidates) {
          const match = this.evaluateMatch({
            queryName,
            ws,
            relDir: item.relDir,
            projectRoot: item.projectRoot,
            identity: item.identity,
          });
          if (match.matchScore > 0) {
            const key = `${ws.id}::${item.projectRoot}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);

            matchedCandidates.push({
              workspaceId: ws.id,
              workspaceName: ws.name,
              projectName: item.identity.displayName,
              projectRoot: item.projectRoot,
              matchMethod: match.matchMethod,
              matchScore: match.matchScore,
              detectedLanguage: item.identity.detectedLanguage,
              detectedFramework: item.identity.detectedFramework,
              projectType: item.identity.projectType,
              evidenceFiles: item.identity.evidenceFiles,
            });
          }
        }
      } else {
        // No explicit projectName: treat the workspace root (or manifest subprojects if root has no manifest)
        const rootItem = enumerated.candidates[0]!;
        const subProjects = enumerated.candidates.slice(1);
        const picks =
          rootItem.identity.evidenceFiles.length > 0 || subProjects.length === 0
            ? [rootItem]
            : subProjects;
        for (const item of picks) {
          const key = `${ws.id}::${item.projectRoot}`;
          if (seenKeys.has(key)) continue;
          seenKeys.add(key);
          matchedCandidates.push({
            workspaceId: ws.id,
            workspaceName: ws.name,
            projectName: item.identity.displayName,
            projectRoot: item.projectRoot,
            matchMethod: 'single_authorized_workspace',
            matchScore: authorizedWorkspaces.length === 1 && picks.length === 1 ? 60 : 50,
            detectedLanguage: item.identity.detectedLanguage,
            detectedFramework: item.identity.detectedFramework,
            projectType: item.identity.projectType,
            evidenceFiles: item.identity.evidenceFiles,
          });
        }
      }
    }

    // 5. Evaluate matches
    if (matchedCandidates.length === 0) {
      if (targetMatchedEscape || invalidRootReason) {
        return this.emptyResult(
          'INVALID_PATH',
          queryName,
          invalidRootReason ? [invalidRootReason, ...warnings] : [
            'Rejected project reference pointing via symlink outside an authorized workspace root.',
            ...warnings,
          ],
        );
      }

      // Check (without reading any disk files or exposing paths) if a revoked or cross-tenant workspace matches
      const allKnownWorkspaces = this.workspaces.list(true);
      const unauthorizedMatch = allKnownWorkspaces.find((ws) => {
        const isOwnedAuthorized = ws.status === 'authorized' && (!input.ownerId || ws.owner_id === input.ownerId);
        if (isOwnedAuthorized) return false;
        if (!queryName) {
          return !input.ownerId || ws.owner_id === input.ownerId;
        }
        const qLower = queryName.toLowerCase();
        const folderBase = path.basename(ws.canonical_root).toLowerCase();
        const aliases = extractWorkspaceAliases(ws).map((a) => a.toLowerCase());
        return (
          ws.name.toLowerCase() === qLower ||
          folderBase === qLower ||
          aliases.includes(qLower)
        );
      });

      if (unauthorizedMatch) {
        const reason =
          input.ownerId && unauthorizedMatch.owner_id !== input.ownerId
            ? 'cross_tenant_access_denied'
            : 'workspace_revoked';
        this.auditDenied(input.traceId, input.actor, 'discovery:unauthorized_workspace', reason);
        return this.emptyResult('ACCESS_DENIED', queryName, [
          reason === 'workspace_revoked'
            ? `Access denied: matching workspace authorization has been revoked.`
            : `Access denied: matching workspace is not authorized for the current user.`,
        ]);
      }

      return this.emptyResult('NOT_FOUND', queryName, Array.from(new Set(warnings)));
    }

    matchedCandidates.sort((a, b) => b.matchScore - a.matchScore || a.workspaceId.localeCompare(b.workspaceId));

    if (matchedCandidates.length > 1) {
      return this.finalizeResult({
        schema_version: SCHEMA_VERSION,
        status: 'MULTIPLE_MATCHES',
        projectName: queryName ?? matchedCandidates[0]!.projectName,
        workspaceId: null,
        projectRoot: null,
        detectedLanguage: null,
        detectedFramework: null,
        projectType: null,
        matchMethod: matchedCandidates[0]!.matchMethod,
        matchScore: matchedCandidates[0]!.matchScore,
        evidenceFiles: [],
        candidateProjects: matchedCandidates,
        warnings: Array.from(new Set(warnings)),
      });
    }

    const winner = matchedCandidates[0]!;
    return this.finalizeResult({
      schema_version: SCHEMA_VERSION,
      status: 'FOUND',
      projectName: winner.projectName,
      workspaceId: winner.workspaceId,
      projectRoot: winner.projectRoot,
      detectedLanguage: winner.detectedLanguage,
      detectedFramework: winner.detectedFramework,
      projectType: winner.projectType,
      matchMethod: winner.matchMethod,
      matchScore: winner.matchScore,
      evidenceFiles: winner.evidenceFiles,
      candidateProjects: [winner],
      warnings: Array.from(new Set(warnings)),
    });
  }
}

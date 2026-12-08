import type { GitHubReadOnlyClient } from '../../github/client/githubClient.js';
import type { GitHubEvidence, GitHubRepository } from '../../types/contracts.js';
import { SCHEMA_VERSION, createId } from '../../utils/runtime.js';

const CANDIDATE_MANIFESTS = [
  'package.json',
  'package-lock.json',
  'pyproject.toml',
  'requirements.txt',
  'go.mod',
  'Cargo.toml',
  'tsconfig.json',
  'README.md',
  'readme.md',
];

const CANDIDATE_SOURCE_PATHS = [
  'src/index.ts',
  'src/main.ts',
  'src/graph/index.ts',
  'src/agent.ts',
  'main.py',
  'app.py',
];

function findLineRange(content: string, needle: string): string | null {
  const lines = content.split(/\r?\n/);
  const lower = needle.toLowerCase();
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? '').toLowerCase().includes(lower)) {
      return `${i + 1}-${i + 1}`;
    }
  }
  return null;
}

function techMatchesManifest(tech: string, content: string): string[] {
  const lower = tech.toLowerCase();
  if (lower === 'langgraph' || lower === 'langgraph.js') {
    return ['@langchain/langgraph', 'langgraph'];
  }
  if (lower === 'mastra') {
    return ['@mastra/core', 'mastra'];
  }
  if (lower === 'redis') {
    return ['ioredis', 'redis', '@langchain/langgraph-checkpoint-redis'];
  }
  if (lower === 'typescript') {
    return ['typescript'];
  }
  if (lower === 'next.js' || lower === 'nextjs') {
    return ['"next"', 'next'];
  }
  return [lower];
}

export async function verifyRepositoryEvidence(input: {
  client: GitHubReadOnlyClient;
  repo: GitHubRepository;
  technologies: string[];
  traceId: string;
}): Promise<{ evidence: GitHubEvidence[]; uncertainties: string[] }> {
  const { client, repo, technologies, traceId } = input;
  const evidence: GitHubEvidence[] = [];
  const uncertainties: string[] = [];

  const fetchedFiles = new Map<string, { content: string; html_url: string; retrieved_at: string }>();

  let filesToFetch: string[] | null = null;
  let inspectedSourcePaths: string[] = [];
  if (typeof client.listRootContents === 'function') {
    try {
      const rootEntries = await client.listRootContents(repo.owner, repo.name, traceId);
      const rootFileMap = new Map<string, string>();
      let hasSrcDir = false;
      for (const entry of rootEntries) {
        if (entry.type === 'file') {
          rootFileMap.set(entry.name.toLowerCase(), entry.path);
        } else if (entry.type === 'dir' && entry.name.toLowerCase() === 'src') {
          hasSrcDir = true;
        }
      }
      const matched: string[] = [];
      for (const candidate of CANDIDATE_MANIFESTS) {
        // Skip huge package-lock.json when package.json is present to conserve API quota and size limits
        if (candidate === 'package-lock.json' && rootFileMap.has('package.json')) {
          continue;
        }
        const actualPath = rootFileMap.get(candidate.toLowerCase());
        if (actualPath) {
          matched.push(actualPath);
        }
      }
      if (hasSrcDir) {
        try {
          const srcEntries = await client.listRootContents(repo.owner, repo.name, traceId, 'src');
          const srcFiles = srcEntries
            .filter((e) => e.type === 'file' && /\.(ts|tsx|js|mjs|py)$/i.test(e.name))
            .sort((a, b) => {
              const score = (n: string) =>
                /^(index|auth|main|server|app)\./i.test(n) ? 0 : 1;
              return score(a.name) - score(b.name);
            })
            .slice(0, 2)
            .map((e) => e.path);
          matched.push(...srcFiles);
          inspectedSourcePaths = srcFiles;
        } catch {
          // Ignore src/ listing failure
        }
      } else {
        for (const srcPath of CANDIDATE_SOURCE_PATHS) {
          if (!srcPath.includes('/') && rootFileMap.has(srcPath.toLowerCase())) {
            const p = rootFileMap.get(srcPath.toLowerCase())!;
            matched.push(p);
            inspectedSourcePaths.push(p);
          }
        }
      }
      filesToFetch = matched;
    } catch {
      filesToFetch = null;
    }
  }

  const candidatePaths =
    filesToFetch !== null
      ? filesToFetch
      : [...CANDIDATE_MANIFESTS.filter((p) => p !== 'readme.md'), ...CANDIDATE_SOURCE_PATHS];

  for (const filePath of candidatePaths) {
    try {
      const file = await client.getFileContent(repo.owner, repo.name, filePath, traceId);
      if (file) {
        fetchedFiles.set(file.path, {
          content: file.content,
          html_url: file.html_url,
          retrieved_at: new Date().toISOString(),
        });
      }
    } catch (err) {
      // Missing files (404) are normal; other errors are recorded as uncertainties
      if (err instanceof Error && !err.message.includes('404')) {
        uncertainties.push(`${repo.full_name}/${filePath}: ${err.message}`);
      }
    }
  }

  // If no explicit technology keywords were extracted, still record manifest/README evidence
  if (technologies.length === 0) {
    const manifest =
      fetchedFiles.get('package.json') ??
      fetchedFiles.get('pyproject.toml') ??
      fetchedFiles.get('requirements.txt') ??
      fetchedFiles.get('go.mod') ??
      fetchedFiles.get('Cargo.toml');
    const readme = fetchedFiles.get('README.md') ?? fetchedFiles.get('readme.md');
    for (const srcPath of inspectedSourcePaths) {
      const srcFile = fetchedFiles.get(srcPath);
      if (srcFile) {
        const lineCount = srcFile.content.split(/\r?\n/).length;
        evidence.push({
          schema_version: SCHEMA_VERSION,
          evidence_id: createId('ev'),
          repository: repo.full_name,
          technology: repo.primary_language ?? 'source',
          strength: 'source_usage',
          status: 'verified',
          source_url: srcFile.html_url,
          file_path: srcPath,
          line_range: `1-${Math.min(lineCount, 40)}`,
          retrieved_at: srcFile.retrieved_at,
          claim: `Inspected source implementation in ${srcPath} (${lineCount} lines)`,
        });
      }
    }
    if (manifest) {
      evidence.push({
        schema_version: SCHEMA_VERSION,
        evidence_id: createId('ev'),
        repository: repo.full_name,
        technology: repo.primary_language ?? 'project',
        strength: 'dependency_manifest',
        status: 'verified',
        source_url: manifest.html_url,
        file_path: manifest.html_url.split('/').pop() || 'manifest',
        line_range: '1-1',
        retrieved_at: manifest.retrieved_at,
        claim: `Inspected repository manifest for ${repo.full_name}`,
      });
    } else if (readme) {
      evidence.push({
        schema_version: SCHEMA_VERSION,
        evidence_id: createId('ev'),
        repository: repo.full_name,
        technology: repo.primary_language ?? 'project',
        strength: 'readme_mention',
        status: 'weak',
        source_url: readme.html_url,
        file_path: 'README.md',
        line_range: '1-1',
        retrieved_at: readme.retrieved_at,
        claim: `Inspected README.md for ${repo.full_name}`,
      });
    }
  }

  for (const tech of technologies) {
    const needles = techMatchesManifest(tech, '');
    let foundStrong = false;

    // 1. Check manifests & lockfiles
    for (const manifestPath of ['package.json', 'package-lock.json', 'pyproject.toml', 'requirements.txt']) {
      const file = fetchedFiles.get(manifestPath);
      if (!file) continue;
      for (const needle of needles) {
        const lineRange = findLineRange(file.content, needle);
        if (lineRange) {
          foundStrong = true;
          evidence.push({
            schema_version: SCHEMA_VERSION,
            evidence_id: createId('ev'),
            repository: repo.full_name,
            technology: tech,
            strength: manifestPath === 'package-lock.json' ? 'lockfile_entry' : 'dependency_manifest',
            status: 'verified',
            source_url: file.html_url,
            file_path: manifestPath,
            line_range: lineRange,
            retrieved_at: file.retrieved_at,
            claim: `${tech} (${needle}) declared in ${manifestPath}`,
          });
          break;
        }
      }
    }

    // 2. Check config files (e.g. tsconfig.json for TypeScript)
    if (tech.toLowerCase() === 'typescript' && fetchedFiles.has('tsconfig.json')) {
      const file = fetchedFiles.get('tsconfig.json')!;
      foundStrong = true;
      evidence.push({
        schema_version: SCHEMA_VERSION,
        evidence_id: createId('ev'),
        repository: repo.full_name,
        technology: tech,
        strength: 'config_file',
        status: 'verified',
        source_url: file.html_url,
        file_path: 'tsconfig.json',
        line_range: '1-1',
        retrieved_at: file.retrieved_at,
        claim: 'TypeScript configured via tsconfig.json',
      });
    }

    // 3. Check executable source files
    for (const srcPath of Array.from(new Set([...CANDIDATE_SOURCE_PATHS, ...inspectedSourcePaths]))) {
      const file = fetchedFiles.get(srcPath);
      if (!file) continue;
      for (const needle of needles) {
        const lineRange = findLineRange(file.content, needle);
        if (lineRange) {
          foundStrong = true;
          evidence.push({
            schema_version: SCHEMA_VERSION,
            evidence_id: createId('ev'),
            repository: repo.full_name,
            technology: tech,
            strength: 'source_usage',
            status: 'verified',
            source_url: file.html_url,
            file_path: srcPath,
            line_range: lineRange,
            retrieved_at: file.retrieved_at,
            claim: `${tech} imported/used in ${srcPath}`,
          });
          break;
        }
      }
    }

    // 4. README mention only -> weak supporting evidence, NOT verified implementation
    if (!foundStrong) {
      const readme = fetchedFiles.get('README.md');
      const readmeLine = readme ? findLineRange(readme.content, tech) : null;
      if (readme && readmeLine) {
        evidence.push({
          schema_version: SCHEMA_VERSION,
          evidence_id: createId('ev'),
          repository: repo.full_name,
          technology: tech,
          strength: 'readme_mention',
          status: 'weak',
          source_url: readme.html_url,
          file_path: 'README.md',
          line_range: readmeLine,
          retrieved_at: readme.retrieved_at,
          claim: `${tech} is mentioned in README.md, but no manifest or source usage was verified`,
        });
      } else {
        evidence.push({
          schema_version: SCHEMA_VERSION,
          evidence_id: createId('ev'),
          repository: repo.full_name,
          technology: tech,
          strength: 'discovery_only',
          status: 'unverified',
          source_url: repo.html_url,
          file_path: '',
          line_range: null,
          retrieved_at: repo.timestamps.retrievedAt,
          claim: `No verified manifest or source evidence found for ${tech} in inspected files`,
        });
      }
    }
  }

  return { evidence, uncertainties };
}

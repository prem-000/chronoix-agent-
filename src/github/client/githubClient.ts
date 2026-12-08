import type { AuditLogger } from '../../audit/auditLogger.js';
import type { GitHubAuthStore } from '../auth/githubAuth.js';
import {
  GitHubRateLimitError,
  GitHubRateLimiter,
} from '../rate-limits/githubRateLimiter.js';

export class GitHubClientError extends Error {
  readonly code:
    | 'forbidden_endpoint'
    | 'unauthorized'
    | 'not_found'
    | 'rate_limited'
    | 'timeout'
    | 'invalid_response'
    | 'network_error';
  readonly statusCode?: number;

  constructor(
    code: GitHubClientError['code'],
    message: string,
    statusCode?: number,
  ) {
    super(message);
    this.name = 'GitHubClientError';
    this.code = code;
    if (statusCode !== undefined) this.statusCode = statusCode;
  }
}

const VALID_IDENT = /^[A-Za-z0-9_.-]+$/;

const ALLOWED_PATH_PATTERNS: RegExp[] = [
  /^\/search\/repositories(?:\?.*)?$/,
  /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/,
  /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/languages$/,
  /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/contents(?:\/.*)?$/,
  /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/commits(?:\?.*)?$/,
  /^\/repos\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/contributors(?:\?.*)?$/,
  /^\/rate_limit$/,
];

export interface GitHubClientOptions {
  auth: GitHubAuthStore;
  audit: AuditLogger;
  rateLimiter?: GitHubRateLimiter;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxResponseBytes?: number;
}

export interface GitHubRawRepo {
  full_name: string;
  name: string;
  owner: { login: string };
  html_url: string;
  description: string | null;
  private: boolean;
  archived: boolean;
  default_branch: string;
  language: string | null;
  license: { spdx_id?: string; name?: string } | null;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  topics?: string[];
  created_at: string;
  updated_at: string;
  pushed_at: string | null;
}

export interface GitHubSearchRawResponse {
  total_count: number;
  incomplete_results: boolean;
  items: GitHubRawRepo[];
}

export function validateOwnerRepo(owner: string, repo: string): void {
  if (
    !owner ||
    !repo ||
    owner === '..' ||
    repo === '..' ||
    !VALID_IDENT.test(owner) ||
    !VALID_IDENT.test(repo)
  ) {
    throw new GitHubClientError(
      'forbidden_endpoint',
      `Invalid GitHub owner/repo identifier: ${owner}/${repo}`,
    );
  }
}

export class GitHubReadOnlyClient {
  private readonly baseUrl = 'https://api.github.com';
  private readonly auth: GitHubAuthStore;
  private readonly audit: AuditLogger;
  readonly rateLimiter: GitHubRateLimiter;
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(options: GitHubClientOptions) {
    this.auth = options.auth;
    this.audit = options.audit;
    this.rateLimiter = options.rateLimiter ?? new GitHubRateLimiter(2);
    this.fetchFn = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.maxResponseBytes = options.maxResponseBytes ?? 2 * 1024 * 1024;
  }

  async requestGet<T>(
    apiPath: string,
    traceId = 'task_github',
    method: string = 'GET',
  ): Promise<T> {
    if (method.toUpperCase() !== 'GET') {
      this.audit.append({
        trace_id: traceId,
        actor: { type: 'system', id: 'github_client' },
        action: 'github.request',
        target: `${method.toUpperCase()} ${apiPath}`,
        outcome: 'denied',
        details: { reason: 'get_only_policy' },
      });
      throw new GitHubClientError(
        'forbidden_endpoint',
        `Method ${method} is forbidden; GitHub client is strictly GET-only`,
      );
    }

    if (apiPath.includes('..') || !ALLOWED_PATH_PATTERNS.some((p) => p.test(apiPath))) {
      this.audit.append({
        trace_id: traceId,
        actor: { type: 'system', id: 'github_client' },
        action: 'github.request',
        target: apiPath,
        outcome: 'denied',
        details: { reason: 'endpoint_not_allow_listed' },
      });
      throw new GitHubClientError(
        'forbidden_endpoint',
        `Endpoint is not in the GitHub read-only allow-list: ${apiPath}`,
      );
    }

    const fullUrl = new URL(apiPath, this.baseUrl);
    if (fullUrl.hostname !== 'api.github.com') {
      throw new GitHubClientError(
        'forbidden_endpoint',
        'Requests are restricted strictly to api.github.com',
      );
    }

    const token = this.auth.getDecryptedToken();
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'Chronix-Research-Agent/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    await this.rateLimiter.acquire();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchFn(fullUrl.toString(), {
        method: 'GET',
        headers,
        signal: controller.signal,
      });

      this.rateLimiter.updateFromHeaders(res.headers, res.status);

      if (res.status === 429 || (res.status === 403 && this.rateLimiter.getState().remaining === 0)) {
        const retryAfterMs = this.rateLimiter.getState().retryAfterMs ?? 60_000;
        this.audit.append({
          trace_id: traceId,
          actor: { type: 'system', id: 'github_client' },
          action: 'github.request',
          target: apiPath,
          outcome: 'error',
          details: { status: res.status, reason: 'rate_limited', retry_after_ms: retryAfterMs },
        });
        throw new GitHubRateLimitError(
          `GitHub rate limit reached (HTTP ${res.status})`,
          retryAfterMs,
          res.status === 429,
        );
      }

      if (res.status === 401 || res.status === 403) {
        this.audit.append({
          trace_id: traceId,
          actor: { type: 'system', id: 'github_client' },
          action: 'github.request',
          target: apiPath,
          outcome: 'denied',
          details: { status: res.status },
        });
        throw new GitHubClientError(
          'unauthorized',
          `GitHub rejected request with HTTP ${res.status}`,
          res.status,
        );
      }

      if (res.status === 404) {
        this.audit.append({
          trace_id: traceId,
          actor: { type: 'system', id: 'github_client' },
          action: 'github.request',
          target: apiPath,
          outcome: 'error',
          details: { status: 404 },
        });
        throw new GitHubClientError('not_found', `GitHub resource not found: ${apiPath}`, 404);
      }

      if (!res.ok) {
        throw new GitHubClientError(
          'invalid_response',
          `GitHub API returned HTTP ${res.status}`,
          res.status,
        );
      }

      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > this.maxResponseBytes) {
        throw new GitHubClientError(
          'invalid_response',
          `GitHub response exceeded max size (${this.maxResponseBytes} bytes)`,
        );
      }

      let parsed: T;
      try {
        parsed = JSON.parse(text) as T;
      } catch {
        throw new GitHubClientError(
          'invalid_response',
          'GitHub API returned invalid JSON',
        );
      }

      this.audit.append({
        trace_id: traceId,
        actor: { type: 'system', id: 'github_client' },
        action: 'github.request',
        target: apiPath,
        outcome: 'allowed',
        details: { status: res.status, authenticated: Boolean(token) },
      });

      return parsed;
    } catch (err) {
      if (err instanceof GitHubClientError || err instanceof GitHubRateLimitError) {
        throw err;
      }
      if (err instanceof Error && err.name === 'AbortError') {
        throw new GitHubClientError('timeout', `GitHub request timed out after ${this.timeoutMs}ms`);
      }
      throw new GitHubClientError(
        'network_error',
        err instanceof Error ? err.message : 'GitHub network error',
      );
    } finally {
      clearTimeout(timer);
      this.rateLimiter.release();
    }
  }

  searchRepositories(
    query: string,
    perPage = 10,
    traceId?: string,
  ): Promise<GitHubSearchRawResponse> {
    const q = encodeURIComponent(query);
    return this.requestGet<GitHubSearchRawResponse>(
      `/search/repositories?q=${q}&per_page=${Math.min(Math.max(perPage, 1), 30)}`,
      traceId,
    );
  }

  async getRepository(
    owner: string,
    repo: string,
    traceId?: string,
  ): Promise<GitHubRawRepo> {
    validateOwnerRepo(owner, repo);
    const data = await this.requestGet<GitHubRawRepo>(`/repos/${owner}/${repo}`, traceId);
    if (data.private && !this.auth.isPrivateRepoAuthorized(data.full_name)) {
      this.audit.append({
        trace_id: traceId ?? 'task_github',
        actor: { type: 'system', id: 'github_client' },
        action: 'github.request',
        target: `/repos/${owner}/${repo}`,
        outcome: 'denied',
        details: { reason: 'unauthorized_private_repository' },
      });
      throw new GitHubClientError(
        'unauthorized',
        `Private repository ${data.full_name} is not explicitly authorized`,
        403,
      );
    }
    return data;
  }

  getLanguages(
    owner: string,
    repo: string,
    traceId?: string,
  ): Promise<Record<string, number>> {
    validateOwnerRepo(owner, repo);
    return this.requestGet<Record<string, number>>(
      `/repos/${owner}/${repo}/languages`,
      traceId,
    );
  }

  async listRootContents(
    owner: string,
    repo: string,
    traceId?: string,
    dirPath = '',
  ): Promise<Array<{ name: string; path: string; type: string; html_url?: string }>> {
    validateOwnerRepo(owner, repo);
    const cleanDir = dirPath.replace(/^\/+|\/+$/g, '');
    if (cleanDir.includes('..')) {
      throw new GitHubClientError('forbidden_endpoint', `Invalid directory path: ${dirPath}`);
    }
    const endpoint = cleanDir
      ? `/repos/${owner}/${repo}/contents/${cleanDir}`
      : `/repos/${owner}/${repo}/contents`;
    const data = await this.requestGet<
      Array<{ name: string; path: string; type: string; html_url?: string }>
    >(endpoint, traceId);
    return Array.isArray(data) ? data : [];
  }

  async getFileContent(
    owner: string,
    repo: string,
    filePath: string,
    traceId?: string,
  ): Promise<{ path: string; content: string; html_url: string } | null> {
    validateOwnerRepo(owner, repo);
    const cleanPath = filePath.replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) {
      throw new GitHubClientError('forbidden_endpoint', `Invalid file path: ${filePath}`);
    }
    const data = await this.requestGet<{
      type?: string;
      encoding?: string;
      content?: string;
      path?: string;
      html_url?: string;
    }>(`/repos/${owner}/${repo}/contents/${cleanPath}`, traceId);

    if (data.type !== 'file' || typeof data.content !== 'string') {
      return null;
    }
    const decoded =
      data.encoding === 'base64'
        ? Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf8')
        : data.content;

    return {
      path: data.path ?? cleanPath,
      content: decoded,
      html_url: data.html_url ?? `https://github.com/${owner}/${repo}/blob/HEAD/${cleanPath}`,
    };
  }

  getLatestCommits(
    owner: string,
    repo: string,
    perPage = 3,
    traceId?: string,
  ): Promise<
    Array<{
      sha: string;
      commit: { author?: { date?: string }; committer?: { date?: string }; message?: string };
    }>
  > {
    validateOwnerRepo(owner, repo);
    return this.requestGet(
      `/repos/${owner}/${repo}/commits?per_page=${perPage}`,
      traceId,
    );
  }

  getRateLimit(traceId?: string): Promise<Record<string, unknown>> {
    return this.requestGet('/rate_limit', traceId);
  }
}

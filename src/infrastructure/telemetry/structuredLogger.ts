export interface StructuredLogEntry {
  timestamp: string;
  env: string;
  level: 'info' | 'warn' | 'error' | 'security';
  request_id?: string;
  tenant_id?: string;
  conversation_id?: string;
  run_id?: string;
  worker_id?: string;
  operation: string;
  status: 'ok' | 'denied' | 'error';
  duration_ms?: number;
  error_category?: string;
  details?: Record<string, unknown>;
}

const SENSITIVE_KEY_RE = /(password|token|secret|api_?key|authorization|encryption_?key|cookie)/i;
const SECRET_VAL_RE =
  /(ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|sk-[A-Za-z0-9]{10,}|Bearer\s+[A-Za-z0-9._-]{8,})/gi;

export function sanitizeLogObject(
  input: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEY_RE.test(k)) {
      out[k] = '[REDACTED]';
      continue;
    }
    if (typeof v === 'string') {
      out[k] = v.replace(SECRET_VAL_RE, '[REDACTED]');
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = sanitizeLogObject(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export class StructuredLogger {
  private readonly env: string;
  private readonly sink: (line: string) => void;

  constructor(env = 'development', sink?: (line: string) => void) {
    this.env = env;
    this.sink = sink ?? (() => {});
  }

  log(entry: Omit<StructuredLogEntry, 'timestamp' | 'env'>): string {
    const full: StructuredLogEntry = {
      timestamp: new Date().toISOString(),
      env: this.env,
      ...entry,
      ...(entry.details ? { details: sanitizeLogObject(entry.details) } : {}),
    };
    const serialized = JSON.stringify(full);
    this.sink(serialized);
    return serialized;
  }
}

import type { z } from 'zod';

export interface ToolCallRecord {
  tool_name: string;
  input: Record<string, unknown>;
  output_summary: string;
  started_at: string;
  completed_at: string;
  duration_ms: number;
  error?: string;
}

export interface AgentExecutionRecord {
  agent_id: string;
  run_id: string;
  task_id: string;
  status: 'completed' | 'failed' | 'blocked';
  input_refs: string[];
  tool_calls: ToolCallRecord[];
  evidence_refs: string[];
  findings: string[];
  started_at: string;
  completed_at: string;
  errors: string[];
  provider_metadata?: {
    provider_id: string;
    model: string;
    latency_ms: number;
  };
}

export interface AgentTool<TInput extends Record<string, unknown>, TOutput> {
  name: string;
  description: string;
  inputSchema: z.ZodType<TInput>;
  execute(input: TInput, context: ToolExecutionContext): Promise<TOutput>;
}

export interface ToolExecutionContext {
  workspaceId: string | null;
  runId: string;
  traceId: string;
  signal?: AbortSignal;
  onToolCall?: (record: ToolCallRecord) => void;
}

export async function runAgentTool<TInput extends Record<string, unknown>, TOutput>(
  tool: AgentTool<TInput, TOutput>,
  rawInput: unknown,
  ctx: ToolExecutionContext,
): Promise<TOutput> {
  if (ctx.signal?.aborted) {
    throw new Error('Execution cancelled');
  }
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const parsed = tool.inputSchema.parse(rawInput);

  try {
    const result = await tool.execute(parsed, ctx);
    const completedAt = new Date().toISOString();
    ctx.onToolCall?.({
      tool_name: tool.name,
      input: parsed,
      output_summary: summarizeToolOutput(result),
      started_at: startedAt,
      completed_at: completedAt,
      duration_ms: Date.now() - startMs,
    });
    return result;
  } catch (err) {
    const completedAt = new Date().toISOString();
    const message = err instanceof Error ? err.message : 'Tool execution failed';
    ctx.onToolCall?.({
      tool_name: tool.name,
      input: parsed,
      output_summary: 'error',
      started_at: startedAt,
      completed_at: completedAt,
      duration_ms: Date.now() - startMs,
      error: message,
    });
    throw err;
  }
}

function summarizeToolOutput(output: unknown): string {
  if (output === null || output === undefined) return 'empty';
  if (Array.isArray(output)) return `${output.length} items`;
  if (typeof output === 'object') {
    const keys = Object.keys(output as Record<string, unknown>);
    return `object(${keys.slice(0, 4).join(', ')})`;
  }
  return String(output).slice(0, 80);
}

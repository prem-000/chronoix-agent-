import type { StreamEvent } from '@/types/contracts';

export interface StreamSubscriptionOptions {
  conversationId: string;
  runId: string;
  lastEventId?: string;
  signal?: AbortSignal;
  maxReconnects?: number;
  idleTimeoutMs?: number;
  onEvent: (event: StreamEvent) => void;
  onReconnect?: (attempt: number) => void;
  onError?: (err: Error) => void;
  onClose?: () => void;
}

const TERMINAL_EVENT_TYPES = new Set([
  'run.completed',
  'run.failed',
  'run.cancelled',
]);

class NonRetryableStreamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableStreamError';
  }
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function formatActionableStreamError(err: unknown, attempts: number): Error {
  const raw = err instanceof Error ? err.message : String(err);
  const lower = raw.toLowerCase();
  if (lower.includes('error in input stream') || lower.includes('network') || lower.includes('failed to fetch')) {
    return new Error(
      `Connection interrupted while streaming execution updates (${attempts > 0 ? `after ${attempts} reconnect attempts` : 'stream closed'}). Any completed plan steps and partial output are preserved; refresh or retry to resume.`,
    );
  }
  return err instanceof Error ? err : new Error(raw || 'SSE connection lost');
}

function parseSseFrame(frame: string): { id?: string; data: string } | null {
  const lines = frame.split(/\r\n|\n|\r/);
  const dataParts: string[] = [];
  let frameId: string | undefined;

  for (const line of lines) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    const colonIdx = line.indexOf(':');
    const field = colonIdx === -1 ? line : line.slice(0, colonIdx);
    let value = colonIdx === -1 ? '' : line.slice(colonIdx + 1);
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'data') {
      dataParts.push(value);
    } else if (field === 'id' && !value.includes('\0')) {
      frameId = value;
    }
  }

  if (dataParts.length === 0) return null;
  return {
    ...(frameId !== undefined ? { id: frameId } : {}),
    data: dataParts.join('\n'),
  };
}

/**
 * Fetch-based SSE reader supporting Last-Event-ID replay, partial UTF-8 / chunk
 * buffering, client-side deduplication, idle timeout detection, automatic
 * reconnect on transient stream interruption, and AbortSignal cancellation.
 */
export async function subscribeRunEvents(
  options: StreamSubscriptionOptions,
): Promise<void> {
  const {
    conversationId,
    runId,
    signal,
    maxReconnects = 5,
    idleTimeoutMs = 45_000,
    onEvent,
    onReconnect,
    onError,
    onClose,
  } = options;

  const url = `/api/chronix/api/conversations/${conversationId}/runs/${runId}/events`;
  const seenEventIds = new Set<string>();
  let cursorEventId = options.lastEventId;
  let terminalReached = false;
  let attempt = 0;

  while (!signal?.aborted && !terminalReached) {
    const attemptController = new AbortController();
    const onParentAbort = () => attemptController.abort(signal?.reason);
    signal?.addEventListener('abort', onParentAbort, { once: true });

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;

    const resetIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        timedOut = true;
        attemptController.abort(new Error('SSE stream idle timeout'));
      }, idleTimeoutMs);
    };

    try {
      const headers: Record<string, string> = {
        Accept: 'text/event-stream',
      };
      if (cursorEventId) {
        headers['Last-Event-ID'] = cursorEventId;
      }

      const res = await fetch(url, {
        method: 'GET',
        headers,
        signal: attemptController.signal,
      });

      if (!res.ok) {
        let serverMessage = `SSE stream failed with HTTP ${res.status}`;
        try {
          const text = await res.text();
          if (text) {
            const parsedErr = JSON.parse(text) as { error?: string; message?: string };
            const detail = parsedErr.message || parsedErr.error;
            if (detail) serverMessage = `${serverMessage}: ${detail}`;
          }
        } catch {
          // ignore non-JSON error body
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          throw new NonRetryableStreamError(serverMessage);
        }
        throw new Error(serverMessage);
      }

      if (!res.body) {
        throw new Error('SSE stream returned empty body');
      }

      reader = res.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      const processFrame = (rawFrame: string) => {
        const parsedFrame = parseSseFrame(rawFrame);
        if (!parsedFrame) return;
        if (parsedFrame.id) {
          cursorEventId = parsedFrame.id;
        }
        let parsed: StreamEvent;
        try {
          parsed = JSON.parse(parsedFrame.data) as StreamEvent;
        } catch {
          // Ignore malformed or non-JSON keepalive payloads
          return;
        }
        if (!parsed || typeof parsed !== 'object' || typeof parsed.event_id !== 'string') {
          return;
        }
        if (seenEventIds.has(parsed.event_id)) {
          return;
        }
        seenEventIds.add(parsed.event_id);
        cursorEventId = parsed.event_id;
        if (TERMINAL_EVENT_TYPES.has(parsed.event_type)) {
          terminalReached = true;
        }
        onEvent(parsed);
      };

      resetIdleTimer();

      while (true) {
        const { done, value } = await reader.read();
        resetIdleTimer();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r\n\r\n|\n\n|\r\r/);
        buffer = frames.pop() ?? '';
        for (const frame of frames) {
          if (frame.trim()) {
            processFrame(frame);
          }
        }
      }

      if (buffer.trim()) {
        processFrame(buffer);
      }

      if (terminalReached || signal?.aborted) {
        onClose?.();
        return;
      }

      // Stream ended cleanly before a terminal event; reconnect with Last-Event-ID
      throw new Error('SSE stream closed before run completed');
    } catch (err) {
      if (signal?.aborted) {
        onClose?.();
        return;
      }
      if (err instanceof NonRetryableStreamError) {
        onError?.(err);
        return;
      }

      if (attempt >= maxReconnects) {
        const finalErr = timedOut
          ? new Error(
              `Execution stream timed out waiting for updates after ${maxReconnects} reconnect attempts. Your execution plan is preserved; refresh to check status.`,
            )
          : formatActionableStreamError(err, attempt);
        onError?.(finalErr);
        return;
      }

      attempt += 1;
      onReconnect?.(attempt);
      const backoffMs = Math.min(8000, 500 * 2 ** (attempt - 1));
      const continued = await sleepWithAbort(backoffMs, signal);
      if (!continued) {
        onClose?.();
        return;
      }
    } finally {
      if (idleTimer) {
        clearTimeout(idleTimer);
      }
      signal?.removeEventListener('abort', onParentAbort);
      try {
        await reader?.cancel();
      } catch {
        // ignore reader cleanup error
      }
    }
  }

  onClose?.();
}

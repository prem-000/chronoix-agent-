import { afterEach, describe, expect, it, vi } from 'vitest';
import { subscribeRunEvents } from '../src/lib/event-stream';
import type { StreamEvent } from '../src/types/contracts';

function makeEvent(id: string, type: StreamEvent['event_type'], payload: Record<string, unknown> = {}): StreamEvent {
  return {
    schema_version: '1.0.0',
    event_id: id,
    event_type: type,
    conversation_id: 'conv_1',
    run_id: 'run_1',
    timestamp: new Date().toISOString(),
    payload,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('subscribeRunEvents — SSE Streaming Reliability', () => {
  it('handles split UTF-8 multi-byte characters, split SSE frames, keepalive comments, and deduplicates events', async () => {
    const ev1 = makeEvent('ev_1', 'message.delta', { delta: 'Hello 🚀 ' });
    const ev2 = makeEvent('ev_2', 'message.delta', { delta: 'world ✓' });
    const evDone = makeEvent('ev_3', 'run.completed', {});

    const encoder = new TextEncoder();
    const fullPayload = [
      ': keepalive\n\n',
      `id: ev_1\nevent: message.delta\ndata: ${JSON.stringify(ev1)}\n\n`,
      // Duplicate ev_1 should be ignored
      `id: ev_1\nevent: message.delta\ndata: ${JSON.stringify(ev1)}\n\n`,
      `id: ev_2\nevent: message.delta\ndata: ${JSON.stringify(ev2)}\n\n`,
      `id: ev_3\nevent: run.completed\ndata: ${JSON.stringify(evDone)}\n\n`,
    ].join('');

    const bytes = encoder.encode(fullPayload);
    // Split at odd byte boundaries (including right inside the 4-byte 🚀 UTF-8 sequence)
    const splitAt = fullPayload.indexOf('🚀') + 2;
    const chunks = [
      bytes.slice(0, splitAt),
      bytes.slice(splitAt, splitAt + 15),
      bytes.slice(splitAt + 15),
    ];

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        let i = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (i < chunks.length) {
              controller.enqueue(chunks[i++]!);
            } else {
              controller.close();
            }
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }),
    );

    const received: StreamEvent[] = [];
    const errors: Error[] = [];
    let closed = false;

    await subscribeRunEvents({
      conversationId: 'conv_1',
      runId: 'run_1',
      onEvent: (ev) => received.push(ev),
      onError: (err) => errors.push(err),
      onClose: () => {
        closed = true;
      },
    });

    expect(errors).toHaveLength(0);
    expect(closed).toBe(true);
    expect(received.map((e) => e.event_id)).toEqual(['ev_1', 'ev_2', 'ev_3']);
    expect(received[0]?.payload.delta).toBe('Hello 🚀 ');
    expect(received[1]?.payload.delta).toBe('world ✓');
  });

  it('reconnects with Last-Event-ID when the stream throws "Error in input stream" and completes cleanly', async () => {
    const ev1 = makeEvent('ev_1', 'step.started', { step_id: 'step_1' });
    const ev2 = makeEvent('ev_2', 'message.delta', { delta: 'Recovered output' });
    const evDone = makeEvent('ev_3', 'run.completed', {});

    const encoder = new TextEncoder();
    const seenLastEventIds: Array<string | null> = [];
    let callNum = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        callNum += 1;
        const hdrs = new Headers(init?.headers);
        seenLastEventIds.push(hdrs.get('Last-Event-ID'));

        if (callNum === 1) {
          // Emit ev_1 then throw Firefox-style "Error in input stream"
          let sent = false;
          const body = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(
                  encoder.encode(`id: ev_1\ndata: ${JSON.stringify(ev1)}\n\n`),
                );
              } else {
                controller.error(new TypeError('Error in input stream'));
              }
            },
          });
          return new Response(body, { status: 200 });
        }

        // Second attempt replays ev_1 (must be deduped) + ev_2 + ev_3
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                `id: ev_1\ndata: ${JSON.stringify(ev1)}\n\n` +
                  `id: ev_2\ndata: ${JSON.stringify(ev2)}\n\n` +
                  `id: ev_3\ndata: ${JSON.stringify(evDone)}\n\n`,
              ),
            );
            controller.close();
          },
        });
        return new Response(body, { status: 200 });
      }),
    );

    const received: StreamEvent[] = [];
    const reconnects: number[] = [];
    const errors: Error[] = [];

    await subscribeRunEvents({
      conversationId: 'conv_1',
      runId: 'run_1',
      maxReconnects: 3,
      onEvent: (ev) => received.push(ev),
      onReconnect: (attempt) => reconnects.push(attempt),
      onError: (err) => errors.push(err),
    });

    expect(errors).toHaveLength(0);
    expect(reconnects).toEqual([1]);
    expect(seenLastEventIds).toEqual([null, 'ev_1']);
    expect(received.map((e) => e.event_id)).toEqual(['ev_1', 'ev_2', 'ev_3']);
  });

  it('formats an actionable error message after exhausting reconnects on persistent input stream failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            controller.error(new TypeError('Error in input stream'));
          },
        });
        return new Response(body, { status: 200 });
      }),
    );

    const errors: Error[] = [];
    await subscribeRunEvents({
      conversationId: 'conv_1',
      runId: 'run_1',
      maxReconnects: 1,
      onEvent: () => undefined,
      onError: (err) => errors.push(err),
    });

    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).not.toBe('Error in input stream');
    expect(errors[0]?.message).toMatch(/Connection interrupted/i);
  });

  it('does not retry on 403/404 and respects AbortSignal cancellation cleanly', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: 'Forbidden' }), { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    const errors: Error[] = [];
    await subscribeRunEvents({
      conversationId: 'conv_1',
      runId: 'run_1',
      maxReconnects: 3,
      onEvent: () => undefined,
      onError: (err) => errors.push(err),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.message).toContain('HTTP 403');

    // AbortSignal test
    const controller = new AbortController();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }),
    );

    const abortErrors: Error[] = [];
    let abortClosed = false;
    const p = subscribeRunEvents({
      conversationId: 'conv_1',
      runId: 'run_1',
      signal: controller.signal,
      onEvent: () => undefined,
      onError: (err) => abortErrors.push(err),
      onClose: () => {
        abortClosed = true;
      },
    });
    controller.abort();
    await p;
    expect(abortErrors).toHaveLength(0);
    expect(abortClosed).toBe(true);
  });
});

import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  } catch {
    return false;
  }
}

function getUpstreamBaseUrl(): string {
  const explicit = process.env.CHRONIX_API_URL;
  if (explicit) return explicit.replace(/\/+$/, '');
  const port = process.env.CHRONIX_PORT_API || '3001';
  return `http://127.0.0.1:${port}`;
}

async function proxyRequest(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  if (
    req.method !== 'GET' &&
    req.method !== 'HEAD' &&
    !isAllowedOrigin(req.headers.get('origin'))
  ) {
    return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 });
  }

  const token =
    req.cookies.get('chronix_session')?.value ??
    process.env.CHRONIX_SESSION_SECRET;

  if (!token) {
    return NextResponse.json(
      { error: 'Missing local session token' },
      { status: 401 },
    );
  }

  const { path: segments } = await context.params;
  const targetPath = segments.join('/');
  const search = req.nextUrl.search;
  const upstreamUrl = `${getUpstreamBaseUrl()}/${targetPath}${search}`;

  const headers = new Headers();
  headers.set('Authorization', `Bearer ${token}`);

  const contentType = req.headers.get('content-type');
  if (contentType) headers.set('Content-Type', contentType);

  const lastEventId = req.headers.get('last-event-id');
  if (lastEventId) headers.set('Last-Event-ID', lastEventId);

  const traceId = req.headers.get('x-trace-id');
  if (traceId) headers.set('X-Trace-Id', traceId);

  const accept = req.headers.get('accept');
  if (accept) headers.set('Accept', accept);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const body = hasBody ? await req.arrayBuffer() : undefined;

  try {
    const upstreamRes = await fetch(upstreamUrl, {
      method: req.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      signal: req.signal,
    });

    const outHeaders = new Headers();
    const resContentType = upstreamRes.headers.get('content-type');
    if (resContentType) outHeaders.set('Content-Type', resContentType);

    const resTraceId = upstreamRes.headers.get('x-trace-id');
    if (resTraceId) outHeaders.set('X-Trace-Id', resTraceId);

    if (resContentType?.includes('text/event-stream')) {
      outHeaders.set('Cache-Control', 'no-cache, no-transform');
      outHeaders.set('Connection', 'keep-alive');
      outHeaders.set('X-Accel-Buffering', 'no');
    }

    if (!upstreamRes.body) {
      return new Response(null, {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    }

    const upstreamReader = upstreamRes.body.getReader();
    const passthrough = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await upstreamReader.read();
          if (done) {
            controller.close();
            return;
          }
          if (value) {
            controller.enqueue(value);
          }
        } catch (err) {
          if (req.signal.aborted) {
            try {
              controller.close();
            } catch {
              // ignore
            }
            return;
          }
          controller.error(err);
        }
      },
      async cancel(reason) {
        try {
          await upstreamReader.cancel(reason);
        } catch {
          // ignore cancellation errors on already-closed upstream
        }
      },
    });

    return new Response(passthrough, {
      status: upstreamRes.status,
      headers: outHeaders,
    });
  } catch (err) {
    if (req.signal.aborted) {
      return new Response(null, { status: 499 });
    }
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? `Backend unreachable: ${err.message}`
            : 'Backend unreachable',
      },
      { status: 502 },
    );
  }
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(req, ctx);
}

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(req, ctx);
}

export async function PUT(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(req, ctx);
}

export async function PATCH(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(req, ctx);
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ path: string[] }> },
) {
  return proxyRequest(req, ctx);
}

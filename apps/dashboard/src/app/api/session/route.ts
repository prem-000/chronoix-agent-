import { NextRequest, NextResponse } from 'next/server';

function isAllowedOrigin(origin: string | null): boolean {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  } catch {
    return false;
  }
}

export async function POST(req: NextRequest) {
  if (!isAllowedOrigin(req.headers.get('origin'))) {
    return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 });
  }

  const secret = process.env.CHRONIX_SESSION_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: 'CHRONIX_SESSION_SECRET is not configured on the server' },
      { status: 500 },
    );
  }

  const res = NextResponse.json({ authenticated: true });
  res.cookies.set('chronix_session', secret, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure: process.env.NODE_ENV === 'production',
  });
  return res;
}

export async function DELETE(req: NextRequest) {
  if (!isAllowedOrigin(req.headers.get('origin'))) {
    return NextResponse.json({ error: 'Forbidden origin' }, { status: 403 });
  }
  const res = NextResponse.json({ authenticated: false });
  res.cookies.delete('chronix_session');
  return res;
}

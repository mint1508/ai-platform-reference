import { NextRequest, NextResponse } from 'next/server';
import { apiUrl, refuseCrossSite, SESSION_COOKIE } from '@/lib/session';

// The browser never sees the API token: it lives in an httpOnly cookie and is attached
// server-side by the /api/backend proxy.
export async function POST(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const res = await fetch(apiUrl('/auth/login'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(await req.json()),
  }).catch(() => null);

  if (!res) return NextResponse.json({ message: 'API is unreachable' }, { status: 503 });
  const body = await res.json();
  if (!res.ok) return NextResponse.json(body, { status: res.status });

  const out = NextResponse.json({ user: body.user });
  out.cookies.set(SESSION_COOKIE, body.accessToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production' && req.nextUrl.protocol === 'https:',
    path: '/',
    maxAge: 8 * 3600,
  });
  return out;
}

export async function DELETE(req: NextRequest) {
  const refused = refuseCrossSite(req);
  if (refused) return refused;
  const out = new NextResponse(null, { status: 204 });
  out.cookies.delete(SESSION_COOKIE);
  return out;
}

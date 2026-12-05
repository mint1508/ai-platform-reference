import { NextRequest, NextResponse } from 'next/server';
import { apiUrl, refuseCrossSite, SESSION_COOKIE } from '@/lib/session';

type Ctx = { params: Promise<{ path: string[] }> };

async function forward(req: NextRequest, { params }: Ctx) {
  const refused = req.method === 'GET' ? null : refuseCrossSite(req);
  if (refused) return refused;
  const token = req.cookies.get(SESSION_COOKIE)?.value;
  if (!token) return NextResponse.json({ message: 'Not signed in' }, { status: 401 });

  const { path } = await params;
  const res = await fetch(apiUrl(`/${path.map(encodeURIComponent).join('/')}`), {
    method: req.method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: req.method === 'GET' || req.method === 'DELETE' ? undefined : await req.text(),
    cache: 'no-store',
  }).catch(() => null);

  if (!res) return NextResponse.json({ message: 'API is unreachable' }, { status: 503 });
  const out = new NextResponse(res.status === 204 ? null : await res.text(), {
    status: res.status,
    headers: { 'content-type': res.headers.get('content-type') ?? 'application/json' },
  });
  if (res.status === 401) out.cookies.delete(SESSION_COOKIE);
  return out;
}

export { forward as GET, forward as POST, forward as DELETE };

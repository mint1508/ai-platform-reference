import { NextRequest, NextResponse } from 'next/server';

export const SESSION_COOKIE = 'session';

export function apiUrl(path: string): string {
  return `${process.env.API_URL ?? 'http://localhost:3001'}${path}`;
}

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/**
 * CSRF check for state-changing requests, with the rules of Go's http.CrossOriginProtection:
 * trust Sec-Fetch-Site when the browser sends it, otherwise compare Origin with the host.
 * Requests with neither don't come from a browser, so they carry no cookie to abuse.
 * SameSite=Lax alone still lets same-site pages (other ports, sibling subdomains) post.
 * POSTs must also be JSON, which a form or a no-preflight fetch can't send cross-origin.
 */
export function refuseCrossSite(req: NextRequest): NextResponse | null {
  const site = req.headers.get('sec-fetch-site');
  const origin = req.headers.get('origin');
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  const sameOrigin = site
    ? site === 'same-origin' || site === 'none'
    : !origin || hostOf(origin) === host;
  if (!sameOrigin) {
    return NextResponse.json({ message: 'Cross-site request refused' }, { status: 403 });
  }
  if (req.method === 'POST' && !req.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ message: 'Expected application/json' }, { status: 415 });
  }
  return null;
}

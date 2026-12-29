import { NextResponse } from 'next/server';
import { getApiBaseUrl, SESSION_COOKIE_NAME, sessionCookieOptions } from '@/lib/api-config';

export async function POST(req: Request) {
  let body: { apiKey?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
  if (!apiKey) {
    return NextResponse.json({ error: 'API key is required' }, { status: 400 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${getApiBaseUrl()}/tenants/me`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: 'Unable to reach Hookrelay API' }, { status: 502 });
  }

  if (!upstream.ok) {
    return NextResponse.json({ error: 'Invalid API key' }, { status: 401 });
  }

  const data = (await upstream.json()) as { tenantId: string };
  const res = NextResponse.json({ tenantId: data.tenantId });
  res.cookies.set(SESSION_COOKIE_NAME, apiKey, sessionCookieOptions());
  return res;
}

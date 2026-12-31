import { NextResponse } from 'next/server';
import { getApiBaseUrl, SESSION_COOKIE_NAME, sessionCookieOptions } from '@/lib/api-config';

export async function POST(req: Request) {
  let body: { name?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name) {
    return NextResponse.json({ error: 'Tenant name is required' }, { status: 400 });
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${getApiBaseUrl()}/tenants`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: 'Unable to reach Hookrelay API' }, { status: 502 });
  }

  const data = (await upstream.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    apiKey?: string;
    message?: string;
  };
  if (!upstream.ok || !data.apiKey) {
    return NextResponse.json(
      { error: data.message ?? 'Failed to create tenant' },
      { status: upstream.status >= 400 ? upstream.status : 502 },
    );
  }

  const res = NextResponse.json(
    { tenantId: data.id, name: data.name, apiKey: data.apiKey },
    { status: 201 },
  );
  res.cookies.set(SESSION_COOKIE_NAME, data.apiKey, sessionCookieOptions());
  return res;
}

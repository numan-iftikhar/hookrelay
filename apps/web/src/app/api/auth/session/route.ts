import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getApiBaseUrl, SESSION_COOKIE_NAME } from '@/lib/api-config';

export async function GET() {
  const cookieStore = await cookies();
  const apiKey = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!apiKey) {
    return NextResponse.json({ authenticated: false }, { status: 401 });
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
    return NextResponse.json({ authenticated: false }, { status: 401 });
  }

  const data = (await upstream.json()) as { tenantId: string };
  return NextResponse.json({ authenticated: true, tenantId: data.tenantId });
}

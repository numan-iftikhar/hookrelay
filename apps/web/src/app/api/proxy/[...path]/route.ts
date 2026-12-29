import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { getApiBaseUrl, SESSION_COOKIE_NAME } from '@/lib/api-config';

const ALLOWED_ROOTS = new Set(['endpoints', 'events', 'deliveries']);

async function forward(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const cookieStore = await cookies();
  const apiKey = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!apiKey) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  const { path } = await context.params;
  if (
    !path.length ||
    !ALLOWED_ROOTS.has(path[0]) ||
    path.some((segment) => segment === '..' || segment === '.' || segment.includes('/'))
  ) {
    return NextResponse.json({ error: 'Forbidden path' }, { status: 403 });
  }

  const url = `${getApiBaseUrl()}/${path.map(encodeURIComponent).join('/')}${req.nextUrl.search}`;
  const headers = new Headers();
  headers.set('Authorization', `Bearer ${apiKey}`);

  const idempotencyKey = req.headers.get('idempotency-key');
  if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);

  const traceparent = req.headers.get('traceparent');
  if (traceparent) headers.set('traceparent', traceparent);

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'DELETE';
  let body: string | undefined;
  if (hasBody) {
    body = await req.text();
    if (body) headers.set('Content-Type', 'application/json');
  }

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: req.method,
      headers,
      body: body && body.length > 0 ? body : undefined,
      cache: 'no-store',
    });
  } catch {
    return NextResponse.json({ error: 'Unable to reach Hookrelay API' }, { status: 502 });
  }

  if (upstream.status === 204) {
    return new NextResponse(null, { status: 204 });
  }

  const text = await upstream.text();
  return new NextResponse(text, {
    status: upstream.status,
    headers: {
      'Content-Type': upstream.headers.get('content-type') ?? 'application/json',
    },
  });
}

export const GET = forward;
export const POST = forward;
export const PATCH = forward;
export const DELETE = forward;

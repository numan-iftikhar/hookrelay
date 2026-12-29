import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes, randomUUID } from 'node:crypto';

export interface RequestContext {
  requestId: string;
  traceId: string;
  spanId: string;
  tenantId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

const TRACEPARENT_RE = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i;

export function createTraceContext(incomingTraceparent?: string, incomingRequestId?: string): RequestContext {
  const match = incomingTraceparent ? TRACEPARENT_RE.exec(incomingTraceparent.trim()) : null;
  const traceId = match && !/^0+$/.test(match[1]) ? match[1].toLowerCase() : randomBytes(16).toString('hex');
  const spanId = randomBytes(8).toString('hex');
  const requestId =
    incomingRequestId && incomingRequestId.trim().length > 0 && incomingRequestId.length <= 128
      ? incomingRequestId.trim()
      : randomUUID();
  return { requestId, traceId, spanId };
}

export function formatTraceparent(ctx: Pick<RequestContext, 'traceId' | 'spanId'>): string {
  return `00-${ctx.traceId}-${ctx.spanId}-01`;
}

export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run(ctx, fn);
}

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore();
}

export function setContextTenantId(tenantId: string): void {
  const ctx = storage.getStore();
  if (ctx) ctx.tenantId = tenantId;
}

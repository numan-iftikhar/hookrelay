import { LoggerService } from '@nestjs/common';
import { getRequestContext } from './request-context.js';

const REDACTED_KEYS = new Set([
  'authorization',
  'secret',
  'apikey',
  'api_key',
  'cookie',
  'set-cookie',
  'x-hookrelay-signature',
  'password',
]);

function redact(value: unknown): unknown {
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(redact);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = REDACTED_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redact(v);
  }
  return out;
}

export class JsonLogger implements LoggerService {
  log(message: unknown, context?: string) {
    this.write('info', message, context);
  }

  error(message: unknown, trace?: string, context?: string) {
    this.write('error', message, context, trace ? { stack: trace } : undefined);
  }

  warn(message: unknown, context?: string) {
    this.write('warn', message, context);
  }

  debug(message: unknown, context?: string) {
    if (process.env.LOG_LEVEL === 'debug') {
      this.write('debug', message, context);
    }
  }

  verbose(message: unknown, context?: string) {
    if (process.env.LOG_LEVEL === 'verbose' || process.env.LOG_LEVEL === 'debug') {
      this.write('verbose', message, context);
    }
  }

  private write(level: string, message: unknown, context?: string, extra?: Record<string, unknown>) {
    const reqCtx = getRequestContext();
    const record: Record<string, unknown> = {
      ts: new Date().toISOString(),
      level,
      ...(context ? { context } : {}),
      ...(reqCtx
        ? {
            requestId: reqCtx.requestId,
            traceId: reqCtx.traceId,
            spanId: reqCtx.spanId,
            ...(reqCtx.tenantId ? { tenantId: reqCtx.tenantId } : {}),
          }
        : {}),
      ...(typeof message === 'object' && message !== null
        ? (redact(message) as Record<string, unknown>)
        : { msg: String(message) }),
      ...(extra ? (redact(extra) as Record<string, unknown>) : {}),
    };
    const stream = level === 'error' ? process.stderr : process.stdout;
    stream.write(`${JSON.stringify(record)}\n`);
  }
}

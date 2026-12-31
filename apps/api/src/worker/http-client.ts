import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';
import { isPublicIp } from '../endpoints/url-safety.js';

export const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

export interface WebhookRequestOptions {
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs?: number;
  /**
   * Test-only override to allow loopback/private receivers.
   * Always refused when NODE_ENV === 'production'.
   */
  allowPrivateTargets?: boolean;
}

export interface WebhookHttpResult {
  statusCode: number;
  responseBody: string;
}

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

export function isPrivateTargetOverrideEnabled(explicit?: boolean): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  if (explicit === true) return true;
  return process.env.ALLOW_PRIVATE_TARGETS_FOR_TEST === 'true' && process.env.NODE_ENV === 'test';
}

function createSafeLookup(allowPrivateTargets: boolean): LookupFunction {
  return (hostname, options, callback) => {
    const cleanHost = hostname.replace(/^\[|\]$/g, '');
    const literalFamily = isIP(cleanHost);
    if (literalFamily !== 0) {
      if (!allowPrivateTargets && !isPublicIp(cleanHost)) {
        callback(new SsrfBlockedError(`Blocked non-public IP literal: ${cleanHost}`), '', 4);
        return;
      }
      if (options.all) {
        callback(null, [{ address: cleanHost, family: literalFamily }]);
      } else {
        callback(null, cleanHost, literalFamily);
      }
      return;
    }

    dnsLookup(cleanHost, { all: true, verbatim: true }, (err, addresses) => {
      if (err) {
        callback(err, '', 4);
        return;
      }
      if (!addresses.length) {
        callback(new SsrfBlockedError(`Hostname resolved to no addresses: ${cleanHost}`), '', 4);
        return;
      }
      if (!allowPrivateTargets && !addresses.every((entry) => isPublicIp(entry.address))) {
        callback(new SsrfBlockedError(`Blocked hostname resolving to non-public IP: ${cleanHost}`), '', 4);
        return;
      }
      if (options.all) {
        callback(null, addresses);
      } else {
        const chosen = addresses[0];
        callback(null, chosen.address, chosen.family);
      }
    });
  };
}

export async function sendWebhookHttp(opts: WebhookRequestOptions): Promise<WebhookHttpResult> {
  const allowPrivate = isPrivateTargetOverrideEnabled(opts.allowPrivateTargets);
  const parsed = new URL(opts.url);

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('Webhook URL must not contain credentials');
  }
  if (parsed.protocol !== 'https:' && !(allowPrivate && parsed.protocol === 'http:')) {
    throw new SsrfBlockedError(`Disallowed webhook URL protocol: ${parsed.protocol}`);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivate && isIP(host) !== 0 && !isPublicIp(host)) {
    throw new SsrfBlockedError(`Blocked non-public IP literal: ${host}`);
  }

  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const transport = parsed.protocol === 'https:' ? https : http;
  const payloadBytes = Buffer.byteLength(opts.body, 'utf8');
  const lookup = createSafeLookup(allowPrivate);

  return new Promise<WebhookHttpResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const req = transport.request(
      parsed,
      {
        method: 'POST',
        headers: {
          ...opts.headers,
          'content-length': String(payloadBytes),
        },
        lookup,
        timeout: timeoutMs,
        // Disable pooling so every delivery performs a fresh validated lookup.
        agent: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let received = 0;

        res.on('data', (chunk: Buffer) => {
          if (received < MAX_RESPONSE_BYTES) {
            const slice = chunk.subarray(0, MAX_RESPONSE_BYTES - received);
            chunks.push(slice);
            received += slice.length;
          }
        });

        res.on('end', () => {
          finish(() =>
            resolve({
              statusCode: res.statusCode ?? 0,
              responseBody: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });

        res.on('error', (err) => {
          finish(() => reject(err));
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });

    req.on('error', (err) => {
      finish(() => reject(err));
    });

    req.write(opts.body);
    req.end();
  });
}

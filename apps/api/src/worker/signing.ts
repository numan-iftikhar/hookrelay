import { createHmac, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADER = 'x-hookrelay-signature';
export const TIMESTAMP_HEADER = 'x-hookrelay-timestamp';
export const EVENT_ID_HEADER = 'x-hookrelay-event-id';
export const DELIVERY_ID_HEADER = 'x-hookrelay-delivery-id';

export function signWebhookPayload(secret: string, timestamp: number, body: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
}

export function formatSignatureHeader(timestamp: number, signature: string): string {
  return `t=${timestamp},v1=${signature}`;
}

export function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(',')) {
    const [k, v] = part.trim().split('=', 2);
    if (k === 't' && v && /^\d+$/.test(v)) {
      timestamp = Number(v);
    } else if (k === 'v1' && v && /^[0-9a-f]{64}$/i.test(v)) {
      signatures.push(v.toLowerCase());
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

export function verifyWebhookSignature(
  secret: string,
  body: string,
  header: string,
  options: { nowSeconds?: number; maxAgeSeconds?: number } = {},
): boolean {
  const parsed = parseSignatureHeader(header);
  if (!parsed) return false;

  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAge = options.maxAgeSeconds ?? 300;
  if (Math.abs(now - parsed.timestamp) > maxAge) return false;

  const expected = Buffer.from(signWebhookPayload(secret, parsed.timestamp, body), 'hex');
  return parsed.signatures.some((sig) => {
    const actual = Buffer.from(sig, 'hex');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

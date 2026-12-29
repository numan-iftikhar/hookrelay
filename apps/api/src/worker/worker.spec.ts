import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret, generateSecret } from '../endpoints/secret.js';
import { isPublicIp } from '../endpoints/url-safety.js';
import { isPrivateTargetOverrideEnabled, sendWebhookHttp } from './http-client.js';
import { computeBackoffMs } from './retry.js';
import {
  formatSignatureHeader,
  signWebhookPayload,
  verifyWebhookSignature,
} from './signing.js';

describe('worker utilities', () => {
  const originalKey = process.env.SECRET_ENCRYPTION_KEY;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    process.env.SECRET_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  afterAll(() => {
    process.env.SECRET_ENCRYPTION_KEY = originalKey;
    process.env.NODE_ENV = originalNodeEnv;
  });

  it('encrypts and decrypts endpoint secrets round-trip', () => {
    const secret = generateSecret();
    const encrypted = encryptSecret(secret);
    expect(encrypted).not.toBe(secret);
    expect(encrypted.split('.')).toHaveLength(3);
    expect(decryptSecret(encrypted)).toBe(secret);
  });

  it('signs and verifies timestamp.body with HMAC-SHA256 and rejects stale timestamps', () => {
    const secret = generateSecret();
    const body = JSON.stringify({ id: 'evt_1', type: 'order.created', payload: { ok: true } });
    const now = 1_700_000_000;
    const sig = signWebhookPayload(secret, now, body);
    const header = formatSignatureHeader(now, sig);

    expect(verifyWebhookSignature(secret, body, header, { nowSeconds: now + 10 })).toBe(true);
    expect(verifyWebhookSignature(secret, body, header, { nowSeconds: now + 600 })).toBe(false);
    expect(verifyWebhookSignature(secret, `${body}!`, header, { nowSeconds: now + 10 })).toBe(false);
  });

  it('computes exponential backoff with bounded jitter', () => {
    expect(computeBackoffMs(1, { baseMs: 1000, maxMs: 60_000, rng: () => 0 })).toBe(500);
    expect(computeBackoffMs(1, { baseMs: 1000, maxMs: 60_000, rng: () => 1 })).toBe(1000);
    expect(computeBackoffMs(3, { baseMs: 1000, maxMs: 60_000, rng: () => 1 })).toBe(4000);
    expect(computeBackoffMs(10, { baseMs: 1000, maxMs: 5000, rng: () => 1 })).toBe(5000);
  });

  it('blocks private, loopback, link-local, documentation, and IPv4-mapped IPv6 literals', () => {
    for (const ip of [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.1',
      '169.254.169.254',
      '192.0.2.10',
      '198.51.100.1',
      '203.0.113.5',
      '::1',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
    ]) {
      expect(isPublicIp(ip)).toBe(false);
    }
    expect(isPublicIp('8.8.8.8')).toBe(true);
    expect(isPublicIp('2606:4700:4700::1111')).toBe(true);
  });

  it('never enables private target overrides in production', () => {
    process.env.NODE_ENV = 'production';
    expect(isPrivateTargetOverrideEnabled(true)).toBe(false);
  });

  it('rejects private IP literals at connection time without private override', async () => {
    process.env.NODE_ENV = 'test';
    await expect(
      sendWebhookHttp({
        url: 'https://127.0.0.1:9999/hook',
        body: '{}',
        headers: { 'content-type': 'application/json' },
        allowPrivateTargets: false,
      }),
    ).rejects.toThrow(/Blocked non-public IP literal/i);
  });
});

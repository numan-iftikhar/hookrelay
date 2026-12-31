import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';

const inDevContainer = process.cwd().startsWith('/workspace/');
process.env.DATABASE_URL ??= `postgresql://app:app@${inDevContainer ? 'db' : '127.0.0.1'}:5432/hookrelay`;
process.env.REDIS_URL ??= `redis://${inDevContainer ? 'redis' : '127.0.0.1'}:6379`;
process.env.SECRET_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.NODE_ENV = 'test';
// Disable background auto-loops so this suite controls worker/sweeper timing deterministically.
process.env.RUN_WORKER = 'false';
process.env.RUN_SWEEPER = 'false';

interface CapturedRequest {
  headers: http.IncomingHttpHeaders;
  body: string;
}

describe('delivery reliability (e2e)', () => {
  let app: INestApplication<App>;
  let moduleRef: TestingModule;
  let server: http.Server;
  let serverPort: number;
  let handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
  let captured: CapturedRequest[] = [];

  let db: typeof import('../src/db/index.js').db;
  let tenants: typeof import('../src/db/schema.js').tenants;
  let endpoints: typeof import('../src/db/schema.js').endpoints;
  let events: typeof import('../src/db/schema.js').events;
  let deliveries: typeof import('../src/db/schema.js').deliveries;
  let deliveryAttempts: typeof import('../src/db/schema.js').deliveryAttempts;
  let outbox: typeof import('../src/db/schema.js').outbox;
  let hashKey: typeof import('../src/auth/api-key.js').hashKey;
  let encryptSecret: typeof import('../src/endpoints/secret.js').encryptSecret;
  let verifyWebhookSignature: typeof import('../src/worker/signing.js').verifyWebhookSignature;
  let DeliveryWorkerService: typeof import('../src/worker/delivery-worker.service.js').DeliveryWorkerService;
  let DeliverySweeperService: typeof import('../src/worker/delivery-sweeper.service.js').DeliverySweeperService;
  let TenantRateLimiter: typeof import('../src/worker/tenant-rate-limiter.js').TenantRateLimiter;

  let tenantAId: string;
  let tenantBId: string;
  let tenantAKey: string;
  let tenantBKey: string;
  const createdEndpointIds: string[] = [];

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        captured.push({ headers: req.headers, body });
        handler(req, body, res);
      });
    });
    handler = (_req, _body, res) => {
      res.writeHead(200);
      res.end('ok');
    };
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    serverPort = (server.address() as { port: number }).port;

    const [dbMod, schema, auth, secretMod, signingMod, workerMod, sweeperMod, rlMod, appMod] =
      await Promise.all([
        import('../src/db/index.js'),
        import('../src/db/schema.js'),
        import('../src/auth/api-key.js'),
        import('../src/endpoints/secret.js'),
        import('../src/worker/signing.js'),
        import('../src/worker/delivery-worker.service.js'),
        import('../src/worker/delivery-sweeper.service.js'),
        import('../src/worker/tenant-rate-limiter.js'),
        import('../src/app.module.js'),
      ]);

    db = dbMod.db;
    ({ tenants, endpoints, events, deliveries, deliveryAttempts, outbox } = schema);
    hashKey = auth.hashKey;
    encryptSecret = secretMod.encryptSecret;
    verifyWebhookSignature = signingMod.verifyWebhookSignature;
    DeliveryWorkerService = workerMod.DeliveryWorkerService;
    DeliverySweeperService = sweeperMod.DeliverySweeperService;
    TenantRateLimiter = rlMod.TenantRateLimiter;

    moduleRef = await Test.createTestingModule({ imports: [appMod.AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    tenantAKey = `rel_${randomBytes(24).toString('hex')}`;
    tenantBKey = `rel_${randomBytes(24).toString('hex')}`;
    const [a, b] = await db
      .insert(tenants)
      .values([
        { name: 'reliability-tenant-a', apiKeyHash: hashKey(tenantAKey) },
        { name: 'reliability-tenant-b', apiKeyHash: hashKey(tenantBKey) },
      ])
      .returning({ id: tenants.id });
    tenantAId = a.id;
    tenantBId = b.id;
  });

  beforeEach(() => {
    captured = [];
    handler = (_req, _body, res) => {
      res.writeHead(200);
      res.end('ok');
    };
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (app) await app.close();

    if (db) {
      const eventRows = await db
        .select({ id: events.id })
        .from(events)
        .where(inArray(events.tenantId, [tenantAId, tenantBId]));
      const eventIds = eventRows.map((r) => r.id);
      const deliveryRows = eventIds.length
        ? await db.select({ id: deliveries.id }).from(deliveries).where(inArray(deliveries.eventId, eventIds))
        : [];
      const deliveryIds = deliveryRows.map((r) => r.id);

      if (deliveryIds.length) {
        await db.delete(deliveryAttempts).where(inArray(deliveryAttempts.deliveryId, deliveryIds));
        await db.delete(outbox).where(inArray(outbox.deliveryId, deliveryIds));
        await db.delete(deliveries).where(inArray(deliveries.id, deliveryIds));
      }
      if (eventIds.length) await db.delete(events).where(inArray(events.id, eventIds));
      if (createdEndpointIds.length) {
        await db.delete(endpoints).where(inArray(endpoints.id, createdEndpointIds));
      }
      await db.delete(tenants).where(inArray(tenants.id, [tenantAId, tenantBId]));
    }
  });

  async function seedEndpointAndDelivery(opts: {
    tenantId?: string;
    url?: string;
    enabled?: boolean;
    secret?: string;
    idempotencyKey: string;
  }) {
    const secret = opts.secret ?? `whsec_${randomBytes(16).toString('base64url')}`;
    const [endpoint] = await db
      .insert(endpoints)
      .values({
        tenantId: opts.tenantId ?? tenantAId,
        url: opts.url ?? `http://127.0.0.1:${serverPort}/hook`,
        secret: encryptSecret(secret),
        enabled: opts.enabled ?? true,
      })
      .returning({ id: endpoints.id });
    createdEndpointIds.push(endpoint.id);

    const [event] = await db
      .insert(events)
      .values({
        tenantId: opts.tenantId ?? tenantAId,
        type: 'invoice.paid',
        payload: { amount: 4200 },
        idempotencyKey: opts.idempotencyKey,
      })
      .returning({ id: events.id });

    const [delivery] = await db
      .insert(deliveries)
      .values({ eventId: event.id, endpointId: endpoint.id })
      .returning({ id: deliveries.id });

    return { endpoint, event, delivery, secret };
  }

  it('delivers signed webhook to local receiver with test-only override and records attempt', async () => {
    const { event, delivery, secret } = await seedEndpointAndDelivery({
      idempotencyKey: 'rel-sign-ok',
    });
    const worker = moduleRef.get(DeliveryWorkerService);
    const outcome = await worker.processDelivery(delivery.id, { allowPrivateTargets: true });

    expect(outcome).toEqual({ status: 'delivered', responseCode: 200 });
    expect(captured).toHaveLength(1);
    const sig = String(captured[0].headers['x-hookrelay-signature'] ?? '');
    expect(verifyWebhookSignature(secret, captured[0].body, sig)).toBe(true);
    expect(captured[0].headers['x-hookrelay-event-id']).toBe(event.id);
    expect(captured[0].headers['x-hookrelay-delivery-id']).toBe(delivery.id);

    const detail = await request(app.getHttpServer())
      .get(`/deliveries/${delivery.id}`)
      .set('Authorization', `Bearer ${tenantAKey}`)
      .expect(200);
    expect(detail.body.status).toBe('delivered');
    expect(detail.body.attempts).toHaveLength(1);
    expect(detail.body.attempts[0].responseCode).toBe(200);
  });

  it('skips disabled endpoints without sending HTTP traffic', async () => {
    const { delivery } = await seedEndpointAndDelivery({
      enabled: false,
      idempotencyKey: 'rel-disabled',
    });
    const worker = moduleRef.get(DeliveryWorkerService);
    const outcome = await worker.processDelivery(delivery.id, { allowPrivateTargets: true });

    expect(outcome).toEqual({ status: 'skipped', reason: 'endpoint_disabled' });
    expect(captured).toHaveLength(0);
  });

  it('does not follow redirects and enforces timeouts', async () => {
    handler = (_req, _body, res) => {
      res.writeHead(302, { Location: `http://127.0.0.1:${serverPort}/redirected` });
      res.end();
    };
    const redirectCase = await seedEndpointAndDelivery({ idempotencyKey: 'rel-redirect' });
    const worker = moduleRef.get(DeliveryWorkerService);
    const redirectOutcome = await worker.processDelivery(redirectCase.delivery.id, {
      allowPrivateTargets: true,
      maxAttempts: 2,
    });
    expect(redirectOutcome.status).toBe('retrying');
    expect(captured).toHaveLength(1);

    handler = (_req, _body, res) => {
      setTimeout(() => {
        res.writeHead(200);
        res.end('too late');
      }, 500);
    };
    const timeoutCase = await seedEndpointAndDelivery({ idempotencyKey: 'rel-timeout' });
    const timeoutOutcome = await worker.processDelivery(timeoutCase.delivery.id, {
      allowPrivateTargets: true,
      timeoutMs: 100,
      maxAttempts: 2,
    });
    expect(timeoutOutcome.status).toBe('retrying');
    if (timeoutOutcome.status === 'retrying') {
      expect(timeoutOutcome.error).toMatch(/timed out/i);
    }
  });

  it('moves exhausted deliveries to dead-letter and replays them scoped by tenant', async () => {
    handler = (_req, _body, res) => {
      res.writeHead(500);
      res.end('boom');
    };
    const { delivery } = await seedEndpointAndDelivery({ idempotencyKey: 'rel-dlq-replay' });
    const worker = moduleRef.get(DeliveryWorkerService);

    const first = await worker.processDelivery(delivery.id, {
      allowPrivateTargets: true,
      maxAttempts: 2,
    });
    expect(first.status).toBe('retrying');

    const second = await worker.processDelivery(delivery.id, {
      allowPrivateTargets: true,
      maxAttempts: 2,
    });
    expect(second.status).toBe('dead');

    // Cross-tenant replay must be rejected.
    await request(app.getHttpServer())
      .post(`/deliveries/${delivery.id}/replay`)
      .set('Authorization', `Bearer ${tenantBKey}`)
      .expect(404);

    // Replay resets delivery to pending and inserts a fresh outbox row.
    const replay = await request(app.getHttpServer())
      .post(`/deliveries/${delivery.id}/replay`)
      .set('Authorization', `Bearer ${tenantAKey}`)
      .expect(202);
    expect(replay.body.status).toBe('pending');
    expect(replay.body.outboxId).toBeTruthy();

    const rows = await db
      .select({ id: outbox.id, status: outbox.status })
      .from(outbox)
      .where(eq(outbox.deliveryId, delivery.id));
    expect(rows.some((r) => r.id === replay.body.outboxId && r.status === 'pending')).toBe(true);
  });

  it('re-queues stuck pending deliveries via sweeper using a fresh outbox row', async () => {
    const { delivery } = await seedEndpointAndDelivery({ idempotencyKey: 'rel-sweep-stuck' });
    await db
      .update(deliveries)
      .set({ createdAt: new Date(Date.now() - 120_000) })
      .where(eq(deliveries.id, delivery.id));

    const sweeper = moduleRef.get(DeliverySweeperService);
    const swept = await sweeper.sweepOnce({ stuckPendingMs: 60_000 });
    expect(swept).toBeGreaterThanOrEqual(1);

    const outboxRows = await db
      .select({ id: outbox.id, status: outbox.status })
      .from(outbox)
      .where(eq(outbox.deliveryId, delivery.id));
    expect(outboxRows.some((r) => r.status === 'pending')).toBe(true);
  });

  it('enforces per-tenant rate limits independently across tenants', async () => {
    const rl = moduleRef.get(TenantRateLimiter);
    const scope = 'delivery';
    const tenant1 = `noisy-${randomBytes(6).toString('hex')}`;
    const tenant2 = `quiet-${randomBytes(6).toString('hex')}`;

    const r1 = await rl.consume(tenant1, scope, { limit: 1, windowMs: 2000 });
    const r2 = await rl.consume(tenant1, scope, { limit: 1, windowMs: 2000 });
    const rOther = await rl.consume(tenant2, scope, { limit: 1, windowMs: 2000 });

    expect(r1.allowed).toBe(true);
    expect(r2.allowed).toBe(false);
    expect(rOther.allowed).toBe(true);
  });

  it('exposes health probes and Prometheus metrics', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
    await request(app.getHttpServer()).get('/health/ready').expect(200);
    const metricsRes = await request(app.getHttpServer()).get('/metrics').expect(200);
    expect(metricsRes.text).toContain('hookrelay_http_requests_total');
    expect(metricsRes.text).toContain('hookrelay_outbox_pending');
  });
});

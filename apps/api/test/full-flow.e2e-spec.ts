import http from 'node:http';
import { randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { eq, inArray } from 'drizzle-orm';
import request from 'supertest';
import type { App } from 'supertest/types.js';

// This suite runs a real queue consumer. Use a dedicated database and Redis instance.
const enabled = process.env.FULL_FLOW_E2E === 'true';
describe.skipIf(!enabled)('automatic delivery flow (e2e)', () => {
  let app: INestApplication<App>;
  let server: http.Server;
  let apiKey: string;
  let tenantId: string;
  let db: typeof import('../src/db/index.js').db;
  let schema: typeof import('../src/db/schema.js');
  let receiverStatus = 500;
  let received: { id: string; signature: string; body: string }[] = [];
  const secret = `whsec_${randomBytes(24).toString('base64url')}`;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL || !process.env.REDIS_URL) throw new Error('Dedicated DATABASE_URL and REDIS_URL are required');
    process.env.NODE_ENV = 'test';
    process.env.SECRET_ENCRYPTION_KEY = randomBytes(32).toString('base64');
    process.env.ALLOW_PRIVATE_TARGETS_FOR_TEST = 'true';
    process.env.RUN_WORKER = 'true';
    process.env.RUN_SWEEPER = 'false';
    process.env.DELIVERY_MAX_ATTEMPTS = '2';
    process.env.DELIVERY_RETRY_BASE_MS = '500';
    server = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received.push({ id: String(req.headers['x-hookrelay-event-id']), signature: String(req.headers['x-hookrelay-signature']), body: Buffer.concat(chunks).toString() });
        res.writeHead(receiverStatus).end();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const [dbModule, schemaModule, secretModule, appModule] = await Promise.all([
      import('../src/db/index.js'), import('../src/db/schema.js'),
      import('../src/endpoints/secret.js'), import('../src/app.module.js'),
    ]);
    db = dbModule.db;
    schema = schemaModule;
    const moduleRef = await Test.createTestingModule({ imports: [appModule.AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const tenant = await request(app.getHttpServer()).post('/tenants').send({ name: 'full-flow-e2e' }).expect(201);
    apiKey = tenant.body.apiKey;
    tenantId = tenant.body.id;
    await db.insert(schema.endpoints).values({ tenantId, url: `http://127.0.0.1:${(server.address() as { port: number }).port}/hook`, secret: secretModule.encryptSecret(secret) });
  }, 20_000);

  afterAll(async () => {
    if (app) await app.close();
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (!db || !tenantId) return;
    const eventRows = await db.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.tenantId, tenantId));
    const eventIds = eventRows.map((row) => row.id);
    if (eventIds.length) {
      const rows = await db.select({ id: schema.deliveries.id }).from(schema.deliveries).where(inArray(schema.deliveries.eventId, eventIds));
      const ids = rows.map((row) => row.id);
      if (ids.length) {
        await db.delete(schema.deliveryAttempts).where(inArray(schema.deliveryAttempts.deliveryId, ids));
        await db.delete(schema.outbox).where(inArray(schema.outbox.deliveryId, ids));
        await db.delete(schema.deliveries).where(inArray(schema.deliveries.id, ids));
      }
      await db.delete(schema.events).where(inArray(schema.events.id, eventIds));
    }
    await db.delete(schema.endpoints).where(eq(schema.endpoints.tenantId, tenantId));
    await db.delete(schema.tenants).where(eq(schema.tenants.id, tenantId));
  });

  async function sendEvent(key: string) {
    const event = await request(app.getHttpServer()).post('/events').set('Authorization', `Bearer ${apiKey}`).set('Idempotency-Key', key).send({ type: 'order.created', payload: { orderId: key } }).expect(202);
    const detail = await request(app.getHttpServer()).get(`/events/${event.body.id}`).set('Authorization', `Bearer ${apiKey}`).expect(200);
    expect(detail.body.deliveries).toHaveLength(1);
    return { eventId: event.body.id as string, deliveryId: detail.body.deliveries[0].id as string };
  }

  async function waitFor(deliveryId: string, predicate: (detail: any) => boolean) {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const detail = await request(app.getHttpServer()).get(`/deliveries/${deliveryId}`).set('Authorization', `Bearer ${apiKey}`).expect(200);
      if (predicate(detail.body)) return detail.body;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Timed out waiting for delivery state');
  }

  it('automatically retries a failed receiver and delivers a signed event', async () => {
    receiverStatus = 500;
    received = [];
    const { eventId, deliveryId } = await sendEvent('automatic-retry');
    const failed = await waitFor(deliveryId, (detail) => detail.status === 'failed' && detail.attempts.length === 1);
    expect(failed.attempts[0].responseCode).toBe(500);
    expect(failed.nextAttemptAt).toBeTruthy();
    receiverStatus = 200;
    const delivered = await waitFor(deliveryId, (detail) => detail.status === 'delivered');
    expect(delivered.attempts.map((attempt: { responseCode: number }) => attempt.responseCode)).toEqual([500, 200]);
    expect(received.map((item) => item.id)).toEqual([eventId, eventId]);
    const { verifyWebhookSignature } = await import('../src/worker/signing.js');
    expect(received.every((item) => verifyWebhookSignature(secret, item.body, item.signature))).toBe(true);
  }, 20_000);

  it('replays a dead delivery through the outbox and delivers it', async () => {
    receiverStatus = 500;
    received = [];
    const { eventId, deliveryId } = await sendEvent('dead-replay');
    const dead = await waitFor(deliveryId, (detail) => detail.status === 'dead');
    expect(dead.attempts.map((attempt: { responseCode: number }) => attempt.responseCode)).toEqual([500, 500]);
    receiverStatus = 200;
    await request(app.getHttpServer()).post(`/deliveries/${deliveryId}/replay`).set('Authorization', `Bearer ${apiKey}`).expect(202);
    const delivered = await waitFor(deliveryId, (detail) => detail.status === 'delivered');
    expect(delivered.attempts.map((attempt: { responseCode: number }) => attempt.responseCode)).toEqual([500, 500, 200]);
    expect(received.map((item) => item.id)).toEqual([eventId, eventId, eventId]);
  }, 20_000);
});

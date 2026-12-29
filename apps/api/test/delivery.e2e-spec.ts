import { Test, type TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { randomBytes } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { Redis } from 'ioredis';

const inDevContainer = process.cwd().startsWith('/workspace/');
process.env.DATABASE_URL ??= `postgresql://app:app@${inDevContainer ? 'db' : '127.0.0.1'}:5432/hookrelay`;
process.env.REDIS_URL ??= `redis://${inDevContainer ? 'redis' : '127.0.0.1'}:6379`;
process.env.SECRET_ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
process.env.RUN_WORKER = 'false';
process.env.RUN_SWEEPER = 'false';

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('delivery foundation (e2e)', () => {
  let app: INestApplication<App>;
  let moduleRef: TestingModule;
  let db: typeof import('../src/db/index.js').db;
  let tenants: typeof import('../src/db/schema.js').tenants;
  let endpoints: typeof import('../src/db/schema.js').endpoints;
  let events: typeof import('../src/db/schema.js').events;
  let deliveries: typeof import('../src/db/schema.js').deliveries;
  let outbox: typeof import('../src/db/schema.js').outbox;
  let hashKey: typeof import('../src/auth/api-key.js').hashKey;
  let OutboxRelayService: typeof import('../src/relay/outbox-relay.service.js').OutboxRelayService;
  let tenantAId: string;
  let tenantBId: string;
  let tenantAKey: string;
  let tenantBKey: string;
  let endpointAId: string;

  beforeAll(async () => {
    const [dbModule, schema, auth, relayModule, appModule] = await Promise.all([
      import('../src/db/index.js'),
      import('../src/db/schema.js'),
      import('../src/auth/api-key.js'),
      import('../src/relay/outbox-relay.service.js'),
      import('../src/app.module.js'),
    ]);
    db = dbModule.db;
    ({ tenants, endpoints, events, deliveries, outbox } = schema);
    hashKey = auth.hashKey;
    OutboxRelayService = relayModule.OutboxRelayService;

    moduleRef = await Test.createTestingModule({ imports: [appModule.AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();

    tenantAKey = `e2e_${randomBytes(32).toString('hex')}`;
    tenantBKey = `e2e_${randomBytes(32).toString('hex')}`;
    const [tenantA, tenantB] = await db.insert(tenants).values([
      { name: 'task1-tenant-a', apiKeyHash: hashKey(tenantAKey) },
      { name: 'task1-tenant-b', apiKeyHash: hashKey(tenantBKey) },
    ]).returning({ id: tenants.id });
    tenantAId = tenantA.id;
    tenantBId = tenantB.id;
    const [endpoint] = await db.insert(endpoints).values({
      tenantId: tenantAId,
      url: 'https://receiver.example.test/hook',
      secret: 'test-ciphertext',
    }).returning({ id: endpoints.id });
    endpointAId = endpoint.id;
  });

  afterAll(async () => {
    if (moduleRef) {
      const relay = moduleRef.get(OutboxRelayService) as unknown as {
        queue: { getJob(id: string): Promise<{ remove(): Promise<void> } | undefined> };
      };
      const eventRows = await db.select({ id: events.id }).from(events)
        .where(inArray(events.tenantId, [tenantAId, tenantBId]));
      const eventIds = eventRows.map(({ id }) => id);
      const deliveryRows = eventIds.length
        ? await db.select({ id: deliveries.id }).from(deliveries).where(inArray(deliveries.eventId, eventIds))
        : [];
      for (const { id } of deliveryRows) {
        const job = await relay.queue.getJob(id);
        if (job) await job.remove();
      }
      await app.close();
      expect((relay as unknown as { connection: Redis }).connection.status).toBe('end');

      const deliveryIds = deliveryRows.map(({ id }) => id);
      if (deliveryIds.length) await db.delete(outbox).where(inArray(outbox.deliveryId, deliveryIds));
      if (eventIds.length) await db.delete(deliveries).where(inArray(deliveries.eventId, eventIds));
      if (eventIds.length) await db.delete(events).where(inArray(events.id, eventIds));
      await db.delete(endpoints).where(eq(endpoints.tenantId, tenantAId));
      await db.delete(tenants).where(inArray(tenants.id, [tenantAId, tenantBId]));
    }
  });

  it('keeps endpoint reads and mutations tenant scoped', async () => {
    await request(app.getHttpServer())
      .get(`/endpoints/${endpointAId}`)
      .set('Authorization', `Bearer ${tenantBKey}`)
      .expect(404);

    await request(app.getHttpServer())
      .patch(`/endpoints/${endpointAId}`)
      .set('Authorization', `Bearer ${tenantBKey}`)
      .send({ enabled: false })
      .expect(404);

    await request(app.getHttpServer())
      .delete(`/endpoints/${endpointAId}`)
      .set('Authorization', `Bearer ${tenantBKey}`)
      .expect(404);

    const response = await request(app.getHttpServer())
      .get('/endpoints')
      .set('Authorization', `Bearer ${tenantBKey}`)
      .expect(200);
    expect(response.body).toEqual([]);
  });

  it('rejects a private literal IP endpoint URL', async () => {
    await request(app.getHttpServer())
      .post('/endpoints')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .send({ url: 'https://127.0.0.1' })
      .expect(400);
  });

  it('creates, updates and soft-disables an endpoint without exposing its stored secret', async () => {
    const created = await request(app.getHttpServer())
      .post('/endpoints')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .send({ url: 'https://8.8.8.8/hook' })
      .expect(201);
    expect(created.body.secret).toMatch(/^whsec_/);
    const [stored] = await db.select({ secret: endpoints.secret }).from(endpoints)
      .where(eq(endpoints.id, created.body.id));
    expect(stored.secret).not.toBe(created.body.secret);
    expect(stored.secret.split('.')).toHaveLength(3);

    const updated = await request(app.getHttpServer())
      .patch(`/endpoints/${created.body.id}`)
      .set('Authorization', `Bearer ${tenantAKey}`)
      .send({ url: 'https://8.8.4.4/hook', enabled: false })
      .expect(200);
    expect(updated.body).toEqual({ id: created.body.id, url: 'https://8.8.4.4/hook', enabled: false });

    const fetched = await request(app.getHttpServer())
      .get(`/endpoints/${created.body.id}`)
      .set('Authorization', `Bearer ${tenantAKey}`)
      .expect(200);
    expect(fetched.body).not.toHaveProperty('secret');

    await request(app.getHttpServer())
      .delete(`/endpoints/${created.body.id}`)
      .set('Authorization', `Bearer ${tenantAKey}`)
      .expect(204);
    const [disabled] = await db.select({ id: endpoints.id, enabled: endpoints.enabled }).from(endpoints)
      .where(eq(endpoints.id, created.body.id));
    expect(disabled).toEqual({ id: created.body.id, enabled: false });
  });

  it('returns the original event for an idempotent retry and conflicts on a changed body', async () => {
    const body = { type: 'order.created', payload: { orderId: 1 } };
    const first = await request(app.getHttpServer())
      .post('/events')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .set('Idempotency-Key', 'task1-idempotency')
      .send(body)
      .expect(202);
    const retry = await request(app.getHttpServer())
      .post('/events')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .set('Idempotency-Key', 'task1-idempotency')
      .send(body)
      .expect(202);
    expect(retry.body.id).toBe(first.body.id);

    await request(app.getHttpServer())
      .post('/events')
      .set('Authorization', `Bearer ${tenantAKey}`)
      .set('Idempotency-Key', 'task1-idempotency')
      .send({ type: 'order.created', payload: { orderId: 2 } })
      .expect(409);

    const matchingEvents = await db.select({ id: events.id }).from(events)
      .where(and(eq(events.tenantId, tenantAId), eq(events.idempotencyKey, 'task1-idempotency')));
    expect(matchingEvents).toHaveLength(1);
    const matchingDeliveries = await db.select({ id: deliveries.id }).from(deliveries)
      .where(eq(deliveries.eventId, first.body.id));
    expect(matchingDeliveries).toHaveLength(1);
    const matchingOutbox = await db.select({ id: outbox.id }).from(outbox)
      .where(eq(outbox.deliveryId, matchingDeliveries[0].id));
    expect(matchingOutbox).toHaveLength(1);
  });

  it('leaves an outbox row pending during a Redis disconnect and relays it after reconnect', async () => {
    const relay = moduleRef.get(OutboxRelayService) as unknown as { connection: Redis };
    relay.connection.disconnect();
    try {
      const accepted = await request(app.getHttpServer())
        .post('/events')
        .set('Authorization', `Bearer ${tenantAKey}`)
        .set('Idempotency-Key', 'task1-redis-outage')
        .send({ type: 'order.created', payload: { orderId: 3 } })
        .expect(202);

      await delay(750);
      const [delivery] = await db.select({ id: deliveries.id }).from(deliveries)
        .where(eq(deliveries.eventId, accepted.body.id));
      const [pending] = await db.select({ status: outbox.status }).from(outbox)
        .where(eq(outbox.deliveryId, delivery.id));
      expect(pending.status).toBe('pending');

      await relay.connection.connect();
      await relay.connection.ping();

      const deadline = Date.now() + 10_000;
      let status = pending.status;
      while (status !== 'sent' && Date.now() < deadline) {
        await delay(100);
        const [row] = await db.select({ status: outbox.status }).from(outbox)
          .where(eq(outbox.deliveryId, delivery.id));
        status = row?.status ?? status;
      }
      expect(status).toBe('sent');
    } finally {
      if (relay.connection.status === 'end') {
        await relay.connection.connect();
      }
    }
  });
});

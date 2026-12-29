import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { isDeepStrictEqual } from 'node:util';
import { db } from '../db/index.js';
import { deliveries, endpoints, events, outbox } from '../db/schema.js';
import { MetricsService } from '../observability/metrics.service.js';
import { CreateEventDto } from './event.dto.js';

function validateEvent(dto: CreateEventDto): asserts dto is CreateEventDto {
  if (!dto || typeof dto !== 'object' || Array.isArray(dto)) {
    throw new BadRequestException('request body must be an object');
  }
  if (typeof dto.type !== 'string' || dto.type.trim().length === 0 || dto.type.length > 100) {
    throw new BadRequestException('type must be a non-empty string up to 100 characters');
  }
  if (!dto.payload || typeof dto.payload !== 'object' || Array.isArray(dto.payload)) {
    throw new BadRequestException('payload must be a JSON object');
  }
}

@Injectable()
export class EventsService {
  constructor(private readonly metrics: MetricsService) {}

  async ingest(tenantId: string, idempotencyKey: string, dto: CreateEventDto) {
    validateEvent(dto);

    return db.transaction(async (tx) => {
      const [event] = await tx
        .insert(events)
        .values({ tenantId, idempotencyKey, type: dto.type, payload: dto.payload })
        .onConflictDoNothing({ target: [events.tenantId, events.idempotencyKey] })
        .returning({ id: events.id });

      if (!event) {
        const [existing] = await tx
          .select({ id: events.id, type: events.type, payload: events.payload })
          .from(events)
          .where(and(eq(events.tenantId, tenantId), eq(events.idempotencyKey, idempotencyKey)));
        if (!existing) throw new ConflictException('Idempotency key conflict; retry the request');
        if (existing.type !== dto.type || !isDeepStrictEqual(existing.payload, dto.payload)) {
          throw new ConflictException('Idempotency key reused with a different body');
        }
        this.metrics.inc('hookrelay_events_deduplicated_total');
        return { id: existing.id };
      }

      const targets = await tx
        .select({ id: endpoints.id })
        .from(endpoints)
        .where(and(eq(endpoints.tenantId, tenantId), eq(endpoints.enabled, true)));

      if (targets.length > 0) {
        const created = await tx
          .insert(deliveries)
          .values(targets.map(({ id }) => ({ eventId: event.id, endpointId: id })))
          .returning({ id: deliveries.id });
        await tx.insert(outbox).values(created.map(({ id }) => ({ deliveryId: id })));
      }

      this.metrics.inc('hookrelay_events_accepted_total');
      return { id: event.id };
    });
  }

  list(tenantId: string, options: { type?: string; limit?: number; offset?: number } = {}) {
    const conditions = [eq(events.tenantId, tenantId)];
    if (options.type) conditions.push(eq(events.type, options.type));

    const limit = Math.min(100, Math.max(1, Number(options.limit ?? 50) || 50));
    const offset = Math.max(0, Number(options.offset ?? 0) || 0);

    return db
      .select({
        id: events.id,
        type: events.type,
        idempotencyKey: events.idempotencyKey,
        payload: events.payload,
        createdAt: events.createdAt,
      })
      .from(events)
      .where(and(...conditions))
      .orderBy(desc(events.createdAt))
      .limit(limit)
      .offset(offset);
  }

  async get(tenantId: string, id: string) {
    const [event] = await db
      .select({
        id: events.id,
        type: events.type,
        idempotencyKey: events.idempotencyKey,
        payload: events.payload,
        createdAt: events.createdAt,
      })
      .from(events)
      .where(and(eq(events.id, id), eq(events.tenantId, tenantId)));

    if (!event) throw new NotFoundException();

    const eventDeliveries = await db
      .select({
        id: deliveries.id,
        endpointId: deliveries.endpointId,
        endpointUrl: endpoints.url,
        status: deliveries.status,
        nextAttemptAt: deliveries.nextAttemptAt,
        createdAt: deliveries.createdAt,
      })
      .from(deliveries)
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(eq(deliveries.eventId, event.id));

    return { ...event, deliveries: eventDeliveries };
  }
}

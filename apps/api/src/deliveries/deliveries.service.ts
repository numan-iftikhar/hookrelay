import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { and, asc, desc, eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { deliveries, deliveryAttempts, endpoints, events, outbox } from '../db/schema.js';
import { MetricsService } from '../observability/metrics.service.js';

export type DeliveryStatus = 'pending' | 'delivered' | 'failed' | 'dead';

const VALID_STATUSES = new Set<DeliveryStatus>(['pending', 'delivered', 'failed', 'dead']);

export interface ListDeliveriesQuery {
  status?: string;
  eventId?: string;
  endpointId?: string;
  limit?: number;
  offset?: number;
}

@Injectable()
export class DeliveriesService {
  constructor(private readonly metrics: MetricsService) {}

  async list(tenantId: string, query: ListDeliveriesQuery = {}) {
    const conditions = [eq(events.tenantId, tenantId)];

    if (query.status) {
      if (!VALID_STATUSES.has(query.status as DeliveryStatus)) {
        throw new BadRequestException('Invalid status filter');
      }
      conditions.push(eq(deliveries.status, query.status as DeliveryStatus));
    }
    if (query.eventId) conditions.push(eq(deliveries.eventId, query.eventId));
    if (query.endpointId) conditions.push(eq(deliveries.endpointId, query.endpointId));

    const limit = Math.min(100, Math.max(1, Number(query.limit ?? 50) || 50));
    const offset = Math.max(0, Number(query.offset ?? 0) || 0);

    return db
      .select({
        id: deliveries.id,
        eventId: deliveries.eventId,
        eventType: events.type,
        endpointId: deliveries.endpointId,
        endpointUrl: endpoints.url,
        endpointEnabled: endpoints.enabled,
        status: deliveries.status,
        nextAttemptAt: deliveries.nextAttemptAt,
        createdAt: deliveries.createdAt,
      })
      .from(deliveries)
      .innerJoin(events, eq(deliveries.eventId, events.id))
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(and(...conditions))
      .orderBy(desc(deliveries.createdAt))
      .limit(limit)
      .offset(offset);
  }

  async get(tenantId: string, id: string) {
    const [delivery] = await db
      .select({
        id: deliveries.id,
        eventId: deliveries.eventId,
        eventType: events.type,
        eventPayload: events.payload,
        endpointId: deliveries.endpointId,
        endpointUrl: endpoints.url,
        endpointEnabled: endpoints.enabled,
        status: deliveries.status,
        nextAttemptAt: deliveries.nextAttemptAt,
        createdAt: deliveries.createdAt,
      })
      .from(deliveries)
      .innerJoin(events, eq(deliveries.eventId, events.id))
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(and(eq(deliveries.id, id), eq(events.tenantId, tenantId)));

    if (!delivery) throw new NotFoundException();

    const attempts = await db
      .select({
        id: deliveryAttempts.id,
        responseCode: deliveryAttempts.responseCode,
        error: deliveryAttempts.error,
        durationMs: deliveryAttempts.durationMs,
        createdAt: deliveryAttempts.createdAt,
      })
      .from(deliveryAttempts)
      .where(eq(deliveryAttempts.deliveryId, delivery.id))
      .orderBy(asc(deliveryAttempts.createdAt));

    return { ...delivery, attempts };
  }

  async replay(tenantId: string, id: string) {
    return db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: deliveries.id,
          status: deliveries.status,
          endpointEnabled: endpoints.enabled,
        })
        .from(deliveries)
        .innerJoin(events, eq(deliveries.eventId, events.id))
        .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
        .where(and(eq(deliveries.id, id), eq(events.tenantId, tenantId)));

      if (!existing) throw new NotFoundException();
      if (!existing.endpointEnabled) {
        throw new ConflictException('Cannot replay delivery for a disabled endpoint');
      }
      if (existing.status !== 'dead' && existing.status !== 'failed') {
        throw new ConflictException(`Cannot replay delivery in status '${existing.status}'`);
      }

      const [updated] = await tx
        .update(deliveries)
        .set({ status: 'pending', nextAttemptAt: null })
        .where(eq(deliveries.id, existing.id))
        .returning({
          id: deliveries.id,
          status: deliveries.status,
          nextAttemptAt: deliveries.nextAttemptAt,
        });

      // Insert a fresh outbox row so the relay enqueues a new BullMQ job ID (outbox.id).
      const [outboxRow] = await tx
        .insert(outbox)
        .values({ deliveryId: existing.id })
        .returning({ id: outbox.id });

      this.metrics.inc('hookrelay_deliveries_replayed_total');
      return { ...updated, outboxId: outboxRow.id };
    });
  }
}

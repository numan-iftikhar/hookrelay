import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';

const id = () => uuid().primaryKey().default(sql`uuidv7()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

export const tenants = pgTable('tenants', {
  id: id(),
  name: text('name').notNull(),
  apiKeyHash: text('api_key_hash').notNull().unique(),
  createdAt: createdAt(),
});

export const endpoints = pgTable('endpoints', {
  id: id(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  url: text('url').notNull(),
  secret: text('secret').notNull(),
  enabled: boolean('enabled').notNull().default(true),
  createdAt: createdAt(),
}, (t) => [index('endpoints_tenant_idx').on(t.tenantId)]);

export const events = pgTable('events', {
  id: id(),
  tenantId: uuid('tenant_id').notNull().references(() => tenants.id),
  type: text('type').notNull(),
  payload: jsonb('payload').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: createdAt(),
}, (t) => [unique('events_tenant_key_uq').on(t.tenantId, t.idempotencyKey)]);

export const deliveries = pgTable('deliveries', {
  id: id(),
  eventId: uuid('event_id').notNull().references(() => events.id),
  endpointId: uuid('endpoint_id').notNull().references(() => endpoints.id),
  status: text('status', { enum: ['pending', 'delivered', 'failed', 'dead'] }).notNull().default('pending'),
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  createdAt: createdAt(),
}, (t) => [unique('deliveries_event_endpoint_uq').on(t.eventId, t.endpointId)]);

export const outbox = pgTable('outbox', {
  id: id(),
  deliveryId: uuid('delivery_id').notNull().references(() => deliveries.id),
  status: text('status', { enum: ['pending', 'sent'] }).notNull().default('pending'),
  createdAt: createdAt(),
}, (t) => [index('outbox_pending_idx').on(t.createdAt).where(sql`${t.status} = 'pending'`)]);

export const deliveryAttempts = pgTable('delivery_attempts', {
  id: id(),
  deliveryId: uuid('delivery_id').notNull().references(() => deliveries.id),
  responseCode: integer('response_code'),
  error: text('error'),
  durationMs: integer('duration_ms').notNull(),
  createdAt: createdAt(),
}, (t) => [index('attempts_delivery_idx').on(t.deliveryId)]);

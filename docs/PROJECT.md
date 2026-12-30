# Hookrelay (working name)

A multi-tenant webhook delivery platform: apps send us events, we deliver them to their customers' URLs reliably.

## Goals
- No accepted event is lost.
- Failed deliveries are retried and visible.
- One tenant can never read another tenant's data.

## Non-goals (v1)
Billing, custom payload transformations, multi-region, exactly-once delivery.

## Users and core flows
1. Tenant signs up and gets an API key.
2. Tenant registers an endpoint URL and gets a signing secret.
3. Tenant's app sends an event with an idempotency key, API replies `202`.
4. Worker signs and delivers it.
5. Tenant views attempts in the dashboard and replays failures.

## Architecture
    Client -> API -> Postgres (event + outbox, one transaction)
    Relay  -> Redis queue
    Worker -> Customer URL -> delivery_attempts
    Dashboard (Next.js) -> API

Stack: NestJS, Next.js, PostgreSQL, Drizzle, Redis + BullMQ, Dev Containers.

## Data model
| Table | Key fields |
|---|---|
| tenants | id, name, api_key_hash |
| endpoints | id, tenant_id, url, secret (encrypted), enabled |
| events | id, tenant_id, type, payload, idempotency_key |
| deliveries | id, event_id, endpoint_id, status, next_attempt_at |
| outbox | id, delivery_id, status |
| delivery_attempts | id, delivery_id, response_code, error, duration_ms, created_at |

`events` has a unique constraint on `(tenant_id, idempotency_key)`.

## Decisions
| Decision | Why |
|---|---|
| Transactional outbox | Avoids the DB/Redis dual-write problem |
| At-least-once delivery | Consumers deduplicate using event ID |
| Idempotency key unique per tenant | Two tenants may use the same key |
| HMAC signature with timestamp | Verifies sender, limits replay attacks |
| Block private/internal URLs | Prevents SSRF |

## Progress
### M1: Foundation
- [x] Dev Container
- [x] Monorepo scaffold (API, web)
- [x] Database schema and migrations
- [x] Tenant API keys

### M2: Delivery
- [x] Endpoints CRUD
- [x] Event ingestion with idempotency
- [x] Outbox relay
- [ ] Worker with signing and timeouts

### M3: Reliability
- [ ] Exponential backoff with jitter
- [ ] Dead-letter and replay
- [ ] Per-tenant rate limiting
- [ ] Integration tests

### M4: Production
- [ ] Dashboard and auth
- [ ] CI/CD and deployment
- [ ] Logs, metrics, tracing
- [ ] Load test results in README

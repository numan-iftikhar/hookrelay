# Hookrelay

Multi-tenant webhook delivery platform: applications send events, and Hookrelay delivers them reliably to their customers' HTTPS endpoints.

## Demo

[Watch the Hookrelay demo on Google Drive](https://drive.google.com/file/d/12L6fLKkFIiT3GWM1--WQZZCjaiJxGHrC/view?usp=drive_link).

## Features

- Tenant accounts, API key authentication, and tenant-scoped data access.
- HTTPS endpoint registration, event ingestion, delivery history, and manual replay.
- Automatic retries, recovery of overdue deliveries, and per-tenant rate limiting.
- A dashboard for managing endpoints and inspecting events and delivery attempts.
- Signed webhook requests, encrypted endpoint secrets, and destination validation.
- Health checks, structured logs, metrics, and an AWS release workflow.

## Architecture

![Hookrelay architecture showing the API, PostgreSQL, Redis queue, worker, sweeper, and customer endpoint](docs/images/architecture.svg)

1. A client sends an event to the NestJS API. The API writes the event, a delivery for each enabled endpoint, and corresponding outbox records in a single PostgreSQL transaction.
2. The outbox relay reads committed records and enqueues delivery jobs in the Redis-backed BullMQ `deliveries` queue. The outbox ID is used as the job ID.
3. The worker signs and sends each webhook over HTTPS, records its attempts and status in PostgreSQL, and schedules retries when needed.
4. The sweeper finds stuck or overdue deliveries and creates new outbox records so they can be queued again. Failed or dead deliveries can also be replayed through the API.
5. The Next.js dashboard uses an HttpOnly session cookie and server-side proxy to call the API. Tenant API requests are authenticated with bearer API keys.

PostgreSQL holds the durable delivery state. Redis schedules work. Delivery is at least once, so receivers should deduplicate using the event ID. An event accepted when no endpoints are enabled has no deliveries.

### Delivery trade-offs

**Why an outbox?** PostgreSQL and Redis cannot be committed together in the event request. A direct database write followed by a queue write could leave an accepted event without a job if the queue write fails. Hookrelay instead commits the event, deliveries and outbox rows in one PostgreSQL transaction. The relay queues committed outbox rows later; if Redis is unavailable, the pending rows can be relayed after it recovers. This adds database writes and relay latency, and the relay and sweeper need to remain operational.

**Why at least once?** If a receiver processes a webhook but the response is lost, Hookrelay cannot tell whether the receiver applied it. Retrying favors recovery but can send the same event again. Receivers should store `X-Hookrelay-Event-Id` in the appropriate receiver or tenant scope and make deduplication atomic with their business change where possible. Ingestion idempotency keys prevent duplicate events at the API; they do not eliminate duplicate webhook attempts.

**Why not exactly once?** Hookrelay cannot atomically commit its delivery status and a customer's independent database or side effects. Exactly-once processing would require cooperation from the receiver; it is outside the v1 scope. Retries are bounded: a delivery can become dead if attempts are exhausted, and an operator can replay it. At-least-once describes the delivery model, not a promise that an unavailable or disabled endpoint will eventually succeed.

### Key guarantees
- **Tenant isolation**: every tenant query is filtered by `tenant_id`.
- **At-least-once delivery**: consumers deduplicate using `X-Hookrelay-Event-Id`.
- **Idempotent ingestion**: `events` is unique on `(tenant_id, idempotency_key)` (same body returns the original event ID; different body returns `409`).
- **Signed webhooks**: `X-Hookrelay-Signature: t=<unix>,v1=<hmac-sha256-hex>` computed over `${timestamp}.${body}`.
- **SSRF protection**: public HTTPS only, rejects credentials and redirects, validates resolved IP at connection time (including IPv4/IPv6 literals).
- **Encrypted secrets**: endpoint signing secrets are encrypted at rest with AES-256-GCM and returned only once on creation.

## Repository layout

- `apps/api` — NestJS 12 API, outbox relay, BullMQ worker, sweeper, Drizzle schema/migrations, observability
- `apps/web` — Next.js 16 dashboard with HttpOnly API-key session cookie and server-side proxy
- `infra/terraform` — AWS infrastructure and provisioning runbook
- `scripts/load-test.mjs` — zero-dependency load test script
- `docs/DEPLOYMENT.md` — Railway deployment guide and cost estimate
- `.github/workflows/ci.yml` — GitHub Actions CI pipeline

## Local setup

### Dev Container (recommended)
Open this repository in VS Code Dev Containers. It starts Node 24, PostgreSQL 18, and Redis 8 (AOF enabled).

```bash
pnpm install
pnpm --dir apps/api exec drizzle-kit migrate
```

Create `apps/api/.env` with a stable base64-encoded 32-byte `SECRET_ENCRYPTION_KEY`. Generate a value with `openssl rand -base64 32` and store it securely. The key must remain available to both the API and worker so existing endpoint secrets can be decrypted. Never commit it. The Dev Container supplies `DATABASE_URL` and `REDIS_URL`.

Run the API (includes relay, worker, and sweeper by default in dev):
```bash
pnpm --dir apps/api start:dev
```

Run the dashboard:
```bash
PORT=3001 API_URL=http://127.0.0.1:3000 pnpm --dir apps/web dev
```

Open the dashboard at `http://localhost:3001`. Create an account or sign in with an existing API key.

To run the worker as a separate process, build the API first. Both processes need the database, Redis, and encryption key configuration.

```bash
pnpm --dir apps/api build
RUN_WORKER=false RUN_SWEEPER=false pnpm --dir apps/api start:prod
# In a separate terminal with the same configuration
pnpm --dir apps/api start:worker
```

## Send your first event

The following examples use the local API. Create a tenant and save the returned `apiKey` securely. It is returned only once.

```bash
curl -X POST http://localhost:3000/tenants \
  -H 'Content-Type: application/json' \
  -d '{"name":"Example tenant"}'
```

Set `HOOKRELAY_API_KEY` in your shell to the returned key, then register a publicly reachable HTTPS endpoint. Save the returned signing secret securely. It is returned only on creation.

```bash
curl -X POST http://localhost:3000/endpoints \
  -H "Authorization: Bearer $HOOKRELAY_API_KEY" \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://your-domain.example/webhooks"}'
```

Replace the example URL with your receiver before running the request. Submit an event with a key unique to this event within your tenant.

```bash
curl -X POST http://localhost:3000/events \
  -H "Authorization: Bearer $HOOKRELAY_API_KEY" \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: order-123-created' \
  -d '{"type":"order.created","payload":{"orderId":"123"}}'
```

The API returns `202` and an event ID when it accepts the event. Check the dashboard or `GET /events/:id` for delivery status. Reusing the key with the same type and payload returns the original event ID. A different body returns `409`.

## Verification commands

```bash
pnpm --dir apps/api typecheck
pnpm --dir apps/api lint
pnpm --dir apps/api build
pnpm --dir apps/api test
pnpm --dir apps/api test:e2e

pnpm --dir apps/web typecheck
pnpm --dir apps/web lint
pnpm --dir apps/web build
```

## API endpoints

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/tenants` | Public | Create a tenant and return its API key once |
| `GET` | `/tenants/me` | Bearer | Return the authenticated tenant ID |
| `POST` | `/endpoints` | Bearer | Register an endpoint; returns signing secret once |
| `GET` | `/endpoints` | Bearer | List tenant endpoints (no secrets) |
| `GET` | `/endpoints/:id` | Bearer | Get one tenant endpoint |
| `PATCH` | `/endpoints/:id` | Bearer | Update `url` and/or `enabled` |
| `DELETE` | `/endpoints/:id` | Bearer | Soft-disable endpoint (`204`) |
| `POST` | `/events` | Bearer + `Idempotency-Key` | Accept event (`202`), create deliveries + outbox |
| `GET` | `/events` | Bearer | List tenant events |
| `GET` | `/events/:id` | Bearer | Get event with delivery statuses |
| `GET` | `/deliveries` | Bearer | List tenant deliveries (`status`, `eventId`, `endpointId`) |
| `GET` | `/deliveries/:id` | Bearer | Get delivery with ordered `attempts` |
| `POST` | `/deliveries/:id/replay` | Bearer | Replay a `failed` or `dead` delivery (`202`) |
| `GET` | `/health/live` | Public | Liveness probe |
| `GET` | `/health/ready` | Public | Readiness probe (Postgres + Redis) |
| `GET` | `/metrics` | Optional Bearer (`METRICS_TOKEN`) | Prometheus metrics |

## Verifying webhook signatures

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

function verify(secret, rawBody, signatureHeader, maxAgeSeconds = 300) {
  const parts = Object.fromEntries(signatureHeader.split(',').map((p) => p.split('=', 2)));
  const timestamp = Number(parts.t);
  if (!Number.isFinite(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > maxAgeSeconds) {
    return false;
  }
  const expected = Buffer.from(
    createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex'),
    'hex',
  );
  const actual = Buffer.from(parts.v1 ?? '', 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
```

## Load test

Run against a local or staging instance:

```bash
API_URL=http://127.0.0.1:3000 EVENTS=200 CONCURRENCY=20 node scripts/load-test.mjs
```

### Real results

Measured locally inside the Dev Container (Node 24, PostgreSQL 18, Redis 8 with AOF) with `RUN_WORKER=false RUN_SWEEPER=false TENANT_INGEST_RATE_LIMIT=10000` (ingest-only: `WAIT_FOR_DELIVERY=false`, exercising API + Postgres transaction + auth + Redis rate-limiter check):

```bash
API_URL=http://127.0.0.1:3099 EVENTS=200 CONCURRENCY=20 WAIT_FOR_DELIVERY=false node scripts/load-test.mjs
API_URL=http://127.0.0.1:3099 EVENTS=1000 CONCURRENCY=50 WAIT_FOR_DELIVERY=false node scripts/load-test.mjs
```

| Run | Accepted (202) | Rate limited (429) | Failed | Duration | Throughput | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 200 events, concurrency 20 | 200 | 0 | 0 | 236 ms | 845.99 req/s | 18.39 ms | 59.21 ms | 68.22 ms |
| 1000 events, concurrency 50 | 1000 | 0 | 0 | 694 ms | 1441.16 req/s | 30.28 ms | 52.43 ms | 88.09 ms |

> Delivery-path throughput against a real external HTTPS receiver depends on receiver latency, `WORKER_CONCURRENCY`, and `TENANT_DELIVERY_RATE_LIMIT`.

### Delivery-path measurements

Measured on 2027-01-01 in the local Dev Container: Linux ARM64, 8 visible CPUs, approximately 7.8 GiB RAM, Node 24.22.3, PostgreSQL 18.7 and Redis 8.12.2. These are single runs, not capacity guarantees. The API, worker, client and local HTTP receiver shared the container environment. Redis was a separate disposable instance with persistence disabled; this does not measure the production Redis durability configuration.

Each run submitted 200 events with concurrency 20 to a fresh tenant with one endpoint. The worker concurrency was 10, ingestion and delivery limits were both 10,000 per second, the retry base was 500 ms, and the maximum attempts was 3. API p95 measures request start through reading the response body. Delivery throughput is delivered events divided by elapsed time from the start of submission until polling observed all deliveries in a terminal state; it includes ingestion, relay polling and retries, and is not steady-state throughput.

| Receiver behavior | Accepted / rejected / transport errors | API throughput | API p95 | Delivered / dead | Delivery window | Delivery throughput | Recorded attempts |
| --- | --- | ---: | ---: | --- | ---: | ---: | --- |
| Always 200 | 200 / 0 / 0 | 942.02 events/s | 35.25 ms | 200 / 0 | 838 ms | 238.70 events/s | 200 × 200 |
| First request per event returns 500, then 200 | 200 / 0 / 0 | 885.22 events/s | 50.13 ms | 200 / 0 | 1,259 ms | 158.83 events/s | 200 × 500, 200 × 200 |

All 200 receiver failures in the second run recovered through automatic retries. This short, local test does not establish behavior under sustained overload, database or Redis outages, or external HTTPS receiver latency.

To reproduce, provision an empty **dedicated disposable PostgreSQL database and Redis instance**, with no other application processes or data. Apply the existing API migrations, build the API, and run from `apps/api`:

```bash
pnpm exec drizzle-kit migrate  # set DATABASE_URL to the disposable database first
pnpm build
ISOLATED_LOAD_TEST=true DATABASE_URL='<dedicated PostgreSQL URL>' REDIS_URL='<dedicated Redis URL>' EVENTS=200 CONCURRENCY=20 node scripts/delivery-load-test.mjs
ISOLATED_LOAD_TEST=true DATABASE_URL='<dedicated PostgreSQL URL>' REDIS_URL='<dedicated Redis URL>' EVENTS=200 CONCURRENCY=20 FAIL_FIRST=true node scripts/delivery-load-test.mjs
```

The benchmark starts an API and worker, creates test data, and inserts an encrypted endpoint pointing to its local receiver. Its test-only private-target override is not available in production. It leaves data in the disposable database. The older `scripts/load-test.mjs` measures ingestion only; it does not configure a receiver.

## Deployment

Use the [Terraform runbook](infra/terraform/README.md) to provision AWS testing or production. Release the application through the separate [GitHub Actions workflow](.github/workflows/deploy-aws.yml). The [Railway guide](docs/DEPLOYMENT.md) documents the earlier deployment option.

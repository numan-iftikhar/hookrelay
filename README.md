# Hookrelay

Multi-tenant webhook delivery platform: applications send events, and Hookrelay delivers them reliably to their customers' HTTPS endpoints.

## Architecture

```text
Client -> API (NestJS) -> Postgres (events + deliveries + outbox in one transaction)
Outbox Relay -> Redis queue `deliveries` (BullMQ, jobId = outbox.id)
Worker -> SSRF-safe HTTP POST (HMAC-SHA256 signed) -> customer URL -> delivery_attempts
Sweeper -> re-queues stuck pending / overdue failed deliveries via new outbox rows
Dashboard (Next.js) -> HttpOnly cookie auth proxy -> API
```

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

Configure `apps/api/.env` (never commit secrets):
```bash
SECRET_ENCRYPTION_KEY=$(openssl rand -base64 32)
```

Run the API (includes relay, worker, and sweeper by default in dev):
```bash
pnpm --dir apps/api start:dev
```

Run the dashboard:
```bash
API_URL=http://127.0.0.1:3000 pnpm --dir apps/web dev
```

To run the worker as a separate process:
```bash
RUN_WORKER=false RUN_SWEEPER=false pnpm --dir apps/api start:prod
pnpm --dir apps/api start:worker
```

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

## Deployment

Use the [Terraform runbook](infra/terraform/README.md) to provision AWS testing or production. Release the application through the separate [GitHub Actions workflow](.github/workflows/deploy-aws.yml). The [Railway guide](docs/DEPLOYMENT.md) documents the earlier deployment option.

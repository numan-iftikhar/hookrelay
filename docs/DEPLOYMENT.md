# Deployment Guide (Railway)

Hookrelay deploys cleanly as 5 Railway services inside one project:

| Service | Source / Image | Command | Rough Monthly Cost (Starter) |
| --- | --- | --- | --- |
| `postgres` | Railway Postgres (18) | managed | ~\$5 |
| `redis` | Railway Redis (8, AOF enabled) | managed | ~\$3–5 |
| `api` | `apps/api/Dockerfile` | `node apps/api/dist/main.js` | ~\$5 |
| `worker` | `apps/api/Dockerfile` | `node apps/api/dist/worker-main.js` | ~\$3–5 |
| `web` | `apps/web/Dockerfile` | `next start -H 0.0.0.0 -p 3000` | ~\$3–5 |

Rough total on Railway hobby/starter usage: **~\$15–25/month** (actual cost scales with CPU/RAM/volume usage).

## Environment variables

### Shared (`api` & `worker`)
- `NODE_ENV=production`
- `DATABASE_URL=${{postgres.DATABASE_URL}}`
- `REDIS_URL=${{redis.REDIS_URL}}`
- `SECRET_ENCRYPTION_KEY=<base64-encoded 32 random bytes>` (generate with `openssl rand -base64 32`)

### `api`
- `PORT=3000`
- `RUN_WORKER=false` (so the dedicated `worker` service owns delivery processing)
- `RUN_SWEEPER=false`
- `TENANT_INGEST_RATE_LIMIT=100` (requests per window)
- `TENANT_INGEST_WINDOW_MS=1000`
- `METRICS_TOKEN=<optional bearer token protecting /metrics>`

### `worker`
- `RUN_WORKER=true`
- `RUN_SWEEPER=true`
- `WORKER_CONCURRENCY=10`
- `DELIVERY_TIMEOUT_MS=10000`
- `DELIVERY_MAX_ATTEMPTS=5`
- `DELIVERY_RETRY_BASE_MS=1000`
- `DELIVERY_RETRY_MAX_MS=300000`
- `SWEEP_INTERVAL_MS=10000`
- `STUCK_PENDING_MS=60000`
- `TENANT_DELIVERY_RATE_LIMIT=20`
- `TENANT_DELIVERY_WINDOW_MS=1000`

### `web`
- `NODE_ENV=production`
- `API_URL=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:3000`

## First deploy checklist
1. Enable Redis persistence (AOF: `--appendonly yes`).
2. Run database migrations once from the `api` service before serving traffic:
   `pnpm --dir apps/api exec drizzle-kit migrate`
3. Verify `GET /health/live` and `GET /health/ready` on `api`.
4. Confirm `SECRET_ENCRYPTION_KEY` is backed up safely — rotating it without re-encrypting stored secrets will prevent decrypting existing endpoint secrets.
5. In production (`NODE_ENV=production`), the private-target SSRF override is unconditionally disabled.

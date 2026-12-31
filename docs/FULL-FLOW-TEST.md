# Full delivery flow test

The opt-in suite in `apps/api/test/full-flow.e2e-spec.ts` runs the API, outbox relay and BullMQ worker against PostgreSQL, Redis and a local HTTP receiver. It submits events over the API, checks automatic retry after a receiver failure, and replays a dead delivery. It also checks the event ID and webhook signature. The endpoint is inserted directly for the local receiver because production endpoint validation rejects private addresses. The private-target override is enabled only in the test process.

Use a **dedicated, disposable PostgreSQL database and a dedicated Redis instance**, with no other processes or application data. The relay and worker consume pending work, and the suite changes retry settings. Apply the existing migrations to the empty database first, then run from `apps/api`:

```sh
FULL_FLOW_E2E=true DATABASE_URL='<dedicated PostgreSQL URL>' REDIS_URL='<dedicated Redis URL>' \
  pnpm exec vitest run --config vitest.config.e2e.ts test/full-flow.e2e-spec.ts
```

The suite is skipped in the normal e2e run unless `FULL_FLOW_E2E=true`. Do not use production credentials or services.

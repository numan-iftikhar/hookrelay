# Tasks

M1 (Dev Container, scaffold, schema, API keys) is done.

## M2: Delivery
- [x] 1. Integrate and verify the endpoints, events and relay code (drafted, never compiled or run).
      Fix imports, schema mismatches and env vars. Enable shutdown hooks and Redis AOF.
      Done when: build passes; e2e tests cover tenant isolation, private URL rejection,
      duplicate idempotency key (same body: same ID, different body: 409), and relay after a Redis outage.
- [x] 2. Worker: consume `deliveries`, sign `timestamp.body` with HMAC-SHA256, send event ID header,
      10s timeout, no redirects. Validate the resolved IP at connection time, including IP literals.
      Record every attempt and update delivery status. Skip disabled endpoints.
      Done when: a local test receiver verifies the signature (allow it only via a test-only override).

## M3: Reliability
- [x] 3. Retries: exponential backoff with jitter, max attempts, next_attempt_at.
- [x] 4. Dead-letter status and a tenant-scoped replay API.
- [x] 5. Sweeper that re-queues stuck deliveries (e.g. after Redis data loss). Handle old job IDs.
- [x] 6. Per-tenant rate limiting, so one tenant cannot starve the others.
- [x] 7. Integration tests for the full flow, including worker crash and Redis/receiver outages.

## M4: Production
- [x] 8. Dashboard auth. Propose options first.
- [x] 9. Dashboard: endpoints, events, attempts, replay.
- [x] 10. CI: typecheck, lint, tests with Postgres and Redis, build.
- [x] 11. Deployment. Propose hosting options and costs first.
- [x] 12. Structured logs, metrics, tracing, health checks.
- [x] 13. Load test; put real results and setup steps in the README.

## Follow-up verification
- [x] 14. Run an end-to-end receiver failure, automatic retry, dead-letter and replay test using isolated PostgreSQL and Redis instances.
- [x] 15. Measure delivery-path throughput, API latency and receiver failure recovery under load; document the setup and results.
- [x] 16. Review the architecture diagram and explain outbox, at-least-once delivery and the exactly-once trade-off in the README.
- [x] 17. Add the provided demo video link to the README.
- [ ] 18. Verify the demo video is accessible to viewers with the link.

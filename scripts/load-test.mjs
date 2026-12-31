#!/usr/bin/env node
/**
 * Hookrelay load test script (zero external dependencies).
 *
 * Usage:
 *   API_URL=http://127.0.0.1:3000 EVENTS=200 CONCURRENCY=20 node scripts/load-test.mjs
 *
 * Optional env vars:
 *   API_KEY        Reuse an existing tenant API key (otherwise creates a test tenant).
 *   WAIT_FOR_DELIVERY=true  Rejected; use the isolated delivery benchmark instead.
 */

import { randomUUID } from 'node:crypto';

const API_URL = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(/\/+$/, '');
const TOTAL_EVENTS = Math.max(1, Number(process.env.EVENTS ?? 200));
const CONCURRENCY = Math.max(1, Number(process.env.CONCURRENCY ?? 20));
const WAIT_FOR_DELIVERY = process.env.WAIT_FOR_DELIVERY === 'true';

if (WAIT_FOR_DELIVERY) {
  throw new Error('Delivery mode does not register a receiver. Use apps/api/scripts/delivery-load-test.mjs with isolated services.');
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function jsonFetch(path, init = {}) {
  const res = await fetch(`${API_URL}${path}`, init);
  const text = await res.text();
  let data = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = text;
  }
  return { status: res.status, ok: res.ok, data };
}

async function main() {
  let apiKey = process.env.API_KEY;
  if (!apiKey) {
    const tenant = await jsonFetch('/tenants', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: `loadtest-${Date.now()}` }),
    });
    if (!tenant.ok || !tenant.data?.apiKey) {
      throw new Error(`Failed to create tenant: ${tenant.status} ${JSON.stringify(tenant.data)}`);
    }
    apiKey = tenant.data.apiKey;
  }

  const runId = randomUUID().slice(0, 8);
  const latencies = [];
  let accepted = 0;
  let rateLimited = 0;
  let failed = 0;

  const start = performance.now();
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= TOTAL_EVENTS) return;

      const t0 = performance.now();
      try {
        const res = await fetch(`${API_URL}/events`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'Idempotency-Key': `loadtest-${runId}-${idx}`,
          },
          body: JSON.stringify({
            type: 'loadtest.ping',
            payload: { runId, seq: idx },
          }),
        });
        const elapsed = performance.now() - t0;
        latencies.push(elapsed);
        if (res.status === 202) accepted += 1;
        else if (res.status === 429) rateLimited += 1;
        else failed += 1;
      } catch {
        failed += 1;
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, TOTAL_EVENTS) }, worker));
  const ingestDurationMs = performance.now() - start;
  latencies.sort((a, b) => a - b);

  const ingestRps = Math.round((accepted / (ingestDurationMs / 1000)) * 100) / 100;
  console.log('\n## Load Test Results');
  console.log(`| Metric | Value |`);
  console.log(`| --- | --- |`);
  console.log(`| API URL | \`${API_URL}\` |`);
  console.log(`| Events sent | ${TOTAL_EVENTS} (concurrency ${CONCURRENCY}) |`);
  console.log(`| Accepted (202) | ${accepted} |`);
  console.log(`| Rate limited (429) | ${rateLimited} |`);
  console.log(`| Failed | ${failed} |`);
  console.log(`| Ingest duration | ${Math.round(ingestDurationMs)} ms |`);
  console.log(`| Ingest throughput | ${ingestRps} req/s |`);
  console.log(`| Latency p50 | ${Math.round(percentile(latencies, 50) * 100) / 100} ms |`);
  console.log(`| Latency p95 | ${Math.round(percentile(latencies, 95) * 100) / 100} ms |`);
  console.log(`| Latency p99 | ${Math.round(percentile(latencies, 99) * 100) / 100} ms |`);

}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

// Run only against a disposable database and Redis instance. This starts a real API and worker.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';

const { DATABASE_URL, REDIS_URL } = process.env;
if (!DATABASE_URL || !REDIS_URL || process.env.ISOLATED_LOAD_TEST !== 'true') {
  throw new Error('Set ISOLATED_LOAD_TEST=true and provide dedicated DATABASE_URL and REDIS_URL');
}
const events = Number(process.env.EVENTS ?? 200);
const concurrency = Number(process.env.CONCURRENCY ?? 20);
const failFirst = process.env.FAIL_FIRST === 'true';
const timeoutMs = Number(process.env.TIMEOUT_MS ?? 60000);
if (![events, concurrency, timeoutMs].every((n) => Number.isInteger(n) && n > 0)) throw new Error('EVENTS, CONCURRENCY and TIMEOUT_MS must be positive integers');
const secret = randomBytes(32).toString('base64');
const portProbe = http.createServer();
await new Promise((resolve, reject) => portProbe.listen(0, '127.0.0.1', resolve).once('error', reject));
const apiPort = portProbe.address().port;
await new Promise((resolve) => portProbe.close(resolve));
const apiUrl = `http://127.0.0.1:${apiPort}`;
const database = new pg.Client({ connectionString: DATABASE_URL });
const attempts = new Map();
let receiverFailures = 0;
let receiverSuccesses = 0;
const receiver = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const id = String(req.headers['x-hookrelay-event-id']);
    const count = (attempts.get(id) ?? 0) + 1;
    attempts.set(id, count);
    const failed = failFirst && count === 1;
    if (failed) receiverFailures += 1;
    else receiverSuccesses += 1;
    res.writeHead(failed ? 500 : 200).end();
  });
});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const percentile = (values, p) => values.length ? values[Math.ceil(values.length * p) - 1] : null;
let child;
try {
  await database.connect();
  await new Promise((resolve, reject) => receiver.listen(0, '127.0.0.1', resolve).once('error', reject));
  const env = { ...process.env, NODE_ENV: 'test', SECRET_ENCRYPTION_KEY: secret, ALLOW_PRIVATE_TARGETS_FOR_TEST: 'true', PORT: String(apiPort), RUN_WORKER: 'true', RUN_SWEEPER: 'false', TENANT_INGEST_RATE_LIMIT: '10000', TENANT_DELIVERY_RATE_LIMIT: '10000', DELIVERY_RETRY_BASE_MS: '500', DELIVERY_MAX_ATTEMPTS: '3', WORKER_CONCURRENCY: '10' };
  process.env.SECRET_ENCRYPTION_KEY = secret;
  const { encryptSecret } = await import('../dist/endpoints/secret.js');
  child = spawn(process.execPath, ['dist/main.js'], { cwd: new URL('..', import.meta.url), env, stdio: 'ignore' });
  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    if (child.exitCode !== null) throw new Error(`API exited with code ${child.exitCode}`);
    try { if ((await fetch(`${apiUrl}/health/ready`)).ok) { ready = true; break; } } catch { /* still starting */ }
    await sleep(100);
  }
  if (!ready) throw new Error('API did not become ready');
  const tenantResponse = await fetch(`${apiUrl}/tenants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: `delivery-load-${randomUUID()}` }) });
  if (!tenantResponse.ok) throw new Error(`Tenant creation failed: ${tenantResponse.status}`);
  const tenant = await tenantResponse.json();
  await database.query('insert into endpoints (tenant_id, url, secret) values ($1, $2, $3)', [tenant.id, `http://127.0.0.1:${receiver.address().port}/hook`, encryptSecret(randomBytes(32).toString('base64'))]);
  let next = 0;
  let accepted = 0;
  let rejected = 0;
  let transportErrors = 0;
  const statuses = {};
  const latencies = [];
  const start = performance.now();
  async function submit() {
    while (true) {
      const index = next++;
      if (index >= events) return;
      const begin = performance.now();
      try {
        const response = await fetch(`${apiUrl}/events`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${tenant.apiKey}`, 'idempotency-key': `load-${index}` }, body: JSON.stringify({ type: 'loadtest.ping', payload: { seq: index } }) });
        await response.arrayBuffer();
        latencies.push(performance.now() - begin);
        statuses[response.status] = (statuses[response.status] ?? 0) + 1;
        if (response.status === 202) accepted += 1;
        else rejected += 1;
      } catch { transportErrors += 1; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(events, concurrency) }, submit));
  const ingestMs = performance.now() - start;
  let counts;
  const deadline = Date.now() + timeoutMs;
  do {
    const result = await database.query("select d.status, count(*)::int as count from deliveries d join events e on e.id = d.event_id where e.tenant_id = $1 group by d.status", [tenant.id]);
    counts = Object.fromEntries(result.rows.map((row) => [row.status, row.count]));
    if ((counts.delivered ?? 0) + (counts.dead ?? 0) === accepted) break;
    await sleep(100);
  } while (Date.now() < deadline);
  const elapsedMs = performance.now() - start;
  const attemptCounts = await database.query('select a.response_code, count(*)::int as count from delivery_attempts a join deliveries d on d.id = a.delivery_id join events e on e.id = d.event_id where e.tenant_id = $1 group by a.response_code', [tenant.id]);
  latencies.sort((a, b) => a - b);
  console.log(JSON.stringify({ events, concurrency, failFirst, accepted, rejected, transportErrors, statuses, ingestMs, ingestRps: accepted / (ingestMs / 1000), latencyMs: { p50: percentile(latencies, 0.5), p95: percentile(latencies, 0.95), p99: percentile(latencies, 0.99) }, deliveryWindowMs: elapsedMs, deliveredPerSecond: (counts.delivered ?? 0) / (elapsedMs / 1000), deliveryCounts: counts, attemptCounts: attemptCounts.rows, receiverFailures, receiverSuccesses, receiverUniqueEvents: attempts.size, timedOut: (counts.delivered ?? 0) + (counts.dead ?? 0) !== accepted }, null, 2));
  if (rejected || transportErrors || (counts.delivered ?? 0) !== accepted || (failFirst && receiverFailures !== accepted)) process.exitCode = 1;
} finally {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(5000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  if (receiver.listening) await new Promise((resolve) => receiver.close(resolve));
  await database.end();
}

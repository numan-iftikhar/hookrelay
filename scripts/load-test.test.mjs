import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';

function run(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/load-test.mjs'], { env: { ...process.env, ...env } });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', (chunk) => { output += chunk; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, output }));
  });
}

test('ingest-only load test counts accepted and rate-limited responses', async () => {
  let count = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url === '/tenants') res.writeHead(201).end(JSON.stringify({ apiKey: 'test-key' }));
      else res.writeHead(++count === 1 ? 429 : 202).end();
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const result = await run({ API_URL: `http://127.0.0.1:${server.address().port}`, EVENTS: '3', CONCURRENCY: '1', API_KEY: '', WAIT_FOR_DELIVERY: 'false' });
    assert.equal(result.code, 0);
    assert.match(result.output, /Accepted \(202\) \| 2/);
    assert.match(result.output, /Rate limited \(429\) \| 1/);
    assert.doesNotMatch(result.output, /Delivery counts/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('refuses unsupported delivery mode', async () => {
  const result = await run({ WAIT_FOR_DELIVERY: 'true' });
  assert.notEqual(result.code, 0);
  assert.match(result.output, /Delivery mode does not register a receiver/);
});

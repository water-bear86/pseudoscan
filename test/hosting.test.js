import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const root = mkdtempSync(join(tmpdir(), 'pseudo-host-'));
const script = 'const hello = "hello";\n'.repeat(100);
const page = '<title>PSEUDO</title>';
let server;

before(async () => {
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  writeFileSync(join(dist, 'index.html'), page);
  writeFileSync(join(dist, 'assets/index-abcdef90.js'), script);
  writeFileSync(join(dist, '.env'), 'sensitive');
  writeFileSync(join(dist, '.hidden.txt'), 'sensitive');
  writeFileSync(join(dist, 'app.js.map'), 'sensitive');
  writeFileSync(join(root, 'outside.txt'), 'sensitive');
  symlinkSync(join(root, 'outside.txt'), join(dist, 'linked.txt'));
  // Exercise redaction against credentials even in CI with no .env file.
  const saved = process.env;
  try {
    process.env = {
      ...saved,
      SOLANA_RPC_URL: 'https://rpc.invalid/secret-path?api-key=private-test-key',
      COINGECKO_API_KEY: 'private-test-gecko',
    };
    const { createProductionServer } = await import('../server/start.js');
    server = createProductionServer(dist);
  } finally {
    process.env = saved;
  }
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
});

after(async () => {
  if (server?.listening) await new Promise(resolve => server.close(resolve));
  rmSync(root, { recursive: true, force: true });
});

test('hosted jobs reject invalid inputs before using provider credits', async () => {
  for (const body of ['{', '[]', 'null', JSON.stringify({ address: '1'.repeat(32), depth: 50 }),
    JSON.stringify({ address: '1'.repeat(32), maxNodes: 50000 }), JSON.stringify({ text: 'a'.repeat(33000) })]) {
    assert.equal((await send('/api/crawl', { method: 'POST', body })).status, 400);
  }
  const result = await send('/api/path', { method: 'POST', body: JSON.stringify({
    from: '1'.repeat(32), to: '1'.repeat(32), rpcUrl: 'https://example.invalid',
  }) });
  assert.equal(result.status, 403);
});

test('finalized history feeds the graph cache, with standard RPC fallback and custom endpoint isolation', async t => {
  const previous = process.env;
  let client;
  try {
    process.env = { ...previous, SOLANA_RPC_URL: 'https://mainnet.helius-rpc.com/' };
    client = await import('../server/rpc.js?test-parsed-pages');
  } finally {
    process.env = previous;
  }
  const address = '1'.repeat(32);
  const signature = '1'.repeat(64);
  const receipt = { slot: 10, meta: { err: null }, transaction: { signatures: [signature], message: { instructions: [] } } };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const input = JSON.parse(body);
    calls.push(input);
    const result = input.method === 'getTransactionsForAddress'
      ? { data: calls.length === 1 ? [receipt] : [null] }
      : input.method === 'getTransaction' ? { slot: 12 } : [{ signature }];
    return Response.json({ result });
  });
  const rows = await client.getSignaturesForAddress(address, 60);
  assert.equal(rows[0].signature, signature);
  assert.equal(calls[0].params[1].commitment, 'finalized');
  assert.deepEqual(await client.getTransactions([signature]), [receipt]);
  assert.equal(calls.length, 1);
  assert.equal((await client.getTransactionParsed(signature, 'https://example.invalid')).slot, 12);
  assert.deepEqual(await client.getSignaturesForAddress(address), [{ signature }]);
  assert.deepEqual(calls.map(c => c.method), [
    'getTransactionsForAddress', 'getTransaction', 'getTransactionsForAddress', 'getSignaturesForAddress',
  ]);
});

// Send exact request targets without browser URL normalization.
function send(path, { method = 'GET', headers, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: server.address().port, path, method, headers },
      res => {
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({
          status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks),
        }));
      });
    req.on('error', reject);
    req.end(body);
  });
}

test('production serves the SPA with query strings and caches only fingerprinted assets long-term', async () => {
  const home = await send('/?mint=anything');
  assert.equal(home.status, 200);
  assert.equal(home.body.toString(), page);
  assert.match(home.headers['content-type'], /^text\/html/);
  assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(home.headers['cache-control'], 'no-cache');
  const path = '/assets/index-abcdef90.js';
  const js = await send(path, { headers: { 'accept-encoding': 'gzip, br' } });
  assert.equal(js.headers['content-encoding'], 'gzip');
  assert.match(js.headers['cache-control'], /immutable/);
  assert.equal(gunzipSync(js.body).toString(), script);
  const raw = await send(path, { headers: { 'accept-encoding': 'gzip;q=0' } });
  assert.equal(raw.body.toString(), script);
  const head = await send(path, { method: 'HEAD' });
  assert.equal(head.body.length, 0);
  assert.equal(Number(head.headers['content-length']), script.length);
  assert.equal((await send('/', { method: 'POST' })).status, 405);
});

test('production does not expose the file tree or fall back to HTML for unknown APIs', async () => {
  for (const path of ['/.env', '/.hidden.txt', '/app.js.map', '/linked.txt', '/../outside.txt',
    '/%2e%2e/outside.txt', '//outside.txt', '/server/plugin.js', '/api/absent']) {
    const response = await send(path);
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(response.body.toString(), /sensitive|<title>/);
  }
});

test('production health redacts credentials and browser RPC overrides are rejected', async () => {
  const health = await send('/api/health');
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).ok, true);
  assert.doesNotMatch(health.body.toString(), /secret-path|api-key|private-test/);
  const address = '11111111111111111111111111111111';
  const get = await send('/api/neighbors?address=' + address + '&rpc=https://example.invalid');
  const post = await send('/api/launch', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mint: address, rpcUrl: 'https://example.invalid' }),
  });
  for (const response of [get, post]) {
    assert.ok([400, 403].includes(response.status), 'Unexpected status ' + response.status);
    assert.doesNotMatch(response.body.toString(), /secret-path|api-key|private-test/);
  }
});

import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const root = mkdtempSync(join(tmpdir(), 'pseudo-host-'));
const script = 'const hello = "hello";\n'.repeat(100);
const page = '<title>PSEUDO</title>';
const brandAssets = ['coingecko.svg', 'solana.svg'];
let server;

before(async () => {
  const dist = join(root, 'dist');
  mkdirSync(join(dist, 'assets'), { recursive: true });
  mkdirSync(join(dist, 'brands'));
  for (const name of brandAssets)
    copyFileSync(new URL('../public/brands/' + name, import.meta.url), join(dist, 'brands', name));
  writeFileSync(join(dist, 'index.html'), page);
  copyFileSync(new URL('../public/actions.json', import.meta.url), join(dist, 'actions.json'));
  writeFileSync(join(dist, 'private.json'), '{"name":"sensitive"}');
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

test('production serves the local SVG brand marks with the expected content and cache policy', async () => {
  for (const name of brandAssets) {
    const { status, headers, body } = await send('/brands/' + name);
    assert.equal(status, 200);
    assert.equal(headers['content-type'], 'image/svg+xml');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['cache-control'], 'no-cache');
    assert.deepEqual(body, readFileSync(new URL('../public/brands/' + name, import.meta.url)));
  }
});

test('production does not expose the file tree or fall back to HTML for unknown APIs', async () => {
  for (const path of ['/.env', '/.hidden.txt', '/private.json', '/app.js.map', '/linked.txt', '/../outside.txt',
    '/%2e%2e/outside.txt', '//outside.txt', '/server/plugin.js', '/api/absent']) {
    const response = await send(path);
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(response.body.toString(), /sensitive|<title>/);
  }
});

const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const action = '/api/actions/token/' + mint;
const report = '/token/' + mint;
const crossSite = {
  host: 'wrong.invalid', 'x-forwarded-proto': 'http',
  origin: 'https://client.invalid', 'sec-fetch-site': 'cross-site',
};

test('only the manifest and token Action allow cross-origin discovery', async () => {
  for (const path of ['/actions.json', action]) {
    const options = await send(path, { method: 'OPTIONS', headers: crossSite });
    assert.equal(options.status, 204);
    assert.equal(options.headers['access-control-allow-origin'], '*');
    assert.match(options.headers['access-control-allow-methods'], /GET,POST,PUT,OPTIONS/);
    assert.match(options.headers['access-control-allow-headers'], /X-Accept-Action-Version/);
    assert.match(options.headers['access-control-expose-headers'], /X-Blockchain-Ids/);
    assert.equal(options.headers['x-blockchain-ids'], 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp');
  }
  const manifest = await send('/actions.json', { headers: crossSite });
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers['access-control-allow-origin'], '*');
  assert.match(manifest.headers['content-type'], /^application\/json/);
  assert.ok(JSON.parse(manifest.body).rules.some(rule =>
    rule.pathPattern === '/token/*' && rule.apiPath.replace('*', mint) === action));
  const html = await send(report + '?from=share');
  assert.equal(html.status, 200);
  assert.equal(html.body.toString(), page);
  assert.equal(html.headers['access-control-allow-origin'], undefined);
  for (const path of ['/token/invalid', report + '/extra', report + '%2Fextra'])
    assert.equal((await send(path)).status, 404);
  const denied = await send('/api/enrich', { method: 'POST', headers: crossSite, body: '{}' });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers['access-control-allow-origin'], undefined);
});

test('Blink clients open a canonical read-only report and graph quotes use the batch endpoint', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url.includes('/multi/'))
      return Response.json({ data: [{ attributes: { address: mint, price_usd: '1.2', decimals: 6 } }] });
    if (!url.includes(mint)) return Response.json({}, { status: 503 });
    if (url.endsWith('/info'))
      return Response.json({ data: { attributes: { address: mint, name: 'USD Coin', symbol: 'USDC' } } });
    if (url.includes('/top_holders'))
      return Response.json({ data: { attributes: { holders: [{ address: mint, percentage: null }] } } });
    return Response.json({ data: { attributes: { address: mint, price_usd: '1.01' } } });
  });
  const meta = await send(action, { headers: crossSite });
  assert.equal(meta.status, 200);
  assert.equal(meta.headers['access-control-allow-origin'], '*');
  assert.doesNotMatch(meta.body.toString(), /wrong\.invalid|private-test/);
  const card = JSON.parse(meta.body);
  assert.equal(card.type, 'action');
  assert.match(card.title, /USDC/);
  assert.match(card.description, /\$1\.01/);
  assert.match(card.description, /Data by Coingecko API/);
  assert.doesNotMatch(card.description, /0\.00%/);
  const [button] = card.links.actions;
  assert.equal(button.type, 'external-link');
  assert.equal(button.href, 'https://pseudoscan.xyz' + action);
  const link = await send(new URL(button.href).pathname, {
    method: 'POST', headers: crossSite, body: JSON.stringify({ account: mint, externalLink: 'https://wrong.invalid/' }),
  });
  assert.equal(link.status, 200);
  assert.deepEqual(JSON.parse(link.body), { type: 'external-link', externalLink: 'https://pseudoscan.xyz' + report });
  assert.equal(calls.length, 3);
  const fallback = await send('/api/actions/token/' + '1'.repeat(32));
  assert.equal(fallback.status, 200);
  const { description } = JSON.parse(fallback.body);
  assert.match(description, /unavailable/);
  assert.doesNotMatch(description, /coingecko/i);

  const quote = await send('/api/enrich', { method: 'POST', body: JSON.stringify({ mints: [mint], quotesOnly: true }) });
  assert.equal(quote.status, 200);
  assert.match(calls.at(-1), /\/tokens\/multi\//);
  assert.equal(JSON.parse(quote.body).tokens[mint].priceUsd, 1.2);
  const invalid = await send('/api/enrich', { method: 'POST', body: '{"quotesOnly":"false"}' });
  assert.equal(invalid.status, 400);
});

test('Action errors have messages and CORS headers without echoing input', async () => {
  for (const [path, method, body, expected] of [
    ['/api/actions/token/bad', 'GET', undefined, 400],
    [action, 'POST', '{"account":"bad"}', 400],
    [action, 'POST', '{', 400],
    [action, 'DELETE', undefined, 405],
  ]) {
    const response = await send(path, { method, body, headers: crossSite });
    assert.equal(response.status, expected);
    assert.equal(response.headers['access-control-allow-origin'], '*');
    assert.ok(JSON.parse(response.body).message);
    assert.doesNotMatch(response.body.toString(), /private-test|bad|wrong\.invalid/);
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

test('hosted replay scans validate before RPC, expose job progress, and limit expensive starts', async t => {
  const holders = ['A', 'B'].map(s => ({ address: '1'.repeat(31) + s, before: 1700000100 }));
  const start = (changes = {}) => send('/api/replay/funding', {
    method: 'POST', body: JSON.stringify({ mint, holders, ...changes }),
    headers: { 'x-forwarded-for': '192.0.2.3' },
  });
  const job = async id => JSON.parse((await send('/api/job/' + id)).body);
  async function finish(id) {
    for (let i = 0; i < 100; i++) {
      const current = await job(id);
      if (current.status !== 'running') return current;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('The scan did not settle');
  }
  let calls = 0;
  const gate = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    await gate.promise;
    if (calls <= 2) return Response.json({ error: { code: -32601, message: 'private-test-key' } });
    return Response.json({ result: { data: [] } });
  });
  assert.equal((await start({ holders: [holders[0], holders[0]] })).status, 400);
  assert.equal((await start({ rpcUrl: 'https://example.invalid' })).status, 403);
  assert.equal(calls, 0);
  const first = await start();
  assert.equal(first.status, 200);
  const { jobId } = JSON.parse(first.body);
  try {
    assert.equal((await send('/api/job/' + jobId, { method: 'DELETE' })).status, 405);
    assert.deepEqual((await job(jobId)).progress, { phase: 'history', checked: 0, total: 2 });
    assert.equal((await start()).status, 429);
  } finally {
    gate.resolve();
  }
  const failed = await finish(jobId);
  assert.equal(failed.status, 'error');
  assert.match(failed.error, /Helius/);
  assert.doesNotMatch(JSON.stringify(failed), /private-test|secret-path|api-key/);
  for (let i = 0; i < 2; i++) {
    const done = await finish(JSON.parse((await start()).body).jobId);
    assert.equal(done.status, 'done');
    assert.deepEqual(done.progress, { phase: 'receipts', checked: 0, total: 0 });
    assert.deepEqual(done.result, {
      holders: holders.map(h => ({ ...h, checked: true, limited: false })), payments: [], partial: false,
    });
  }
  assert.equal(calls, 4);
  assert.equal((await start()).status, 429);
});

test('hosted link jobs support progressive search and stop pending provider calls', { timeout: 5000 }, async t => {
  const from = '1'.repeat(31) + 'A';
  const to = '1'.repeat(31) + 'B';
  const start = (changes = {}) => send('/api/path', {
    method: 'POST', headers: { 'x-forwarded-for': '192.0.2.7' },
    body: JSON.stringify({ from, to, auto: true, ...changes }),
  });
  const started = Promise.withResolvers();
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    requests.push(signal);
    started.resolve();
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  for (const invalid of [{ auto: 'yes' }, { maxDepth: 1 }, { maxNodes: 301 }, { auto: false, maxDepth: 0 }])
    assert.equal((await start(invalid)).status, 400);
  assert.equal(requests.length, 0);
  const legacy = await start({ to: from, auto: undefined, maxDepth: 1 });
  assert.equal(legacy.status, 200);
  const old = await send('/api/job/' + JSON.parse(legacy.body).jobId);
  assert.deepEqual(JSON.parse(old.body).result.path, [from]);

  const response = await start();
  assert.equal(response.status, 200);
  const url = '/api/job/' + JSON.parse(response.body).jobId;
  await started.promise;
  const running = await send(url);
  assert.equal(running.headers['cache-control'], 'no-store');
  assert.deepEqual(JSON.parse(running.body).progress, {
    walletsExplored: 0, explored: 0, nodes: 2, depth: 1, partial: false,
  });
  assert.doesNotMatch(running.body.toString(), /controller|private-test-key|secret-path|idle/);
  assert.equal((await send(url, { method: 'DELETE', headers: crossSite })).status, 403);
  const stopped = await send(url, { method: 'DELETE' });
  assert.equal(JSON.parse(stopped.body).status, 'stopped');
  const final = JSON.parse((await send(url)).body);
  assert.equal(final.status, 'done');
  assert.equal(final.result.reason, 'stopped');
  assert.ok(requests.length <= 2 && requests.every(s => s.aborted));
  assert.equal((await send('/api/job/missing', { method: 'DELETE' })).status, 404);
});

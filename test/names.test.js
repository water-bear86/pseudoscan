import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { resolveNames, resolveName, resolveAddress } from '../server/names.js';

const SNS = 'https://sns-api.bonfida.com/v2/user/fav-domains/';
const WEB3BIO = 'https://api.web3.bio/ns/solana/';
const keys = [...'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'].map(
  (digit) => '1'.repeat(31) + digit,
);
const unknown = { name: null, source: null };

// All networking is mocked. An optional local provider cannot affect SNS tests.
function intercept(t, handler) {
  t.mock.method(globalThis, 'fetch', async (url, { signal }) => {
    if (url.startsWith('https://api.arkm.com/')) return Response.json({});
    return handler(url, signal);
  });
}

test('deduplicates, validates decoded length, and requests at most 20 keys per SNS call', async (t) => {
  const batches = [];
  intercept(t, async (url) => {
    assert.ok(url.startsWith(SNS));
    const batch = url.slice(SNS.length).split(',');
    batches.push(batch);
    return Response.json(Object.fromEntries(batch.map((key) => [key, 'primary'])));
  });
  const ids = keys.slice(0, 41);
  const result = await resolveNames([...ids, ...ids, 'z'.repeat(44), '1'.repeat(33), 'bad', null]);
  assert.deepEqual(
    batches.map((b) => b.length),
    [20, 20, 1],
  );
  assert.deepEqual(batches.flat(), ids);
  assert.deepEqual(Object.keys(result), ids);
  assert.deepEqual(result[ids[1]], { name: 'primary.sol', source: 'sns' });
  assert.deepEqual(await resolveName(ids[1]), result[ids[1]]);
  assert.deepEqual(await resolveName('0'.repeat(44)), unknown);
  assert.equal(batches.length, 3);
});

test('caches genuine misses briefly and respects existing suffixes', async (t) => {
  const [a, b] = keys.slice(41, 43);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const calls = [];
  intercept(t, async (url) => {
    calls.push(url);
    return Response.json(calls.length === 1 ? { [a]: 'first.sol' } : { [b]: 'second' });
  });
  assert.deepEqual(await resolveNames([a, b]), {
    [a]: { name: 'first.sol', source: 'sns' },
    [b]: unknown,
  });
  assert.deepEqual(await resolveName(b), unknown);
  now += 31_000;
  const refreshed = await resolveNames([a, b]);
  assert.equal(refreshed[b].name, 'second.sol');
  assert.deepEqual(calls, [SNS + a + ',' + b, SNS + b]);
});

test('failed and malformed batches stay retryable without per-wallet Web3.bio requests', async (t) => {
  const ids = keys.slice(43, 47);
  const calls = [];
  intercept(t, async (url) => {
    calls.push(url);
    if (calls.length === 1) return new Response(null, { status: 429 });
    if (calls.length === 2) return Response.json({ error: 'temporarily unavailable' });
    return Response.json({ [ids[1]]: 'found' });
  });
  assert.deepEqual((await resolveNames(ids))[ids[1]], unknown);
  assert.deepEqual((await resolveNames(ids))[ids[1]], unknown);
  assert.equal((await resolveNames(ids))[ids[1]].name, 'found.sol');
  assert.deepEqual(calls, Array(3).fill(SNS + ids.join(',')));
});

test('aborts slow responses without caching the timeout', async (t) => {
  const ids = keys.slice(47, 49);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', () => timeout(5));
  let aborted = false;
  intercept(t, async (url, signal) => {
    if (!aborted) {
      signal.addEventListener('abort', () => {
        aborted = true;
      });
      await delay(300, null, { signal });
    }
    return Response.json({ [ids[0]]: 'recovered' });
  });
  assert.deepEqual((await resolveNames(ids))[ids[0]], unknown);
  assert.equal(aborted, true);
  assert.equal((await resolveNames(ids))[ids[0]].name, 'recovered.sol');
});

test('preserves individual reverse fallback and .sol and .sns forward lookup', async (t) => {
  const key = keys[49];
  const calls = [];
  intercept(t, async (url) => {
    calls.push(url);
    if (url.startsWith(SNS)) return new Response(null, { status: 503 });
    if (url === WEB3BIO + key) return Response.json({ platform: 'sns', identity: 'test.sol' });
    return Response.json({ address: key });
  });
  assert.deepEqual(await resolveName(key), { name: 'test.sol', source: 'sns' });
  assert.equal(await resolveAddress('test.sol'), key);
  assert.equal(await resolveAddress('test.sns'), key);
  assert.equal(await resolveAddress('bad'), null);
  assert.deepEqual(calls, [SNS + key, WEB3BIO + key, WEB3BIO + 'test.sol', WEB3BIO + 'test.sns']);
});

test('provider names remain plain text and cannot reverse the displayed suffix', async (t) => {
  const [a, b, c] = keys.slice(50, 53);
  intercept(t, async () =>
    Response.json({ [a]: '<b>service</b>', [b]: 'disguised\u202eaccount', [c]: 'example🔆' }),
  );
  const names = await resolveNames([a, b, c]);
  assert.deepEqual(names[a], unknown);
  assert.deepEqual(names[b], unknown);
  assert.deepEqual(names[c], { name: 'example🔆.sol', source: 'sns' });
});

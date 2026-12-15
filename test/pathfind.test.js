import test from 'node:test';
import assert from 'node:assert/strict';
import { findPath } from '../server/pathfind.js';
import { SYSTEM_PROGRAM } from '../server/transfers.js';

const request = { from: 'A', to: 'Z', auto: true };
const wallet = (address, count = 1) => ({ address, count, kind: 'wallet' });
const graph = rows => async address => (rows[address] || []).map(id => wallet(id));

test('auto extends both sides beyond the legacy depth and returns one ordered chain', async () => {
  const path = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'Z'];
  const checks = [];
  const progress = [];
  const read = async (id, seen, { shallow }) => {
    checks.push(id);
    assert.equal(shallow, id !== 'A' && id !== 'Z');
    const i = path.indexOf(id);
    return [path[i - 1], path[i + 1]].filter(Boolean).map(x => wallet(x));
  };
  const bounded = await findPath({ from: 'A', to: 'Z', maxDepth: 3 }, read);
  assert.equal(bounded.reason, 'depth');
  assert.equal(bounded.walletsExplored, 6);
  checks.length = 0;
  const result = await findPath({ ...request, onProgress: p => progress.push(p) }, read);
  assert.deepEqual(result.path, path);
  assert.equal(result.hops, 8);
  assert.equal(result.depth, 4);
  assert.equal(result.nodes, 9);
  assert.equal(result.walletsExplored, new Set(checks).size);
  assert.equal(checks.length, 8);
  assert.equal(progress[0].walletsExplored, 0);
  assert.equal(progress.at(-1).walletsExplored, 8);
  assert.ok(progress.every((row, i) => !i || row.explored >= progress[i - 1].explored));
});

test('direct and shared links outside the top ten are checked before any expansion budget', async () => {
  const many = id => Array.from({ length: 450 }, (_, i) => wallet(id + i, 10));
  const direct = await findPath(request, async id => id === 'A'
    ? [wallet('busy', 50), ...many(id), wallet('Z')] : [wallet('busy')]);
  assert.deepEqual(direct.path, ['A', 'Z']);
  const shared = await findPath({ ...request, maxNodes: 2 }, async id => [...many(id), wallet('shared')]);
  assert.deepEqual(shared.path, ['A', 'shared', 'Z']);
  assert.equal(shared.walletsExplored, 2);
});

test('one exhausted side does not prevent a reverse path, and revisiting a cycle does not loop', async () => {
  const result = await findPath(request, graph({ Z: ['Y'], Y: ['Z', 'X'], X: ['Y', 'A'] }));
  assert.deepEqual(result.path, ['A', 'X', 'Y', 'Z']);
  const closed = await findPath(request, graph({ A: ['B'], B: ['A'], Z: ['Y'], Y: ['Z'] }));
  assert.equal(closed.reason, 'exhausted');
  assert.equal(closed.walletsExplored, 4);
  assert.equal(closed.partial, false);
});

test('known services and non-wallet accounts cannot serve as bridges but endpoints remain searchable', async () => {
  const exchange = '4NyK1AdJBNbgaJ9EsKz3J4rfeHsuYdjkTPg3JaNdLeFw';
  const read = async () => [wallet(exchange), wallet(SYSTEM_PROGRAM),
    ...['program', 'pda', 'token', 'unknown'].map(kind => ({ address: kind, kind, count: 1 }))];
  const result = await findPath(request, read);
  assert.equal(result.found, false);
  assert.equal(result.walletsExplored, 2);
  assert.deepEqual((await findPath({ ...request, to: exchange }, read)).path, ['A', exchange]);
});

test('limits never overshoot, even with both sides active and an odd remaining budget', async () => {
  for (const [limit, expected] of [[3, 3], [1000, 300]]) {
    let calls = 0;
    const result = await findPath({ ...request, maxNodes: limit }, async id => {
      calls++;
      return [wallet(id + '.')];
    });
    assert.equal(calls, expected);
    assert.equal(result.walletsExplored, expected);
    assert.equal(result.reason, 'budget');
  }
  const same = await findPath({ ...request, to: 'A' }, () => assert.fail('unexpected RPC'));
  assert.deepEqual(same.path, ['A']);
  assert.equal(same.hops, 0);
});

test('deadline, manual stop and provider gaps have distinct results', async t => {
  const controller = new AbortController();
  controller.abort();
  const stopped = await findPath({ ...request, signal: controller.signal }, () => assert.fail('unexpected RPC'));
  assert.equal(stopped.reason, 'stopped');
  const partial = await findPath(request, async (_, __, opts) => {
    opts.onPartial();
    return [];
  });
  assert.equal(partial.partial, true);
  assert.equal(partial.reason, 'exhausted');

  const deadline = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => {
    assert.equal(ms, 90_000);
    return deadline.signal;
  });
  const timed = await findPath(request, async (_, __, { signal }) => {
    deadline.abort();
    signal.throwIfAborted();
    return [];
  });
  assert.equal(timed.reason, 'timeout');
  assert.equal(timed.found, false);
});

test('two legs of one finalized signature remain visible from both wallets', async t => {
  const sig = '1'.repeat(64);
  const transfer = (source, destination, lamports) => ({
    program: 'system', parsed: { type: 'transfer', info: { source, destination, lamports } },
  });
  const tx = {
    meta: { err: null },
    transaction: { signatures: [sig], message: { accountKeys: [], instructions: [
      transfer('A', 'Z', 0), transfer('A', 'B', 1), transfer('B', 'Z', 1),
    ] } },
  };
  t.mock.method(globalThis, 'fetch', async (_, { body }) => {
    const { method, params } = JSON.parse(body);
    const result = method === 'getTokenAccountsByOwner' ? { value: [] }
      : method === 'getSignaturesForAddress' ? [{ signature: sig }]
        : method === 'getMultipleAccounts' ? { value: params[0].map(() => ({ owner: SYSTEM_PROGRAM })) }
          : tx;
    return Response.json({ result });
  });
  const result = await findPath({ ...request, rpcUrl: 'https://example.invalid', maxNodes: 2 });
  assert.deepEqual(result.path, ['A', 'B', 'Z']);
  assert.equal(result.partial, false);
});

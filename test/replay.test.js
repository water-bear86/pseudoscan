import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayService, normalizeTrade, selectPools } from '../server/replay.js';
import { atTime, groupAt, previousBuy, snapshot, timeline } from '../src/replay/model.js';
import { tradeGraph } from '../src/replay/scene.js';
import { layout, routeIds } from '../src/flight/scene.js';

const [mint, other, curve, destination, a, b, c, d] = [...'23456789'].map((k) => '1'.repeat(31) + k);
const signature = '1'.repeat(63) + 'A';
const pool = (address, dex, base = mint) => ({
  attributes: { address },
  relationships: { base_token: { data: { id: 'solana_' + base } }, dex: { data: { id: dex } } },
});

function swap(id, time, fields = {}) {
  return {
    id,
    attributes: {
      tx_hash: signature,
      tx_from_address: a,
      block_timestamp: new Date(time * 1000).toISOString(),
      from_token_address: other,
      to_token_address: mint,
      from_token_amount: '2',
      to_token_amount: '5',
      volume_in_usd: '10',
      price_from_in_usd: '4.9',
      price_to_in_usd: '2.1',
      ...fields,
    },
  };
}

function service(page) {
  return createReplayService('test-only', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    assert.equal(options.headers['x-cg-pro-api-key'], 'test-only');
    assert.ok(!url.includes('test-only'));
    if (pathname.endsWith('/tokens/' + mint))
      return Response.json({ data: { attributes: { address: mint } } });
    if (pathname.endsWith('/pools')) return Response.json({ data: [pool(curve, 'pump-fun')] });
    assert.ok(pathname.endsWith('/pools/' + curve + '/trades'));
    assert.equal(searchParams.get('trading_period'), '30d');
    return page(searchParams.get('cursor'));
  });
}

test('Replay ignores quote-side curves and follows the declared migration pool', () => {
  const pools = [
    pool(a, 'pump-fun', other),
    pool(b, 'pumpswap'),
    pool(curve, 'pump-fun'),
    pool(destination, 'pumpswap'),
  ];
  const launch = { completed: true, migrated_destination_pool_address: destination };
  assert.deepEqual(
    selectPools(mint, { launchpad_details: launch }, pools).map((p) => p.address),
    [curve, destination],
  );
  assert.deepEqual(
    selectPools(mint, { launchpad_details: { completed: false } }, pools).map((p) => p.address),
    [curve],
  );
  assert.equal(selectPools(mint, {}, [pools[0]]).length, 0);
});

test('Replay derives side and price from the mint leg, rejecting ambiguous or invalid rows', () => {
  const trade = (fields) => normalizeTrade(swap('x', 42, fields), mint, 1);
  assert.deepEqual(trade(), {
    address: a,
    side: 'buy',
    amount: 5,
    price: 2.1,
    usd: 10,
    signature,
    time: 42,
    pool: 1,
  });
  const sale = trade({ from_token_address: mint, to_token_address: other });
  assert.deepEqual([sale.side, sale.amount, sale.price], ['sell', 2, 4.9]);
  assert.equal(trade({ price_to_in_usd: null }).price, 2);
  for (const bad of [
    { tx_hash: 'bad' },
    { tx_from_address: 'bad' },
    { from_token_address: mint },
    { to_token_address: other },
    { to_token_amount: '0' },
    { volume_in_usd: 'NaN' },
  ])
    assert.equal(trade(bad), null);
});

test('Replay coalesces requests, reads at most 12 pages, and withholds the cut-off second', async () => {
  let calls = 0;
  const load = service((cursor) => {
    const page = ++calls;
    assert.equal(cursor, page === 1 ? null : 'page+' + page);
    if (page === 13) return Response.json({ data: [swap('12', 88), swap('13', 88), swap('14', 87)] });
    return Response.json({
      data: [swap(String(page), 100 - page)],
      meta: { next_cursor: 'page+' + (page + 1) },
    });
  });
  const [first, same] = await Promise.all([load(mint, 5), load(mint)]);
  assert.deepEqual(first, same);
  assert.deepEqual([calls, first.batch, first.hasMore, first.limited], [12, 1, true, true]);
  assert.deepEqual(
    first.trades.map((t) => t.time),
    Array.from({ length: 11 }, (_, i) => 89 + i),
  );
  await load(mint);
  assert.equal(calls, 12);
  const rest = await load(mint, 2);
  assert.deepEqual([calls, rest.hasMore, rest.limited], [13, false, false]);
  // Duplicate IDs across pages collapse, distinct swaps with one signature survive.
  assert.deepEqual(
    rest.trades.slice(0, 4).map((t) => t.time),
    [87, 88, 88, 89],
  );
  assert.equal(rest.trades.length, 14);
});

test('Replay flags a whole batch from one unfinished second', async () => {
  let page = 0;
  const load = service(() =>
    Response.json({ data: [swap(String(++page), 97)], meta: { next_cursor: String(page) } }),
  );
  const result = await load(mint);
  assert.ok(result.limited && result.hasMore);
  assert.match(result.warnings.join(' '), /incomplete/i);
});

test('Replay validates input and exposes safe errors without leaking upstream messages', async () => {
  const load = service(() => {
    throw new Error('private upstream details');
  });
  await assert.rejects(load('bad'), { status: 400 });
  await assert.rejects(load(mint, 6), { status: 400 });
  await assert.rejects(createReplayService('')(mint), { status: 503 });
  await assert.rejects(load(mint), (e) => e.status === 503 && !e.message.includes('private'));
  await assert.rejects(service(() => new Response(null, { status: 429 }))(mint), { status: 429 });
  await assert.rejects(service(() => Response.json({ data: [] }))(mint), { status: 404 });
});

test('Replay isolates a second, rewinds to the group’s prior buy, and expires old activity', () => {
  const row = (time, address, side, usd) => ({ time, address, side, usd, price: usd / 10 });
  const { frames, peak } = timeline([
    row(40, c, 'buy', 6),
    row(41, a, 'buy', 4),
    row(90, b, 'buy', 8),
    row(100, a, 'sell', 5),
    row(100, a, 'sell', 3),
    row(100, b, 'buy', 2),
    row(101, d, 'buy', 1),
  ]);
  assert.equal(peak, 3);
  assert.equal(atTime(frames, 100), peak);
  assert.equal(atTime(frames, 99, 2), 2);
  const f = frames[peak];
  assert.deepEqual([f.usd, f.buys, f.sells, f.price], [10, 1, 2, 0.2]);
  const sellers = groupAt(frames, { time: 100, side: 'sell' });
  assert.deepEqual([...sellers], [a]);
  assert.equal(previousBuy(frames, peak, sellers), 1);
  assert.equal(previousBuy(frames, 1, sellers), -1);
  const isolated = snapshot(frames, peak, sellers);
  assert.deepEqual(isolated.nodes, [{ address: a, side: 'sell', usd: 12, active: true }]);
  assert.equal(isolated.trades.length, 2);
  assert.deepEqual(
    snapshot(frames, peak).nodes.map((n) => n.address),
    [a, b],
  );
  assert.deepEqual(snapshot(frames, peak + 1, sellers).nodes, [
    { address: a, side: 'sell', usd: 8, active: false },
  ]);
});

test('3D Replay places token legs on opposite arms with no implied wallet-to-wallet route', () => {
  const { frames } = timeline([
    { time: 3, address: a, side: 'buy', price: 1, usd: 5 },
    { time: 4, address: b, side: 'sell', price: 1, usd: 500 },
    { time: 5, address: a, side: 'sell', price: 1, usd: 35 },
  ]);
  const graph = (i) => tradeGraph(snapshot(frames, i), mint, 'TKN');
  const before = graph(0), current = graph(1), after = graph(2);
  const { root, links, nodes } = current;
  assert.equal(current.tradeReplay, true);
  assert.equal(nodes[0].address, mint);
  assert.deepEqual(routeIds(current), [root]);
  assert.deepEqual(links.map((l) => [l.source, l.target]), [[b, root], [root, a]]);
  const positions = layout(current, 1);
  assert.ok(positions.get(a).x < 0 && positions.get(b).x > 0);
  assert.notEqual(positions.get(a).z, positions.get(b).z);
  assert.deepEqual(positions.get(a), layout(before, 1).get(a));
  assert.ok(nodes[1].tradeCurrent && !nodes[2].tradeCurrent);
  assert.ok(nodes[1].tradeSize > nodes[2].tradeSize);
  assert.ok(layout(after, 1).get(a).x > 0);
  assert.equal(after.nodes[1].metricLabel, '$40.00 / 60s');
  assert.equal(after.nodes[1].parent, root);
});

test('3D Replay never invents swaps when a selected group has no recent activity', () => {
  const empty = tradeGraph({ nodes: [] }, mint, 'TKN');
  assert.equal(empty.nodes.length, 1);
  assert.deepEqual(empty.links, []);
  assert.deepEqual(routeIds(empty), [empty.root]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplayService, normalizeTrade, selectPools } from '../server/replay.js';
import { infrastructure, RAY_V4 } from '../src/market.js';
import {
  atTime, buyersSnapshot, fundingSnapshot, fundingTargets, groupAt, holdingsSnapshot,
  previousBuy, replayOptions, replayPath, snapshot, timeline, withDepth,
} from '../src/replay/model.js';
import { replayLayout, tradeGraph } from '../src/replay/scene.js';
import { layout, routeIds } from '../src/flight/scene.js';

const [mint, other, curve, destination, a, b, c, d] = [...'23456789'].map((k) => '1'.repeat(31) + k);
const signature = '1'.repeat(63) + 'A';
const pool = (address, dex, base = mint) => ({
  attributes: { address },
  relationships: { base_token: { data: { id: 'solana_' + base } }, dex: { data: { id: dex } } },
});

test('Replay links keep the buyer threshold, wallet, second and isolated group together', () => {
  const state = { at: 32, mode: 'buyers', minimum: 0.01, group: { time: 44, side: 'sell' }, selected: a };
  const path = replayPath(mint, state);
  const params = new URL(path, 'https://example.org').searchParams;
  assert.equal(params.get('replay'), mint);
  assert.equal(params.get('min'), '0.01');
  assert.deepEqual(replayOptions(params, [{ address: a }]), state);
  assert.equal(replayOptions(params, []).selected, null);
  assert.equal(replayOptions(undefined, []).mode, 'holdings');
  for (const min of ['-1', '1e300', 'NaN', '0.001']) {
    params.set('min', min);
    assert.equal(replayOptions(params, []).minimum, 0);
  }
  for (const mode of ['activity', 'holdings']) {
    const path = replayPath(mint, { ...state, mode });
    assert.ok(!path.includes('min='));
    const decoded = replayOptions(new URLSearchParams('view=' + mode + '&min=1'), []);
    assert.equal(decoded.mode, mode);
    assert.equal(decoded.minimum, 0);
  }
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

function row(time, address, side, usd, amount = 10) {
  return { time, address, side, usd, amount, price: usd / amount };
}

test('Replay isolates a second, rewinds to the group’s prior buy, and expires old activity', () => {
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
  assert.equal(isolated.mode, 'activity');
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

test('Returning to a receipt second keeps the isolated sellers, pinned wallet and exact trade after history grows', () => {
  const trades = [
    row(40, a, 'buy', 2), row(41, b, 'buy', 5),
    row(60, a, 'sell', 3), row(60, b, 'sell', 6), row(60, c, 'buy', 9),
    row(120, c, 'buy', 10),
  ];
  const saved = { at: 60, selected: a, group: { side: 'sell', time: 60 } };
  for (const history of [trades, [row(2, d, 'buy', 30), ...trades]]) {
    const { frames, peak } = timeline(history);
    const index = atTime(frames, saved.at, peak);
    const members = groupAt(frames, saved.group);
    const activity = snapshot(frames, index, members, saved.selected);
    assert.equal(frames[index].time, 60);
    assert.deepEqual(activity.trades.map((trade) => trade.address), [b, a]);
    assert.equal(activity.nodes[0].address, a);
    assert.equal(frames[previousBuy(frames, index, members)].time, 41);
  }
});

test('Activity pins an expired selection without counting it or inventing trades', () => {
  const { frames } = timeline([
    row(5, a, 'buy', 10),
    row(64, b, 'buy', 20),
    row(65, c, 'sell', 30),
  ]);
  assert.equal(snapshot(frames, 1, null, a).nodes[0].address, a);
  const expired = snapshot(frames, 2, null, a);
  assert.equal(expired.count, 2);
  assert.deepEqual(expired.nodes.at(-1), {
    address: a, usd: 0, side: null, active: false, pinned: true,
  });
  assert.deepEqual(expired.trades, frames[2].trades);
  assert.deepEqual(snapshot(frames, 2, new Set([b]), a), snapshot(frames, 2, new Set([b])));
  const idle = snapshot(frames, 2, new Set([a]), a);
  assert.equal(idle.count, 0);
  assert.deepEqual(tradeGraph(idle, mint, 'TKN').links, []);
});

test('Buyers apply the inclusive floor per swap and sum excluded spend only for hidden wallets', () => {
  const { frames } = timeline([
    row(1, b, 'buy', 0.006), row(1, b, 'buy', 0.006),
    row(1, a, 'buy', 0.001), row(1, c, 'buy', 1),
    row(2, a, 'buy', 0.01), row(2, a, 'buy', 0.02), row(2, c, 'buy', 0.004),
    row(2, d, 'sell', 1000),
  ]);
  const all = buyersSnapshot(frames, 1);
  assert.deepEqual([all.mode, all.count, all.total, all.buys, all.excludedUsd], ['buyers', 3, 3, 7, 0]);
  const shown = buyersSnapshot(frames, 1, null, 0.01);
  assert.deepEqual([shown.count, shown.total, shown.buys, shown.usd, shown.excludedUsd], [2, 3, 3, 1.03, 0.012]);
  assert.deepEqual(shown.nodes, [
    { address: c, side: 'buy', usd: 1, buys: 1, active: true },
    { address: a, side: 'buy', usd: 0.03, buys: 2, active: true },
  ]);
  assert.deepEqual(shown.trades.map((t) => t.usd), [0.02, 0.01]);
  assert.deepEqual(buyersSnapshot(frames, 1, null, 2).nodes, []);
  assert.deepEqual(buyersSnapshot(frames, 1), all);
});

test('Buyers count only past purchases, retain sellers across gaps and respect the isolated group', () => {
  const { frames, firstBuys } = timeline([
    row(1, c, 'sell', 4), row(2, a, 'buy', 1), row(2, b, 'buy', 2),
    row(4000, a, 'sell', 7), row(4000, d, 'sell', 3), row(4001, d, 'buy', 5),
  ]);
  const sellers = groupAt(frames, { side: 'sell', time: 4000 });
  assert.equal(buyersSnapshot(frames, 0).total, 0);
  const earlier = buyersSnapshot(frames, 2, sellers);
  assert.deepEqual(earlier.nodes, [{ address: a, side: 'sell', usd: 1, buys: 1, active: true }]);
  assert.equal(earlier.total, 1);
  assert.deepEqual(earlier.trades, []);
  assert.deepEqual(buyersSnapshot(frames, 3, sellers).nodes.map((n) => n.address), [d, a]);
  assert.equal(buyersSnapshot(frames, 1, sellers).nodes[0].active, true);
  assert.deepEqual(fundingTargets(earlier, firstBuys), [{ address: a, before: 2 }]);
});

test('Buyers show sales and small rebuys without changing qualifying spend or first funding cutoffs', () => {
  const { frames, firstBuys } = timeline([
    row(1, a, 'buy', 0.001), row(2, a, 'buy', 2), row(3, a, 'sell', 20),
    row(4, b, 'sell', 100), row(5, a, 'buy', 0.001), row(6, a, 'buy', 3),
  ]);
  const view = (index) => buyersSnapshot(frames, index, null, 1);
  assert.equal(firstBuys.get(a), 1);
  assert.equal(view(0).count, 0);
  assert.deepEqual(view(5).nodes, [{ address: a, side: 'buy', active: true, usd: 5, buys: 2 }]);
  assert.deepEqual(view(4).nodes, [{ address: a, side: 'buy', active: true, usd: 2, buys: 1 }]);
  assert.deepEqual(view(4).trades, []);
  assert.equal(view(3).total, 1);
  assert.deepEqual(view(3).nodes, [{ address: a, side: 'sell', active: false, usd: 2, buys: 1 }]);
  assert.deepEqual(view(2).nodes, [{ address: a, side: 'sell', active: true, usd: 2, buys: 1 }]);
  assert.deepEqual(view(1).nodes, [{ address: a, side: 'buy', active: true, usd: 2, buys: 1 }]);
});

test('All modes mark a mixed second regardless of row order, then reset on the next wallet trade', () => {
  const mixed = [row(1, a, 'sell', 3, 2), row(1, a, 'buy', 4, 8), row(1, a, 'buy', 0.01, 1)];
  for (const rows of [mixed, mixed.slice().reverse()]) {
    const { frames, positions } = timeline([
      ...rows, row(2, b, 'sell', 100), row(3, a, 'sell', 2, 1),
      row(4, a, 'sell', 1, 1), row(4, a, 'buy', 0.01, 1),
    ]);
    const group = new Set([a]);
    for (const node of [
      (i) => buyersSnapshot(frames, i, group, 1).nodes[0],
      (i) => holdingsSnapshot(frames, positions, i, group).nodes[0],
      (i) => snapshot(frames, i, group).nodes[0],
    ]) {
      assert.deepEqual([0, 1, 2, 3].map((i) => node(i).side), ['both', 'both', 'sell', 'both']);
      assert.deepEqual([0, 1, 2, 3].map((i) => node(i).active), [true, false, true, true]);
    }
    assert.equal(buyersSnapshot(frames, 3, group, 1).usd, 4);
  }
});

test('Depth counts trading seconds and follows each position peak through a partial sale, exit and rebuy', () => {
  const { frames, positions } = timeline([
    row(1, a, 'buy', 1, 6), row(1, a, 'buy', 2, 2),
    row(2, a, 'sell', 20, 5), row(2, a, 'buy', 0.001, 1),
    row(3, a, 'buy', 0.001, 2), row(4, a, 'buy', 5, 10),
    row(5, a, 'sell', 8, 16), row(6, a, 'sell', 1, 1),
    row(7, a, 'buy', 2, 4), row(8, a, 'sell', 1, 3), row(100, b, 'sell', 30, 8),
  ]);
  const metric = (view, index) => {
    const { activeSeconds, soldFraction } = withDepth(view, positions, index).nodes.find(n => n.address === a);
    return [activeSeconds, soldFraction];
  };
  const depth = (i) => metric(buyersSnapshot(frames, i, null, 1), i);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7, 8].map(depth), [
    [1, 0], [2, 0.5], [3, 0.25], [4, 0], [5, 1], [6, 1], [7, 0], [8, 0.75], [8, 0.75],
  ]);
  assert.deepEqual(metric(snapshot(frames, 8, null, a), 8), [8, 0.75]);
  assert.deepEqual(metric(holdingsSnapshot(frames, positions, 4, null, a), 4), [5, 1]);
  assert.deepEqual(metric(snapshot(frames, 1), 1), [2, 0.5]);
  assert.deepEqual(depth(0), [1, 0]);
});

test('Depth leaves unknown balances unknown and never treats a tiny remainder as a full exit', () => {
  const { frames, positions } = timeline([
    row(1, a, 'sell', 50, 5), row(1, b, 'sell', 1, 3), row(1, b, 'buy', 1, 3),
    row(1, c, 'buy', 1, 1), row(1, c, 'buy', 1, 1e-20),
    row(2, c, 'sell', 2, 1), row(3, d, 'buy', 2, 2), row(4, a, 'buy', 5, 1),
  ]);
  const source = snapshot(frames, 0, null, d);
  const { nodes } = withDepth(source, positions, 0);
  assert.ok(source.nodes.every(n => !('soldFraction' in n) && !('activeSeconds' in n)));
  for (const address of [a, b, d]) {
    const node = nodes.find(n => n.address === address);
    assert.equal(node.soldFraction, null);
    assert.equal(node.activeSeconds, address === d ? 0 : 1);
  }
  const tiny = withDepth(holdingsSnapshot(frames, positions, 1), positions, 1).nodes[0];
  assert.equal(tiny.amount, 1e-20);
  assert.ok(tiny.soldFraction > 0.999 && tiny.soldFraction < 1);
  const rebuy = withDepth(buyersSnapshot(frames, 3), positions, 3).nodes.find(n => n.address === a);
  assert.equal(rebuy.activeSeconds, 2);
  assert.equal(rebuy.soldFraction, 0);
});

test('First observed buys grow outwards even when a larger buyer arrives first or a wallet sells before buying', () => {
  const { frames, positions, firstBuys } = timeline([
    row(1, a, 'buy', 500), row(1, d, 'sell', 20),
    row(2, c, 'buy', 1), row(2, b, 'buy', 20),
    row(3, d, 'buy', 200), row(4, a, 'sell', 2, 1),
  ]);
  const arrivals = replayLayout(firstBuys);
  assert.deepEqual(arrivals, replayLayout(new Map([...firstBuys].reverse())));
  const graph = view => tradeGraph(withDepth(view, positions, atTime(frames, view.time)), mint, 'TKN', 1, null, arrivals);
  const radius = (id, view) => {
    const [x, y] = graph(view).nodes.find(n => n.id === id).tradePosition;
    return Math.hypot(x / 1.16, y);
  };
  const all = buyersSnapshot(frames, 3);
  assert.ok(radius(a, all) < radius(b, all));
  assert.ok(Math.abs(radius(b, all) - radius(c, all)) < 1e-9);
  assert.ok(radius(c, all) < radius(d, all));
  assert.ok(radius(d, snapshot(frames, 0)) > radius(d, all));
  assert.equal(radius(d, holdingsSnapshot(frames, positions, 0, null, d)), radius(d, snapshot(frames, 0)));
  assert.equal(radius(b, buyersSnapshot(frames, 1, new Set([b]), 10)), radius(b, all));
  assert.equal(radius(a, holdingsSnapshot(frames, positions, 3)), radius(a, all));
  assert.equal(radius(a, buyersSnapshot(frames, 0)), radius(a, all));
  assert.equal(graph(buyersSnapshot(frames, 0)).nodes.length, 2);
});

test('One mixed dot has no invented direction, turns orange on a sale and returns to green on a buy', () => {
  const { frames, positions, firstBuys } = timeline([
    row(1, a, 'buy', 50, 10), row(1, a, 'sell', 2, 1),
    row(2, a, 'sell', 10, 2), row(3, a, 'buy', 0.001, 1),
  ]);
  const arrivals = replayLayout(firstBuys);
  const graph = view => tradeGraph(withDepth(view, positions, atTime(frames, view.time)), mint, 'TKN', 1, null, arrivals);
  for (const view of [
    i => snapshot(frames, i), i => holdingsSnapshot(frames, positions, i), i => buyersSnapshot(frames, i, null, 1),
  ]) {
    const mixed = graph(view(0));
    assert.equal(mixed.nodes.length, 2);
    assert.ok(mixed.nodes[1].tradeSplit && mixed.nodes[1].tradeActive);
    assert.deepEqual(mixed.links, []);
    const sold = graph(view(1)).nodes[1], bought = graph(view(2)).nodes[1];
    assert.equal(sold.tradeSplit, false);
    assert.equal(sold.tradeColor, '#ff8534');
    assert.equal(bought.tradeColor, '#3bff84');
    assert.deepEqual(sold.tradePosition.slice(0, 2), bought.tradePosition.slice(0, 2));
    assert.deepEqual(mixed.nodes[1].tradePosition.slice(0, 2), bought.tradePosition.slice(0, 2));
    assert.ok(sold.tradePosition[2] < mixed.nodes[1].tradePosition[2]);
  }
});

test('Buyers show the full crowd in 3D and keep the same dots in place across thresholds and modes', () => {
  const wallets = Array.from({ length: 1812 }, (_, i) => 'buyer' + i);
  const { frames, positions, firstBuys } = timeline(wallets.map((id, i) => row(1, id, 'buy', i < 47 ? 1 : 0.002)));
  const arrivals = replayLayout(firstBuys);
  const graph = (view) => tradeGraph(withDepth(view, positions, 0), mint, 'TKN', 1.85, null, arrivals);
  const all = graph(buyersSnapshot(frames, 0));
  const shown = graph(buyersSnapshot(frames, 0, null, 0.01));
  assert.equal(all.buyers, true);
  assert.equal(all.nodes.length, 1813);
  assert.equal(shown.nodes.length, 48);
  assert.deepEqual(all.links, []);
  assert.deepEqual(routeIds(all), [all.root]);
  assert.ok(all.nodes.filter((n) => n.tradeCurrent).length <= 6);
  assert.ok(all.nodes[1].tradeSize > all.nodes.at(-1).tradeSize);
  assert.equal(all.nodes[1].tradeSize, shown.nodes[1].tradeSize);
  const point = (model) => layout(model, 1).get(wallets[0]);
  assert.deepEqual(point(all), point(shown));
  assert.deepEqual(point(all), point(graph(snapshot(frames, 0))));
  assert.deepEqual(point(all), point(graph(holdingsSnapshot(frames, positions, 0))));
});

test('Holdings persist across gaps, shrink on partial sales, exit, re-enter and rewind', () => {
  const { frames, positions, firstBuys } = timeline([
    row(1, a, 'buy', 4, 10),
    row(3600, b, 'buy', 80, 6),
    row(3601, a, 'sell', 8, 7),
    row(3602, a, 'sell', 12, 4),
    row(3603, a, 'buy', 1, 20),
  ]);
  const view = (index, selected) => holdingsSnapshot(frames, positions, index, null, selected);
  assert.equal(view(4).maxPosition, 20);
  assert.deepEqual(view(4).nodes[0], { address: a, amount: 20, side: 'buy', active: true, rank: 1 });
  assert.deepEqual(view(1).nodes, [
    { address: a, amount: 10, rank: 1, side: 'buy', active: false },
    { address: b, amount: 6, rank: 2, side: 'buy', active: true },
  ]);
  assert.equal(view(2).mode, 'holdings');
  assert.equal(view(2).maxPosition, 10);
  assert.deepEqual(view(2).nodes[1], { address: a, amount: 3, rank: 2, side: 'sell', active: true });
  assert.equal(view(3).count, 1);
  assert.equal(view(3).nodes.length, 1);
  assert.deepEqual(view(3, a).nodes.at(-1), {
    address: a, amount: 0, rank: null, side: 'sell', active: true, pinned: true,
  });
  assert.deepEqual(view(0, b).nodes.at(-1), {
    address: b, amount: 0, rank: null, side: null, active: false, pinned: true,
  });
  const arrivals = replayLayout(firstBuys);
  const graph = i => tradeGraph(withDepth(view(i, a), positions, i), mint, 'TKN', 1, null, arrivals);
  const exited = graph(3);
  assert.equal(exited.nodes.at(-1).metricLabel, 'No open position');
  assert.ok(!exited.links.some((l) => l.source === a || l.target === a));
  assert.equal(view(4, a).nodes.length, 2);
  const point = (i) => layout(graph(i), 1).get(a);
  for (const i of [1, 2, 3, 4]) assert.deepEqual(point(i).toArray().slice(0, 2), point(0).toArray().slice(0, 2));
  assert.ok(point(3).z < point(2).z);
  assert.ok(point(4).z > point(3).z);
});

test('Holdings net swaps per wallet and second before clamping, independent of pool order', () => {
  const { frames, positions } = timeline([
    row(1, a, 'sell', 8, 11),
    row(1, a, 'buy', 2, 7),
    row(1, b, 'buy', 1, 7),
    row(1, b, 'sell', 4, 11),
    row(2, a, 'sell', 9, 2),
    row(2, b, 'buy', 1, 7),
    row(2, a, 'buy', 11, 7),
    row(2, b, 'sell', 7, 2),
    row(2, c, 'buy', 100, 50),
  ]);
  assert.equal(positions.get(a).length, 2);
  const start = holdingsSnapshot(frames, positions, 0);
  assert.equal(start.count, 0);
  assert.equal(start.maxPosition, 0);
  const group = groupAt(frames, { time: 1, side: 'sell' });
  const isolated = holdingsSnapshot(frames, positions, 1, group, c);
  assert.equal(isolated.count, 2);
  assert.equal(isolated.maxPosition, 50);
  assert.deepEqual(isolated.nodes, [
    { address: a, amount: 5, rank: 1, side: 'both', active: true },
    { address: b, amount: 5, rank: 2, side: 'both', active: true },
  ]);
  assert.deepEqual(isolated.trades, snapshot(frames, 1, group).trades);
  assert.deepEqual(isolated.trades.map((t) => t.usd), [11, 9, 7, 1]);
});

test('Decimal exits leave no phantom balances and tiny token positions survive', () => {
  const { frames, positions } = timeline([
    row(1, b, 'buy', 1, 0.1),
    row(2, b, 'buy', 1, 0.2),
    row(2, a, 'buy', 1, 0.3),
    row(3, a, 'buy', 1, 1e-9),
    row(4, b, 'sell', 1, 0.3),
    row(4, a, 'sell', 1, 0.3),
  ]);
  assert.deepEqual(holdingsSnapshot(frames, positions, 1).nodes.map((n) => n.address), [a, b]);
  assert.deepEqual(holdingsSnapshot(frames, positions, 3).nodes, [
    { address: a, amount: 1e-9, rank: 1, side: 'sell', active: true },
  ]);
});

test('Top 100 breaks ties by address and keeps the selected rank outside the cutoff', () => {
  const wallets = Array.from({ length: 104 }, (_, i) => String(i).padStart(3, '0'));
  const last = wallets.at(-1);
  const { frames, positions } = timeline([
    ...wallets.map((address, i) => row(1, address, 'buy', i + 1, 5)).reverse(),
    row(2, last, 'buy', 2, 1),
  ]);
  const full = holdingsSnapshot(frames, positions, 0);
  assert.equal(full.count, 104);
  assert.deepEqual(full.nodes.map((n) => n.address), wallets.slice(0, 100));
  assert.deepEqual(holdingsSnapshot(frames, positions, 0, null, wallets[99]), full);
  const pinned = holdingsSnapshot(frames, positions, 0, null, last);
  assert.equal(pinned.count, 104);
  assert.deepEqual(pinned.nodes.slice(0, 100), full.nodes);
  assert.deepEqual(pinned.nodes[100], {
    address: last, amount: 5, rank: 104, side: 'buy', active: true, pinned: true,
  });
  const next = holdingsSnapshot(frames, positions, 1, null, last);
  assert.equal(next.nodes.length, 100);
  assert.deepEqual(next.nodes[0], { address: last, amount: 6, rank: 1, side: 'buy', active: true });
  const isolated = holdingsSnapshot(frames, positions, 0, new Set([last, wallets[100]]), last);
  assert.deepEqual(isolated.nodes.map((n) => n.rank), [1, 2]);
  assert.equal(isolated.nodes[1].address, last);
});

test('Buying wallet funding checks the 100 largest qualifying spends, using unfiltered first buys', () => {
  const wallets = Array.from({ length: 102 }, (_, i) => 'buyer' + i);
  const { frames, positions, firstBuys } = timeline([
    row(5, wallets[101], 'buy', 0.001, 1), row(6, wallets[100], 'sell', 200, 5),
    ...wallets.map((address, i) => row(10, address, 'buy', i + 1)),
    row(20, wallets[101], 'sell', 300, 11),
  ]);
  const targets = (minimum) => fundingTargets(
    withDepth(buyersSnapshot(frames, 3, null, minimum), positions, 3), firstBuys);
  assert.deepEqual(targets(1), wallets.slice(2).reverse().map(address => ({
    address, before: address === wallets[101] ? 5 : 10,
  })));
  assert.deepEqual(targets(102), [{ address: wallets[101], before: 5 }]);
  assert.deepEqual(targets(103), []);
  assert.deepEqual(fundingTargets(buyersSnapshot(frames, 1, null, 1), firstBuys), []);
});

test('Funding targets include the ranked top 100, excluding extra pins and Activity', () => {
  const wallets = Array.from({ length: 101 }, (_, i) => String(i).padStart(3, '0'));
  const { frames, positions, firstBuys } = timeline(wallets.map((id) => row(10, id, 'buy', 1)));
  const pinned = holdingsSnapshot(frames, positions, 0, null, wallets[100]);
  assert.deepEqual(fundingTargets(pinned, firstBuys),
    wallets.slice(0, 100).map((address) => ({ address, before: 10 })));
  assert.deepEqual(fundingTargets(snapshot(frames, 0), firstBuys), []);
});

const checkedHolder = ({ address, before }) => ({ address, before, checked: true, limited: false });
const payment = (from, to, blockTime = 5) =>
  ({ from, to, blockTime, signature, slot: blockTime * 2, lamports: 1_000_000, batchSize: 1 });

test('Funding follows first loaded buys across exits, re-entry, rewind and isolated groups', () => {
  const { frames, positions, firstBuys } = timeline([
    row(8, a, 'sell', 1), row(10, a, 'buy', 1), row(20, b, 'buy', 2),
    row(30, a, 'sell', 1), row(40, a, 'buy', 1), row(40, c, 'buy', 1),
  ]);
  const targets = (index, group) =>
    fundingTargets(holdingsSnapshot(frames, positions, index, group, a), firstBuys);
  assert.deepEqual(targets(0), []);
  assert.deepEqual(targets(2), [{ address: a, before: 10 }, { address: b, before: 20 }]);
  assert.deepEqual(fundingSnapshot(targets(2), null),
    { groups: [], total: 2, checked: 0, limited: 0, missing: 2, failed: 0 });
  const report = {
    holders: targets(2).map(checkedHolder),
    payments: [payment(d, a), payment(d, b, 15)],
    partial: false,
  };
  const project = (index, group) => fundingSnapshot(targets(index, group), report);
  assert.equal(project(4).missing, 1);
  assert.equal(project(4).groups.length, 1);
  const isolated = groupAt(frames, { time: 40, side: 'buy' });
  assert.deepEqual(project(4, isolated),
    { groups: [], total: 2, checked: 1, limited: 0, missing: 1, failed: 0 });
  assert.deepEqual(project(3).groups, []);
  assert.deepEqual(project(2).groups[0].payments, report.payments);
  assert.deepEqual(project(1).groups, []);
});

test('Funding excludes stale cutoffs, unchecked histories, self payments and late transfers', () => {
  const targets = [a, b, c, d].map((address) => ({ address, before: 10 }));
  const holders = targets.map(checkedHolder);
  holders[0].limited = true;
  holders[2].checked = false;
  holders[3].before = 11;
  const report = {
    holders, partial: true,
    payments: [
      payment(other, a), payment(other, c), payment(other, d),
      payment(other, b, 10), payment(other, b, 11), payment(other, b, null),
      payment(a, a), payment(a, b), payment(a, b, 6),
    ],
  };
  assert.deepEqual(fundingSnapshot(targets, report),
    { groups: [], total: 4, checked: 2, limited: 1, missing: 1, failed: 1 });
});

test('Funding keeps the latest payment per sender and holder, with labelled services last', () => {
  const targets = [a, b, c].map((address) => ({ address, before: 10 }));
  const latest = { ...payment(d, a, 8), slot: 17 };
  const report = {
    holders: targets.map(checkedHolder), partial: false,
    payments: [
      ...[a, b, c].map((id) => payment(RAY_V4, id)),
      payment(other, a), payment(other, c), payment(mint, a), payment(mint, b),
      latest, payment(d, a, 8), { ...payment(d, a), batchSize: 4 }, payment(d, b), payment(d, c),
    ],
  };
  const { groups } = fundingSnapshot(targets, report);
  assert.deepEqual(groups.map((group) => group.address), [d, mint, other, RAY_V4]);
  assert.deepEqual(groups[0], {
    address: d, service: null, batch: true, payments: [latest, payment(d, b), payment(d, c)],
  });
  assert.equal(groups[3].service, 'Raydium V4 authority');
  assert.equal(groups[3].batch, false);
});

test('Replay recognizes exact service addresses even without a local brand icon', () => {
  const exchange = '5tzFkiKscXHK5ZXCGbXZxdw7gTjjD1mBwuoFbhUvuAi9';
  const solver = 'F7p3dFrjRTbtRp8FRF6qHLomXbKRBzpvBLjtQcfcgmNe';
  assert.equal(infrastructure(exchange).brand, 'binance');
  assert.equal(infrastructure(solver).name, 'Relay: Solver');
  assert.equal(infrastructure(solver).brand, null);
  assert.equal(infrastructure(solver.slice(0, -1) + '1'), null);
  const targets = [a, b].map(address => ({ address, before: 10 }));
  const { groups } = fundingSnapshot(targets, {
    holders: targets.map(checkedHolder),
    payments: [payment(solver, a), payment(solver, b)],
  });
  assert.equal(groups[0].service, 'Relay: Solver');
});

test('Shared funders preserve holder and buyer positions, elevating only standalone senders by recipient count', () => {
  const { frames, positions, firstBuys } = timeline([a, b, c].map((id) => row(15, id, 'buy', 1, 4)));
  const arrivals = replayLayout(firstBuys);
  const sources = [
    { address: d, payments: [payment(d, a), payment(d, b)] },
    { address: b, payments: [payment(b, a), payment(b, c)] },
  ];
  for (const view of [holdingsSnapshot(frames, positions, 0), buyersSnapshot(frames, 0)]) {
    const project = (groups) => tradeGraph(withDepth(view, positions, 0), mint, 'TKN', 1.7, groups, arrivals);
    const normal = project(null);
    const graph = project(sources);
    const locations = layout(graph, 0.72);
    for (const [id, p] of layout(normal, 0.72)) assert.deepEqual(locations.get(id), p);
    assert.equal(graph.nodes.length, normal.nodes.length + 1);
    assert.deepEqual(graph.nodes.filter(n => n.fundingSource).map(n => n.id), [b, d]);
    assert.deepEqual(graph.links.map(l => [l.source, l.target]), [[d, a], [d, b], [b, a], [b, c]]);
    assert.ok(graph.links.every(l => l.funding && l.dir === 'link'));
    assert.deepEqual(routeIds(graph), [graph.root]);
    assert.ok(locations.get(d).z > locations.get(b).z);
    const more = project([{ address: d, payments: [...sources[0].payments, payment(d, c)] }]);
    assert.ok(layout(more, 0.72).get(d).z > locations.get(d).z);
    // Empty scan results must not draw market spokes as if they were evidence.
    assert.deepEqual(project([]).links, []);
  }
  assert.ok(!tradeGraph(snapshot(frames, 0), mint, 'TKN', 1.7, sources, arrivals).links.some(l => l.funding));
});

test('3D Replay fixes ring position across sales and shares depth across views at the same second', () => {
  const { frames, positions, firstBuys } = timeline([
    row(3, a, 'buy', 5, 10),
    row(4, b, 'sell', 500, 8),
    row(5, a, 'sell', 35, 7),
  ]);
  const arrivals = replayLayout(firstBuys);
  const graph = (i, view = snapshot(frames, i), stretch = 1) =>
    tradeGraph(withDepth(view, positions, i), mint, 'TKN', stretch, null, arrivals);
  const current = graph(1), after = graph(2);
  const { root, links, nodes } = current;
  assert.equal(current.tradeReplay, true);
  assert.equal(nodes[0].address, mint);
  assert.deepEqual(routeIds(current), [root]);
  assert.deepEqual(links.map((l) => [l.source, l.target]), [[b, root], [root, a]]);
  assert.notDeepEqual(layout(current, 1).get(a), layout(current, 1).get(b));
  assert.ok(nodes[1].tradeCurrent && !nodes[2].tradeCurrent);
  assert.ok(nodes[1].tradeSize > nodes[2].tradeSize);
  assert.deepEqual([after.links[0].source, after.links[0].target], [a, root]);
  assert.equal(after.nodes[1].metricLabel, '$40.00 / 60s');
  assert.equal(after.nodes[1].parent, root);
  const holdings = (i) => holdingsSnapshot(frames, positions, i);
  for (const stretch of [1, 1.85]) {
    const point = (i, view) => layout(graph(i, view, stretch), 1).get(a);
    const origin = point(0);
    assert.deepEqual(point(1), origin);
    assert.ok(point(2).z < origin.z);
    for (const i of [0, 1, 2]) {
      assert.deepEqual(point(i).toArray().slice(0, 2), origin.toArray().slice(0, 2));
      assert.deepEqual(point(i, holdings(i)), point(i));
      assert.deepEqual(point(i, buyersSnapshot(frames, i)), point(i));
    }
  }
  const idle = graph(1, holdings(1));
  const partial = graph(2, holdings(2));
  assert.equal(idle.links[0].passive, true);
  assert.equal(partial.links[0].passive, false);
  assert.ok(partial.nodes[1].tradeSize < idle.nodes[1].tradeSize);
  assert.equal(partial.nodes[1].metricLabel, '#1 · 3 tokens');
});

test('A holder rises with trading seconds, then drops on a partial sale and further on an exit', () => {
  const { frames, positions, firstBuys } = timeline([
    row(1, a, 'buy', 1, 4), row(2, a, 'buy', 1, 4), row(2, a, 'buy', 1, 2),
    row(3, b, 'buy', 10, 3), row(4, a, 'sell', 2, 5), row(5, a, 'sell', 4, 5),
  ]);
  const arrivals = replayLayout(firstBuys);
  const depth = i => {
    const view = withDepth(buyersSnapshot(frames, i), positions, i);
    return layout(tradeGraph(view, mint, 'TKN', 1, null, arrivals), 1).get(a).z;
  };
  assert.ok(depth(1) > depth(0));
  assert.equal(depth(2), depth(1));
  assert.ok(depth(3) < depth(2));
  assert.ok(depth(4) < depth(3));
});

test('3D Replay never invents swaps when a selected group has no recent activity', () => {
  const empty = tradeGraph({ nodes: [] }, mint, 'TKN');
  assert.equal(empty.nodes.length, 1);
  assert.deepEqual(empty.links, []);
  assert.deepEqual(routeIds(empty), [empty.root]);
});

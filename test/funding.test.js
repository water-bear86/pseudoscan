import test from 'node:test';
import assert from 'node:assert/strict';
import { traceFunding, FundingError } from '../server/funding.js';
import { createReplayFunding, validReplayFunding } from '../server/replayFunding.js';
import { SYSTEM_PROGRAM } from '../server/transfers.js';
import { createApi } from '../server/plugin.js';
import { Readable } from 'node:stream';

const key = suffix => '1'.repeat(31) + suffix;
const sig = suffix => '1'.repeat(63) + suffix;
const mint = key('M'), creator = key('A'), funder = key('B'), peer = key('C');
const rpc = 'https://example.invalid';
const trace = () => traceFunding(mint, sig('A'), rpc);

function tx(slot, signature, signer, others, instructions) {
  return {
    slot, blockTime: 1700000000 + slot, meta: { err: null },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [signer, ...others].map(pubkey => ({ pubkey, signer: signer === pubkey })),
        instructions,
      },
    },
  };
}

// Synthetic participants with the Meteora DBC creation payload from creators.test.js.
function launch(address = creator, slot = 100, token = mint, signature = sig('A')) {
  return tx(slot, signature, address, [token], [{
    programId: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN',
    accounts: [funder, funder, address, token, ...Array(12).fill(funder)],
    data: 'jkj8QSfXYaQPmT1XFdbEfZ4MGYW2pDP2EfPYuDc4FDnuvA8CpREEJmpYqVvXdaTsS16mnVdyc2TSZh3KzotJ2GWJhHmzNfyZKTfFeoapyXfohYKhNwoywAfSAAtUP4DFiH2pG66CEXXFqhWCWomCD249K7CoisjiMF5VFE5kcsVS',
  }]);
}

function transfer(to = creator, slot = 40, signature = sig('B'), from = funder) {
  const row = {
    fromUserAccount: from, toUserAccount: to, slot, signature, type: 'transfer',
    amount: '1500000000', decimals: 9, mint: 'So11111111111111111111111111111111111111111',
  };
  const receipt = tx(slot, signature, from, [to], [{
    programId: SYSTEM_PROGRAM,
    parsed: { type: 'transfer', info: { source: from, destination: to, lamports: Number(row.amount) } },
  }]);
  return { row, receipt };
}

function mock(t, { seed = launch(), incoming = [transfer()], outgoing = [], history = {} } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    const { method, params: [id, opts] } = JSON.parse(options.body);
    calls.push({ method, id, opts });
    let result;
    if (method === 'getTransaction')
      result = id === sig('A') ? seed : incoming.find(item => item.row.signature === id)?.receipt;
    if (method === 'getTransfersByAddress')
      result = { data: opts.direction === 'in' ? incoming.map(item => item.row)
        : outgoing.filter(item => opts.sortOrder === 'desc' ? item.row.slot < 40 : item.row.slot >= 40)
          .map(item => item.row) };
    if (method === 'getTransactionsForAddress')
      result = { data: history[id] };
    return Response.json({ result });
  });
  return calls;
}

test('only verified results are cached and simultaneous lookups share a single trace', async t => {
  const seed = launch();
  const calls = mock(t, { seed });
  const api = createApi({ hosted: true });
  async function query() {
    const req = Readable.from([Buffer.from(JSON.stringify({ mint, signature: sig('A') }))]);
    Object.assign(req, { headers: {}, socket: {}, method: 'POST', url: '/api/funding' });
    const res = { setHeader(k, v) { this[k] = v; }, end(body) { this.data = JSON.parse(body); } };
    await api(req, res);
    return res;
  }
  seed.meta.err = { failure: true };
  assert.equal((await query()).statusCode, 422);
  seed.meta.err = null;
  const [first, simultaneous] = await Promise.all([query(), query()]);
  assert.equal(first.statusCode, 200);
  assert.equal(first.data.funding.address, funder);
  assert.equal(first['X-Pseudo-Cache'], 'MISS');
  assert.equal(simultaneous['X-Pseudo-Cache'], 'SHARED');
  assert.equal((await query())['X-Pseudo-Cache'], 'HIT');
  assert.equal(calls.filter(c => c.id === sig('A')).length, 2);
});

test('signed pre-launch funding finds other named launch signers both before and after the payment', async t => {
  const older = transfer(peer, 33, sig('C'));
  const newer = transfer(key('D'), 55, sig('D'));
  const calls = mock(t, {
    outgoing: [older, newer, transfer(peer, 74, sig('E')), transfer()],
    history: {
      [peer]: [older.receipt, launch(peer, 34, key('P'), sig('P'))],
      [key('D')]: [newer.receipt, launch(key('D'), 60, key('Q'), sig('Q'))],
    },
  });
  const report = await trace();
  assert.equal(report.creator, creator);
  assert.equal(report.funding.address, funder);
  assert.equal(report.funding.lamports, '1500000000');
  assert.equal(report.funding.signature, sig('B'));
  assert.equal(report.total, 2);
  assert.equal(report.checked, 2);
  assert.deepEqual(report.peers.map(p => [p.address, p.signature, p.launch.signature, p.launch.platform]), [
    [peer, sig('C'), sig('P'), 'Meteora DBC'], [key('D'), sig('D'), sig('Q'), 'Meteora DBC'],
  ]);
  assert.equal(report.partial, false);
  assert.ok(calls.every(c => c.opts.commitment === 'finalized'));
  assert.deepEqual(calls.find(c => c.opts.direction === 'in').opts.filters.slot, { lt: 100 });
});

test('seed requires a matching signed launch receipt and valid input', async t => {
  const seed = launch();
  seed.transaction.message.accountKeys[0].signer = false;
  const calls = mock(t, { seed });
  await assert.rejects(traceFunding('x', sig('A'), rpc), { status: 400 });
  assert.equal(calls.length, 0);
  await assert.rejects(trace(), e => e instanceof FundingError && e.status === 422);
  assert.equal(calls.length, 1);
});

test('dust, same-slot transfers, spoofed program, unsigned source and failed receipts are not funding', async t => {
  const dust = transfer(creator, 10, sig('C'));
  dust.row.amount = '1';
  const bad = transfer(creator, 12, sig('D'));
  bad.receipt.transaction.message.instructions[0].programId = peer;
  const unsigned = transfer(creator, 13, sig('E'));
  unsigned.receipt.transaction.message.accountKeys[0].signer = false;
  const failed = transfer(creator, 14, sig('F'));
  failed.receipt.meta.err = 'failed';
  mock(t, { incoming: [dust, bad, unsigned, failed, transfer(creator, 100)] });
  const result = await trace();
  assert.equal(result.funding, null);
  assert.deepEqual(result.peers, []);
  assert.equal(result.partial, true);
});

test('an indexed transfer requires the signed payment and a strictly later launch by that recipient', async t => {
  const one = transfer(peer, 48, sig('C')), two = transfer(key('D'), 49, sig('D'));
  const wrongAmount = transfer(key('D'), 49, sig('D'));
  wrongAmount.receipt.transaction.message.instructions[0].parsed.info.lamports += 1;
  const unsigned = launch(peer, 51, key('U'), sig('U'));
  unsigned.transaction.message.accountKeys[0].signer = false;
  mock(t, {
    outgoing: [one, two],
    history: {
      [peer]: [one.receipt, launch(peer, 48, key('P'), sig('P')), launch(), unsigned],
      [key('D')]: [wrongAmount.receipt, launch(key('D'), 55, key('Q'), sig('Q'))],
    },
  });
  const result = await trace();
  assert.deepEqual(result.peers, []);
  assert.equal(result.checked, 1);
  assert.equal(result.total, 2);
  assert.equal(result.partial, true);
});

test('known exchange payouts show the receipt and stop before clustering customers', async t => {
  const exchange = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const calls = mock(t, { incoming: [transfer(creator, 40, sig('B'), exchange)] });
  const report = await trace();
  assert.equal(report.funding.service, 'Binance 3');
  assert.equal(report.checked, 0);
  assert.equal(calls.length, 3);
});

const holders = [creator, peer].map(address => ({ address, before: 1700000100 }));

function replayScan(rows, failed = new Set()) {
  const calls = [];
  const progress = [];
  const scan = createReplayFunding(async (method, [id, opts], endpoint, { signal }) => {
    calls.push({ method, id, opts, endpoint, signal });
    if (failed.has(id)) throw new Error('private provider details');
    if (method === 'getTransfersByAddress')
      return { data: rows.filter(item => item.row.toUserAccount === id).map(item => item.row) };
    if (method === 'getTransaction') return rows.find(item => item.row.signature === id)?.receipt;
    throw new Error('Unexpected method');
  });
  return {
    calls, progress,
    run: (input = holders) => scan({ holders: input, onProgress: pg => progress.push(pg) }),
  };
}

test('replay validates public keys, unique holders, seconds and both scan bounds', () => {
  const symbols = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const many = Array.from({ length: 101 }, (_, i) => ({
    address: '1'.repeat(30) + symbols[Math.floor(i / 20)] + symbols[i % 20], before: 1700000100,
  }));
  assert.equal(validReplayFunding({ mint, holders: many.slice(0, 100) }), true);
  assert.equal(validReplayFunding({ mint, holders }), true);
  assert.equal(validReplayFunding({ mint: 'bad', holders }), false);
  for (const input of [null, [holders[0]], [holders[0], holders[0]], [holders[0], null],
    [...holders, { address: 'bad', before: 123 }], many])
    assert.equal(validReplayFunding({ mint, holders: input }), false);
  for (const before of [0, -1, '1', 3.5, Date.now(), Math.ceil(Date.now() / 1000) + 60])
    assert.equal(validReplayFunding({ mint, holders: [{ address: creator, before }, holders[1]] }), false);
});

test('replay reads one finalized page per cutoff, then only receipts for exact shared senders', async () => {
  const recent = transfer(creator, 70, sig('D'));
  const other = transfer(peer, 50, sig('C'));
  const dust = transfer(peer, 55, sig('E'), key('F'));
  dust.row.amount = '999999';
  const unrelated = transfer(creator, 57, sig('F'), key('F'));
  const { calls, run, progress } = replayScan([recent, recent, other, unrelated, unrelated, dust]);
  const result = await run();
  assert.equal(result.partial, false);
  assert.deepEqual(result.holders, holders.map(h => ({ ...h, checked: true, limited: false })));
  assert.deepEqual(result.payments, [recent, other].map(({ row, receipt }) => ({
    from: funder, to: row.toUserAccount, signature: row.signature, slot: row.slot,
    blockTime: receipt.blockTime, lamports: row.amount, batchSize: 1,
  })));
  assert.deepEqual(calls.map(c => c.id), [creator, peer, sig('D'), sig('C')]);
  assert.ok(calls.every(c => c.endpoint === undefined && c.signal && c.opts.commitment === 'finalized'));
  assert.deepEqual(calls[0].opts, {
    direction: 'in', mint: recent.row.mint, solMode: 'separate', topLevelInstruction: true,
    limit: 40, sortOrder: 'desc', commitment: 'finalized',
    filters: { blockTime: { lt: 1700000100 }, amount: { gte: 1000000 } },
  });
  assert.deepEqual(progress, ['history', 'receipts'].flatMap(phase =>
    [0, 1, 2].map(checked => ({ phase, checked, total: 2 }))));
  assert.deepEqual(await run(), result);
  assert.equal(calls.length, 4);
  const earlier = await run([{ address: creator, before: recent.receipt.blockTime }, holders[1]]);
  assert.equal(calls.length, 5);
  assert.equal(calls.at(-1).id, creator);
  assert.deepEqual(earlier.payments, []);
});

test('replay checks receipt time, source signature, direct instruction and net credit before choosing latest', async () => {
  const sameSecond = transfer(creator, 100, sig('G'));
  const unsigned = transfer(creator, 90, sig('H'));
  unsigned.receipt.transaction.message.accountKeys[0].signer = false;
  const inner = transfer(creator, 85, sig('J'));
  inner.receipt.meta.innerInstructions = [{ instructions: inner.receipt.transaction.message.instructions }];
  inner.receipt.transaction.message.instructions = [];
  const flat = transfer(creator, 80, sig('K'));
  Object.assign(flat.receipt.meta, { preBalances: [3, 1], postBalances: [2, 1] });
  const other = transfer(peer, 15, sig('P'));
  const invalid = [sameSecond, unsigned, inner, flat, other];
  assert.deepEqual((await replayScan(invalid).run()).payments, []);
  const { payments } = await replayScan([...invalid, transfer(), transfer(creator, 65, sig('L'))]).run();
  assert.deepEqual(payments.map(p => p.signature), [sig('L'), sig('P')]);
});

test('a direct exchange batch is retained with recipient count and verified only once', async () => {
  const exchange = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const batch = holders.map(h => transfer(h.address, 40, sig('X'), exchange));
  batch[0].receipt = tx(40, sig('X'), exchange, [creator, peer],
    batch.map(item => item.receipt.transaction.message.instructions[0]));
  const { run, calls } = replayScan(batch);
  const result = await run();
  assert.equal(calls.length, 3);
  assert.equal(result.payments.length, 2);
  assert.ok(result.payments.every(p => p.batchSize === 2 && p.from === exchange));
});

test('history and receipt failures are partial, retriable and never connect a single verified recipient', async () => {
  const third = { address: key('D'), before: holders[0].before };
  const failed = new Set([third.address, sig('C')]);
  const { run, calls } = replayScan([transfer(), transfer(peer, 42, sig('C'))], failed);
  const result = await run([...holders, third]);
  assert.equal(result.partial, true);
  assert.deepEqual(result.payments, []);
  assert.equal(result.holders[2].checked, false);
  assert.equal(result.holders[1].limited, true);
  failed.clear();
  assert.equal((await run([...holders, third])).payments.length, 2);
  assert.deepEqual(calls.slice(-2).map(c => c.id), [third.address, sig('C')]);
  const unavailable = replayScan([transfer(), transfer(peer, 42, sig('C'))], new Set([sig('B'), sig('C')]));
  await assert.rejects(unavailable.run(), /finalized funding receipts/);
});

test('an incomplete receipt cannot be cached as a permanent miss', async () => {
  const pair = transfer(peer, 42, sig('C'));
  const { run, calls } = replayScan([transfer(), pair]);
  const receipt = pair.receipt;
  pair.receipt = { ...receipt, transaction: { signatures: [sig('C')] } };
  assert.equal((await run()).partial, true);
  pair.receipt = receipt;
  assert.equal((await run()).payments.length, 2);
  assert.deepEqual(calls.map(c => c.id), [creator, peer, sig('B'), sig('C'), sig('C')]);
});

test('bounded scans flag truncated history and prioritize ordinary senders at the receipt cap', async () => {
  const exchange = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
  const ids = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefgh';
  const senders = [exchange, ...[...ids.slice(0, 30)].map(key)];
  const wallets = [...'wxyz'].map(suffix => ({ address: key(suffix), before: 1700000100 }));
  const rows = wallets.flatMap(({ address }, i) => senders.map((from, j) =>
    transfer(address, 40 + j, '1'.repeat(62) + ids[i] + ids[j], from)));
  const { run, calls } = replayScan(rows);
  const result = await run(wallets);
  assert.equal(calls.filter(c => c.method === 'getTransaction').length, 120);
  assert.equal(result.payments.length, 120);
  assert.ok(result.payments.every(p => p.from !== exchange));
  assert.equal(result.partial, true);
  assert.ok(result.holders.every(h => h.limited));
  const full = replayScan(Array(40).fill(transfer()));
  const page = await full.run();
  assert.equal(page.partial, true);
  assert.equal(page.holders[0].limited, true);
  assert.equal(page.holders[1].limited, false);
  assert.equal(full.calls.length, 2);
});

test('replay reserves room for larger payments and two recipients per source before the receipt cap', async () => {
  const ids = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefgh';
  const senders = [...ids.slice(0, 31)].map(key);
  const wallets = [...'wxyz'].map(suffix => ({ address: key(suffix), before: 1700000100 }));
  const rows = wallets.flatMap(({ address }, i) => senders.map((from, j) => {
    const item = transfer(address, 40 + j, '1'.repeat(62) + ids[i] + ids[j], from);
    if (j < 30) {
      item.row.amount = '1488440';
      item.receipt.transaction.message.instructions[0].parsed.info.lamports = 1488440;
    }
    return item;
  }));
  const { run, calls } = replayScan(rows);
  const result = await run(wallets);
  assert.equal(calls.filter(c => c.method === 'getTransaction').length, 120);
  assert.equal(result.payments.filter(p => p.from === senders.at(-1)).length, 4);
  assert.equal(new Set(result.payments.map(p => p.from)).size, senders.length);
  assert.equal(result.partial, true);
});

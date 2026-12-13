import test from 'node:test';
import assert from 'node:assert/strict';
import { traceFunding, FundingError } from '../server/funding.js';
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

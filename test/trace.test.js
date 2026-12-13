import test from 'node:test';
import assert from 'node:assert/strict';
import {
  transactionReceipt,
  accountBalances,
  isSignature,
  SYSTEM_PROGRAM,
  TOKEN_PROGRAM,
  TOKEN_2022,
} from '../server/transfers.js';

const [a, b, c, mint, owner] = [...'23456'].map((k) => '1'.repeat(31) + k);
const signature =
  '5YpUZispJmhN71Fs9uQNR1BrceM3QxQ26nEDyrpSoeFYvSJtEknfVb1bu4FpTy8sfUsMDknxW8vh7p9w22HvSiH';

function payment(source, destination, lamports, type = 'transfer') {
  return { programId: SYSTEM_PROGRAM, parsed: { type, info: { source, destination, lamports } } };
}
function receiptTx(instructions = [payment(a, b, 25)]) {
  return {
    slot: 100,
    blockTime: 1234,
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [a, b, c].map((pubkey) => ({ pubkey })),
        instructions,
      },
    },
    meta: {
      err: null,
      fee: 5,
      innerInstructions: [],
      preBalances: [200, 90, 10],
      postBalances: [170, 115, 10],
      preTokenBalances: [],
      postTokenBalances: [],
    },
  };
}
function balance(accountIndex, amount) {
  return {
    accountIndex,
    mint,
    owner: accountIndex === 0 ? c : owner,
    uiTokenAmount: { amount, decimals: 6 },
  };
}

test('trace validates decoded signature bytes, successful status and transaction metadata', () => {
  assert.ok(isSignature(signature));
  assert.ok(isSignature('1'.repeat(63) + 'A'));
  for (const value of [a, undefined, '1'.repeat(87), signature + 'xx', '0' + signature.slice(1)])
    assert.equal(isSignature(value), false);
  assert.throws(() => transactionReceipt(null), /available/);
  for (const meta of [null, {}, { err: 'failed' }])
    assert.throws(() => transactionReceipt({ ...receiptTx(), meta }));
  assert.throws(() => transactionReceipt({ ...receiptTx(), slot: -1 }), /malformed/);
  const failed = receiptTx();
  failed.meta.err = { InstructionError: [0, 'Failed'] };
  failed.meta.postBalances = [195, 90, 10];
  assert.deepEqual(accountBalances(failed, a), { before: '200', after: '195' });
});

test('receipt aggregates multiple senders and distinguishes pass-through transfers from prior spending', () => {
  const tx = receiptTx([
    payment(a, b, 50),
    payment(c, b, 2),
    payment(a, b, 10, 'transferWithSeed'),
    payment(b, b, 200),
    payment(b, c, 0),
  ]);
  tx.meta.innerInstructions = [{ index: 0, instructions: [payment(b, c, 40)] }];
  tx.meta.postBalances = [135, 112, 48];
  const r = transactionReceipt(tx);
  assert.equal(r.partial, false);
  assert.equal(r.fee, '5');
  assert.equal(r.feePayer, a);
  assert.equal(r.transfers.length, 4);
  assert.equal(r.recipients.length, 2);
  assert.deepEqual(r.recipients[0], {
    account: b,
    owner: b,
    mint: null,
    decimals: 9,
    before: '90',
    after: '112',
    net: '22',
    amount: '62',
    senders: [a, c],
    intermediate: true,
  });
  assert.equal(r.recipients[1].intermediate, true);
  const reversed = receiptTx([payment(b, c, 20), payment(a, b, 30)]);
  reversed.meta.postBalances = [165, 100, 30];
  assert.equal(transactionReceipt(reversed).recipients[1].intermediate, false);
});

test('unchecked SPL and checked Token-2022 transfers keep exact raw units, accounts and owners', () => {
  const amount = '9007199254740993';
  for (const checked of [false, true]) {
    const info = {
      source: a,
      destination: b,
      authority: c,
      ...(checked ? { mint, tokenAmount: { amount, decimals: 6 } } : { amount }),
    };
    const tx = receiptTx([
      {
        programId: checked ? TOKEN_2022 : TOKEN_PROGRAM,
        parsed: { type: checked ? 'transferChecked' : 'transfer', info },
      },
    ]);
    tx.meta.postBalances = [195, 90, 10];
    tx.meta.preTokenBalances = [balance(0, amount), balance(1, '10')];
    tx.meta.postTokenBalances = [balance(0, '0'), balance(1, '9007199254741003')];
    const r = transactionReceipt(tx);
    assert.equal(r.partial, false);
    assert.deepEqual(r.transfers[0], {
      source: a,
      target: b,
      sourceOwner: c,
      targetOwner: owner,
      amount,
      decimals: 6,
      mint,
    });
    assert.equal(r.recipients[0].net, amount);
    assert.doesNotThrow(() => JSON.stringify(r));
    tx.meta.preTokenBalances.pop();
    assert.equal(accountBalances(tx, b, mint).before, null);
    assert.equal(transactionReceipt(tx).partial, true);
    tx.meta.preBalances[1] = 0;
    assert.equal(accountBalances(tx, b, mint).before, '0');
  }
});

test('unknown assets, incorrect programs, and unsafe amounts cannot create false destinations', () => {
  const tx = receiptTx([
    {
      program: 'spl-token',
      parsed: { type: 'transfer', info: { source: a, destination: b, amount: '25' } },
    },
    { ...payment(a, b, 25), program: 'system', programId: c },
    payment(a, b, Number.MAX_SAFE_INTEGER + 1),
    payment(a, b, -1),
  ]);
  const r = transactionReceipt(tx);
  assert.equal(r.partial, true);
  assert.match(r.warnings.join(' '), /mint/);
  assert.deepEqual(r.recipients, []);
  const incomplete = receiptTx();
  incomplete.meta.postBalances[1] = 120;
  assert.equal(transactionReceipt(incomplete).partial, true);
  incomplete.meta.postBalances = null;
  const result = transactionReceipt(incomplete);
  assert.equal(result.partial, true);
  assert.equal(result.recipients[0].net, null);
});

import { traceOnward } from '../server/trace.js';

const seed = transactionReceipt(receiptTx());
const [credit] = seed.recipients; // 25 received, 90 already held

function later(key, seconds, before, sent, received = 0) {
  const tx = receiptTx([payment(b, c, sent), payment(a, b, received)]);
  tx.transaction.signatures = ['1'.repeat(63) + key];
  tx.slot = seed.slot + seconds;
  tx.blockTime = seed.blockTime + seconds;
  tx.meta.preBalances = [200, before, 10];
  tx.meta.postBalances = [195 - received, before + received - sent, 10 + sent];
  return tx;
}

function record(tx) {
  return { signature: tx.transaction.signatures[0], slot: tx.slot, err: tx.meta.err };
}

function follow(txs, recipient = credit, history = [...txs.map(record).reverse(), seed]) {
  return traceOnward(seed, recipient, undefined, async (method, [key]) => {
    if (method === 'getSignaturesForAddress') {
      assert.equal(key, recipient.account);
      return history;
    }
    assert.equal(method, 'getTransaction');
    return txs.find((tx) => tx.transaction.signatures[0] === key);
  });
}

test('onward ranking excludes nearby incoming repeats and uses time, amount and competing payments', async () => {
  const txs = [
    later('2', 1, 115, 0, 25),
    later('3', 2, 140, 1),
    later('4', 3, 139, 25),
    later('5', 500, 114, 25),
  ];
  const result = await follow(txs);
  assert.equal(result.partial, false);
  assert.equal(result.checked, 4);
  assert.deepEqual(
    result.leads.map((x) => [x.amount, x.delay]),
    [
      ['25', 3],
      ['25', 500],
      ['1', 2],
    ],
  );
  assert.deepEqual(
    result.leads.map((x) => [x.min, x.max]),
    [
      ['0', '25'],
      ['0', '25'],
      ['0', '1'],
    ],
  );
  assert.match(result.leads[0].reasons.join(' '), /2 same-size payments/);
  assert.doesNotThrow(() => JSON.stringify(result));
});

test('onward bounds reconcile failed fee debits and stop when the balance empties despite replenishment', async () => {
  const failed = later('2', 1, 115, 50);
  failed.transaction.message.accountKeys = [b, a, c].map((pubkey) => ({ pubkey }));
  failed.meta.err = { InstructionError: [0, 'Failed'] };
  failed.meta.preBalances = [115, 200, 10];
  failed.meta.postBalances = [110, 200, 10];
  const result = await follow([
    failed,
    later('3', 2, 110, 100),
    later('4', 3, 10, 10),
    later('5', 4, 0, 0, 25),
    later('6', 5, 25, 25),
  ]);
  assert.equal(result.exhausted, true);
  assert.equal(result.partial, false);
  const first = result.leads.find((x) => x.delay === 2);
  assert.deepEqual([first.min, first.max], ['10', '25']);
  assert.deepEqual(result.leads.map((x) => x.amount).sort(), ['10', '100']);
});

test('a fee that exhausts the account before the instructions leaves no funds to trace', async () => {
  const tx = later('2', 1, 115, 10, 10);
  tx.transaction.message.accountKeys = [b, a, c].map((pubkey) => ({ pubkey }));
  tx.transaction.message.instructions.reverse();
  tx.meta.preBalances = [115, 200, 10];
  tx.meta.postBalances = [0, 190, 20];
  tx.meta.fee = 115;
  const result = await follow([tx]);
  assert.equal(result.exhausted, true);
  assert.deepEqual(result.leads, []);
});

test('same-slot ambiguity, missing data and incomplete transfers suppress attribution', async () => {
  const tx = later('2', 2, 115, 100);
  const sameSlot = later('3', 0, 115, 25);
  const gap = later('4', 1, 115, 5);
  const uncertain = await follow([sameSlot, tx]);
  assert.equal(uncertain.leads.length, 1);
  assert.equal(uncertain.leads[0].min, null);
  const missing = await follow([tx], credit, [record(tx), record(gap), seed]);
  assert.equal(missing.partial, true);
  assert.equal(missing.leads[0].max, null);
  delete tx.meta.innerInstructions;
  const partial = await follow([tx]);
  assert.equal(partial.leads[0].min, null);
  assert.equal(partial.leads[0].max, null);
  for (const page of [[], [record(tx)], [seed]]) {
    const result = await follow([tx], credit, page);
    assert.equal(result.partial, true);
    assert.deepEqual(result.leads, []);
  }
});

test('the first 24 follow-ups come from the page nearest the seed, never an unanchored recent page', async () => {
  const first = later('2', 1, 115, 110);
  const recent = Array.from({ length: 1000 }, (_, i) => ({
    signature: 'recent' + i,
    slot: 2000 - i,
    err: null,
  }));
  const result = await traceOnward(seed, credit, null, async (method, [id, options]) => {
    if (method === 'getTransaction') return id === record(first).signature ? first : null;
    return options.before === 'recent999' ? [record(first), seed] : recent;
  });
  assert.equal(result.partial, true);
  assert.equal(result.scanned, 1001);
  assert.equal(result.checked, 24);
  assert.equal(result.leads[0].min, '20');
  assert.equal(result.leads[0].max, '25');
});

test('token leads require exact mint and raw source account and keep integer precision', async () => {
  const amount = '9007199254740993';
  const tx = later('2', 1, 115, 0);
  tx.transaction.message.instructions = [
    {
      programId: TOKEN_PROGRAM,
      parsed: { type: 'transfer', info: { source: b, destination: a, amount } },
    },
  ];
  tx.meta.preTokenBalances = [balance(1, '9007199254740994'), balance(0, '0')];
  tx.meta.postTokenBalances = [balance(1, '1'), balance(0, amount)];
  const recipient = {
    ...credit,
    owner,
    mint,
    decimals: 6,
    amount,
    before: '1',
    after: '9007199254740994',
  };
  const result = await follow([tx], recipient);
  assert.equal(result.partial, false);
  const [lead] = result.leads;
  assert.deepEqual([lead.account, lead.owner, lead.min, lead.max], [a, c, '9007199254740992', amount]);
  for (const wrong of [{ mint: null }, { mint: c }, { account: c }]) {
    const other = await follow([tx], { ...recipient, ...wrong });
    assert.deepEqual(other.leads, []);
  }
});

test('an old active wallet uses a signature-only block cursor and checks the seed before returning leads', async () => {
  const bill = later('M', 20, 115, 112);
  const recent = Array.from({ length: 1000 }, (_, i) => ({ signature: 'new' + i, slot: 2000000 - i }));
  const middle = Array.from({ length: 1000 }, (_, i) => ({ signature: 'mid' + i, slot: 400000 - i }));
  const calls = [];
  const result = await traceOnward(seed, credit, null, async (method, [key, options]) => {
    if (method === 'getBlocksWithLimit') {
      calls.push(key);
      assert.equal(options, 1);
      return [key + 1];
    }
    if (method === 'getBlock') {
      assert.equal(options.transactionDetails, 'signatures');
      assert.equal(options.rewards, false);
      return { signatures: ['cursor' + key] };
    }
    if (method === 'getTransaction') {
      assert.equal(key, record(bill).signature);
      return bill;
    }
    assert.equal(key, credit.account);
    if (!options.before) return recent;
    if (options.before === 'cursor432101') return middle;
    assert.equal(options.before, 'cursor9101');
    return [record(bill), seed];
  });
  assert.deepEqual(calls, [432100, 9100]);
  assert.equal(result.partial, true);
  assert.match(result.warnings.join(' '), /Early history/);
  assert.equal(result.checked, 1);
  assert.equal(result.scanned, 1);
  assert.equal(result.leads[0].min, '22');
});

test('an unavailable block cursor falls back to bounded pagination, and unanchored pages produce no leads', async () => {
  const bill = later('P', 12, 115, 100);
  const recent = Array.from({ length: 1000 }, (_, i) => ({ signature: 'new' + i, slot: 2000000 - i }));
  const run = (includeSeed) =>
    traceOnward(seed, credit, null, async (method, [key, options]) => {
      if (method === 'getTransaction') return key === record(bill).signature ? bill : null;
      if (method === 'getBlocksWithLimit') throw Error('unsupported');
      if (!options.before) return recent;
      if (options.before === 'new999') return includeSeed ? [record(bill), seed] : [record(bill)];
      return [];
    });
  const result = await run(true);
  assert.equal(result.partial, true);
  assert.equal(result.leads.length, 1);
  assert.equal(result.leads[0].amount, '100');
  const noAnchor = await run(false);
  assert.equal(noAnchor.partial, true);
  assert.equal(noAnchor.checked, 0);
  assert.deepEqual(noAnchor.leads, []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesPaymentReceipt } from '../server/payments.js';
import { SYSTEM_PROGRAM } from '../server/transfers.js';

const [payer, recipient, other] = [...'234'].map(c => '1'.repeat(31) + c);
const signature = '1'.repeat(63) + '2';
const order = { payer, recipient, lamports: 123, memo: 'fixture-01', startsAt: 100, expiresAt: 140 };

function receipt() {
  return {
    slot: 7, blockTime: 100,
    meta: { err: null, innerInstructions: [], preBalances: [8000, 10], postBalances: [2877, 133] },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [{ pubkey: payer, signer: true }, { pubkey: recipient, signer: false }],
        instructions: [
          { programId: SYSTEM_PROGRAM, parsed: { type: 'transfer', info: { source: payer, destination: recipient, lamports: 123 } } },
          { programId: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', parsed: 'fixture-01' },
        ],
      },
    },
  };
}

test('Draft receipt comparison uses the requested signature and a half-open invoice window', () => {
  const tx = receipt();
  assert.ok(matchesPaymentReceipt(order, signature, tx));
  assert.ok(matchesPaymentReceipt(order, signature, { ...tx, blockTime: 139 }));
  for (const blockTime of [null, 99, 140, '125', 125.5])
    assert.equal(matchesPaymentReceipt(order, signature, { ...tx, blockTime }), false);
  assert.equal(matchesPaymentReceipt(order, '1'.repeat(63) + '3', tx), false);
  assert.equal(matchesPaymentReceipt(order, signature, null), false);
  for (const change of [{ memo: '' }, { memo: 'fixture-02' }, { payer: other }, { recipient: other },
    { recipient: payer }, { lamports: 0 }, { lamports: '123' }, { lamports: 124 }, { expiresAt: undefined }])
    assert.equal(matchesPaymentReceipt({ ...order, ...change }, signature, tx), false);
});

test('Draft receipt comparison rejects missing, failed, unsigned or ambiguous transfer evidence', () => {
  for (const change of [
    meta => { meta.err = { InstructionError: [0, 'failure'] }; },
    meta => { delete meta.err; },
    meta => { meta.innerInstructions = null; },
    (meta, msg) => { meta.innerInstructions.push({ index: 0, instructions: msg.instructions }); },
    meta => { meta.postBalances[1]++; },
    meta => { delete meta.preBalances; },
    (_, msg) => { msg.accountKeys[0].signer = false; },
    (_, msg) => { msg.instructions[0].programId = other; },
    (_, msg) => { msg.instructions[0].parsed.type = 'transferWithSeed'; },
    (_, msg) => { msg.instructions[0].parsed.info.source = other; },
    (_, msg) => { msg.instructions[0].parsed.info.destination = other; },
    (_, msg) => { msg.instructions[0].parsed.info.lamports++; },
    (_, msg) => { msg.instructions[1].programId = other; },
    (_, msg) => { msg.instructions.pop(); },
    (_, msg) => { msg.instructions.push(msg.instructions[0]); },
    (_, msg) => { msg.instructions.push(msg.instructions[1]); },
  ]) {
    const tx = receipt();
    change(tx.meta, tx.transaction.message);
    assert.equal(matchesPaymentReceipt(order, signature, tx), false);
  }
});

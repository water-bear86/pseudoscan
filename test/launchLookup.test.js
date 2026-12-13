import test from 'node:test';
import assert from 'node:assert/strict';
import { lookupLaunch } from '../server/launchLookup.js';
import { launchByMint } from '../server/creators.js';
import { SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022 } from '../server/transfers.js';

const chill = 'GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump';
const creator = 'DjM7Tu7whh6P3pGVBfDzwXAx2zaw51GJWrJE3PwtuN7s';
const other = '7pHgWCptaWUThDohtyAbbzejmjnUZZD5PMtvFLwjAdTW';
const mint = '1'.repeat(31) + '9';
const sig = '1'.repeat(63) + 'A';
const nextSig = '1'.repeat(63) + 'B';
const custom = 'https://example.invalid/rpc';

// Reuse the original Pump create payload with synthetic message accounts.
function transaction({ signed = true, address = mint, signature = sig } = {}) {
  return {
    blockTime: 1745617855,
    meta: { err: null },
    transaction: {
      signatures: [signature],
      message: {
        accountKeys: [
          { pubkey: other, signer: true },
          { pubkey: creator, signer: signed },
        ],
        instructions: [
          {
            accounts: [address],
            programId: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
            data: 'CvayXxCc4j6EiHHVhV3N2Yp3XJ6MJBsLExTwiKCeNDUBnKVk2ewkZFJi1TW7mLeLkKZiGotPdhD3yeV6F4Mrge9tQT4PhujgGWAubFLDbfyiHn96rdPX4zw8aGZfbRF8kZ3DbfErMPQwGGwwKp2FyxSiJmvqRUkGSfuxXT4bvm9ySWFNFrnYk8FVxWeqNid',
          },
        ],
      },
    },
  };
}

function fakeApi(t, tokenRows, handler) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('https://api.jup.ag/tokens/v2/search?query=')) return Response.json(tokenRows);
    const { method, params } = JSON.parse(options.body);
    calls.push({ method, params });
    return Response.json({ result: handler(method, params) });
  });
  return calls;
}

test('verified cached launch works without a mint index or history search', async (t) => {
  const calls = fakeApi(t, [], () => null);
  const result = await lookupLaunch(chill);
  assert.equal(result.creator, creator);
  assert.equal(result.signed, true);
  assert.equal(result.symbol, 'CHILLHOUSE');
  assert.equal(result.platform, 'Pump.fun');
  assert.equal(result.mintEvidence, null);
  assert.equal(result.signature, launchByMint(chill).signature);
  assert.notEqual(result.platformCreator, result.creator);
  assert.equal(result.profile.launches[0].creator, creator);
  assert.deepEqual(calls, []);
});

test('oldest successful transaction is decoded and the payer or indexed name never replaces the creator', async (t) => {
  const calls = fakeApi(t, [{ id: mint, dev: other, name: 'Index' }], (method, params) => {
    if (method === 'getTransaction') return transaction();
    if (params[1].before)
      return [
        { err: null, signature: sig },
        { err: 'failed', signature: nextSig },
      ];
    return Array.from({ length: 1000 }, () => ({ err: null, signature: nextSig }));
  });
  const result = await lookupLaunch(mint, custom);
  assert.equal(calls[1].params[1].before, nextSig);
  assert.equal(calls[2].params[0], sig);
  assert.equal(result.signed, true);
  assert.equal(result.creator, creator);
  assert.equal(result.indexedDev, other);
  assert.equal(result.name, 'Chill House');
  assert.match(result.warnings.join(' '), /different developer/);
  assert.equal(launchByMint(mint), null);
});

test('a supplied signature must match the returned receipt and requested mint, with success and signer tested independently', async (t) => {
  const failed = transaction();
  failed.meta.err = 'failed';
  const receipts = [
    transaction({ signature: nextSig }),
    transaction({ address: chill }),
    failed,
    transaction({ signed: false }),
  ];
  const calls = fakeApi(t, [{ id: mint, dev: creator }], () => receipts.shift());
  for (let i = 0; i < 3; i++) {
    const result = await lookupLaunch(mint, custom, sig);
    assert.equal(result.creator, null);
    assert.equal(result.signature, null);
    assert.equal(result.signed, false);
    assert.equal(result.partial, true);
  }
  const unsigned = await lookupLaunch(mint, custom, sig);
  assert.equal(unsigned.creator, creator);
  assert.equal(unsigned.signed, false);
  assert.equal(unsigned.profile, undefined);
  assert.match(unsigned.warnings.join(' '), /did not sign/);
  assert.ok(calls.every((c) => c.method === 'getTransaction' && c.params[0] === sig));
});

test('invalid input does no work, unrelated mint search hits and unsafe metadata cannot supply identity', async (t) => {
  const calls = fakeApi(
    t,
    [
      { id: chill, dev: creator },
      { id: mint, name: '<script>', icon: 'https://example.invalid/x', dev: 'invalid' },
    ],
    () => [],
  );
  await assert.rejects(lookupLaunch('invalid'), /mint/);
  await assert.rejects(lookupLaunch(mint, custom, mint), /signature/);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  const result = await lookupLaunch(mint, custom);
  assert.equal(result.partial, true);
  assert.equal(result.indexedDev, null);
  assert.equal(result.icon, null);
  assert.equal(result.name, null);
  assert.equal(result.creator, null);
  assert.equal(calls.length, 1);
});

test('a verified launch from the default endpoint is reused by exact mint', async (t) => {
  const calls = fakeApi(t, [], () => transaction());
  const found = await lookupLaunch(mint, undefined, sig);
  assert.equal(found.signed, true);
  assert.equal(found.creator, creator);
  const cached = await lookupLaunch(mint);
  assert.equal(cached.signature, sig);
  assert.equal(calls.length, 1);
});

const directMint = '1'.repeat(31) + 'G';
const pool = '1'.repeat(31) + 'J';

function mintTx(programId = TOKEN_PROGRAM, type = 'initializeMint') {
  const tx = transaction({ signed: false });
  const message = tx.transaction.message;
  message.accountKeys.push({ pubkey: directMint, signer: true }, { pubkey: pool, signer: true });
  message.instructions = [
    { programId: SYSTEM_PROGRAM, parsed: { type: 'createAccount', info: { newAccount: pool } } },
    { programId, parsed: { type, info: { mint: directMint, mintAuthority: creator, freezeAuthority: other } } },
  ];
  return tx;
}

test('direct mint roles and Jupiter listings never become signed creators or shared badges', async (t) => {
  fakeApi(t, [{ id: directMint, dev: other }], () => mintTx());
  const result = await lookupLaunch(directMint, undefined, sig);
  assert.equal(result.signature, sig);
  assert.equal(result.creator, null);
  assert.equal(result.platform, null);
  assert.equal(result.signed, false);
  assert.equal(result.partial, true);
  assert.equal(result.indexedDev, other);
  assert.equal(result.profile, undefined);
  assert.deepEqual(result.mintEvidence, {
    tokenProgram: 'SPL Token',
    accounts: [
      { address: creator, roles: ['Initial mint authority'], signed: false },
      { address: other, roles: ['Initial freeze authority', 'Fee payer'], signed: true },
    ],
  });
  assert.equal(launchByMint(directMint), null);
});

test('Token-2022 CPI uses the requested mint only, groups roles and excludes new accounts', async (t) => {
  const tx = mintTx(TOKEN_2022, 'initializeMint2');
  const init = tx.transaction.message.instructions.pop();
  init.parsed.info.mintAuthority = other;
  tx.transaction.message.accountKeys[1].signer = true;
  tx.transaction.message.accountKeys.push({ pubkey: mint, signer: true });
  tx.meta.innerInstructions = [
    { index: 0, instructions: [init, { ...init, parsed: {
      type: 'initializeMint2', info: { mint, mintAuthority: creator },
    } }] },
  ];
  fakeApi(t, [], () => tx);
  const result = await lookupLaunch(directMint, custom, sig);
  assert.deepEqual(result.mintEvidence, {
    tokenProgram: 'Token-2022',
    accounts: [
      { address: other, roles: ['Initial mint authority', 'Initial freeze authority', 'Fee payer'], signed: true },
      { address: creator, roles: ['Other signer'], signed: true },
    ],
  });
  assert.equal(result.signed, false);
  assert.equal(result.creator, null);
});

test('mint evidence rejects a trade, spoofed program, wrong mint, failed tx and invalid CPI group', async (t) => {
  const wrongMint = mintTx();
  wrongMint.transaction.message.instructions[1].parsed.info.mint = mint;
  const failed = mintTx();
  failed.meta.err = { InstructionError: [1, 'InvalidArgument'] };
  const invalidGroup = mintTx();
  invalidGroup.meta.innerInstructions = [{ index: 7, instructions: invalidGroup.transaction.message.instructions.splice(1) }];
  const invalid = [mintTx(TOKEN_PROGRAM, 'mintTo'), mintTx(creator), wrongMint, failed, invalidGroup];
  fakeApi(t, [], () => invalid.shift());
  while (invalid.length) {
    const result = await lookupLaunch(directMint, custom, sig);
    assert.equal(result.mintEvidence, null);
    assert.equal(result.signature, null);
    assert.equal(result.creator, null);
    assert.doesNotMatch(result.warnings.join(' '), /Pump/);
  }
});

const helius = 'https://mainnet.helius-rpc.com/';
test('oldest-first search verifies the receipt and skips failed and unrelated transactions', async (t) => {
  const calls = fakeApi(t, [], (method, params) => {
    if (method === 'getTransactionsForAddress')
      return { data: [
        { signature: 'invalid', err: null },
        { signature: sig, err: 'failed' },
        { signature: nextSig, err: null },
        { signature: sig, err: null },
      ] };
    return params[0] === nextSig ? transaction({ signature: nextSig }) : mintTx();
  });
  const result = await lookupLaunch(directMint, helius);
  assert.equal(result.signature, sig);
  assert.equal(result.mintEvidence.tokenProgram, 'SPL Token');
  assert.deepEqual(calls.map(c => c.method), ['getTransactionsForAddress', 'getTransaction', 'getTransaction']);
  assert.equal(calls[0].params[1].sortOrder, 'asc');
  assert.equal(calls[0].params[1].filters.status, 'succeeded');
  assert.equal(calls[1].params[0], nextSig);
  assert.equal(calls[2].params[0], sig);
});

test('a plan without oldest-first support falls back to standard RPC', async (t) => {
  const calls = fakeApi(t, [], method => {
    if (method === 'getTransactionsForAddress') throw new Error('unsupported');
    if (method === 'getSignaturesForAddress') return [{ signature: sig, err: null }];
    return mintTx();
  });
  const result = await lookupLaunch(directMint, helius);
  assert.equal(result.signature, sig);
  assert.deepEqual(calls.map(c => c.method), ['getTransactionsForAddress', 'getSignaturesForAddress', 'getTransaction']);
  assert.deepEqual(result.warnings, []);
});

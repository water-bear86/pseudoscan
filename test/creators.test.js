import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  creatorProfile,
  knownCreator,
  launchesFor,
  observeLaunches,
  rankLaunches,
  readLaunches,
} from '../server/creators.js';

const pump = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const launchSignature =
  '4EnwHG6XSmBEgkwC6ip3CTfbdDFW9ehFvKRjoKA3eBnnE1xfr8MvWCRAfWQme6gaarKwsTvhsecpg3r8ZPmRmvn4';
const mint = 'GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump';
const creator = 'DjM7Tu7whh6P3pGVBfDzwXAx2zaw51GJWrJE3PwtuN7s';
const profile = 'Dq8vPWajStmA74PMCohJd11sTJUA3RfLjAv8YsH1xLXE';
// Unmodified instruction data from the public transaction above.
const original = {
  programId: pump,
  accounts: [mint],
  data: 'CvayXxCc4j6EiHHVhV3N2Yp3XJ6MJBsLExTwiKCeNDUBnKVk2ewkZFJi1TW7mLeLkKZiGotPdhD3yeV6F4Mrge9tQT4PhujgGWAubFLDbfyiHn96rdPX4zw8aGZfbRF8kZ3DbfErMPQwGGwwKp2FyxSiJmvqRUkGSfuxXT4bvm9ySWFNFrnYk8FVxWeqNid',
};

function transaction(ix = original) {
  return {
    blockTime: 1745617855,
    meta: { err: null },
    transaction: {
      signatures: [launchSignature],
      message: {
        accountKeys: [
          { pubkey: creator, signer: true },
          { pubkey: mint, signer: true },
        ],
        instructions: [ix],
      },
    },
  };
}

const syntheticCreator = '1'.repeat(31) + '5';
const syntheticMint = '1'.repeat(31) + '8';
function launchData(method, name, prefix, suffix) {
  const fields = [name, 'EX', 'ipfs://example'].map((value) => {
    const body = Buffer.from(value);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(body.length);
    return Buffer.concat([length, body]);
  });
  const payload = Buffer.concat([
    createHash('sha256')
      .update('global:' + method)
      .digest()
      .subarray(0, 8),
    Buffer.from(prefix),
    ...fields,
    Buffer.from(suffix),
  ]);
  let value = BigInt('0x' + payload.toString('hex'));
  let data = '';
  while (value) {
    data = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(value % 58n)] + data;
    value /= 58n;
  }
  return data;
}

function v2({ name = '✨ Example', flags = [0, 1], method = 'create_v2' } = {}) {
  const data = launchData(method, name, [], [...Buffer.alloc(31), 4, ...flags]);
  return { programId: pump, data, accounts: [syntheticMint] };
}

test('CHILLHOUSE keeps its actual launch signer, independent platform profile and explorer badge', () => {
  const tx = transaction();
  const [record] = readLaunches(tx);
  assert.deepEqual(record, {
    mint,
    creator,
    name: 'Chill House',
    symbol: 'CHILLHOUSE',
    signature: launchSignature,
    createdAt: tx.blockTime,
    signed: true,
  });
  observeLaunches([tx, tx]);
  const [{ icon, peak, ...verified }] = launchesFor(creator);
  assert.match(icon, /^https:\/\/static\.datapi\.jup\.ag\//);
  assert.ok(peak > 0);
  assert.deepEqual(
    [verified],
    [{ ...record, solscanBadge: true, platformCreator: profile, displayName: 'ChillHouse' }],
  );
  assert.deepEqual(launchesFor(profile), []);
});

test('inner create_v2 reads the creator argument independently of the first signer', () => {
  const tx = transaction({ programId: 'wrapper' });
  tx.meta.innerInstructions = [{ index: 0, instructions: [v2(), v2()] }];
  const result = readLaunches(tx);
  assert.equal(result.length, 1);
  assert.equal(result[0].creator, syntheticCreator);
  assert.equal(result[0].mint, syntheticMint);
  assert.equal(result[0].name, '✨ Example');
  assert.equal(result[0].signed, false);
  assert.deepEqual(launchesFor(syntheticCreator), []);
  tx.transaction.message.accountKeys.push({ pubkey: syntheticCreator, signer: true });
  assert.equal(readLaunches(tx)[0].signed, true);
  observeLaunches([null, tx, tx]);
  assert.equal(launchesFor(syntheticCreator).length, 1);
  assert.equal(launchesFor(creator).length, 1);
});

test('rejects failed transactions, unrecognized programs and bad launch data', () => {
  const failed = transaction();
  failed.meta.err = { InstructionError: [0, 'InvalidArgument'] };
  assert.deepEqual(readLaunches(failed), []);
  assert.deepEqual(readLaunches({ ...failed, meta: {} }), []);
  assert.deepEqual(readLaunches({ ...transaction(), blockTime: null }), []);
  assert.deepEqual(readLaunches(null), []);
  for (const ix of [
    null,
    { ...original, accounts: ['invalid'] },
    { ...original, programId: creator },
    { ...original, data: '1'.repeat(2000) },
    { ...original, data: original.data + '0' },
    v2({ method: 'buy' }),
    v2({ flags: [] }),
    v2({ flags: [7] }),
    v2({ name: '<b>name</b>' }),
    v2({ name: Buffer.from([0xff]) }),
  ])
    assert.deepEqual(readLaunches(transaction(ix)), []);
});

test('malformed data cannot hide a later launch in the same transaction', () => {
  const tx = transaction(v2({ name: Buffer.from([0xff]) }));
  tx.transaction.message.instructions.push(original, v2({ flags: [0] }));
  assert.deepEqual(
    readLaunches(tx).map((row) => row.mint),
    [mint, syntheticMint],
  );
});

// Real initialization payloads and role addresses. Unrelated instruction accounts
// are abbreviated, and the fee payer can be changed to simulate a relayed launch.
const letsBonk = {
  programId: 'LanMV9sAd7wArD4vJFi2qDdfnVhFxYSUg6eADduJ3uj',
  signature: '4J9icKwQNTHmhCWSqkeJA4jwcRVmhmSqKELi9BuLJjTDvEgNniMKSjPGvrTAA33RgnGodDuvMSmtKf4sRem4jayx',
  mint: 'Dz9mQ9NzkBcCsuGPFJ3r1bS4wgqKMHBPiVuniW8Mbonk',
  creator: 'ArfVe1K5gt5zsxzRCWSQeWc1rJSJjZzuuYxmvRh71mMQ',
  data: '2Kp2vYyHfkfeTziToCnkQenzF24ztGkyHQBVREEyxqx2YX1sYcxR7vsSLSsZUPwiuGAAXtPhpkGc8sEy1Sb7n8c54YjajVTsgbUxYz4wxdG7kk5RQLNfeA4RnSjBpynWH1pNPnGsrNvaXDTFMwnBjoprMBFrt1dEDXkPmkpHei95GKcSyQ6VgDAJFcnobL9pLbkweBwiV3rgTTHmcPPgmbE5oNQXisRg7atFaEnjH',
};
const meteora = {
  programId: 'dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN',
  signature: '1WGECd5ut5AK8RMj5wRuEj7hYQNj45owRyjggvN9K9Yz5Efhm66LCVbV6FfCA3xNYtVdGLGWdF18jFGJ6WkiJ3',
  mint: '9MTgqucYRM4z89r2DpGqDUDCoeNm7ttSzThjHvMip9hw',
  creator: 'HCDRzmaNN2Y2ESf99N1c28Yfyprqx2uHYDT321sBJYCg',
  data: 'jkj8QSfXYaQPmT1XFdbEfZ4MGYW2pDP2EfPYuDc4FDnuvA8CpREEJmpYqVvXdaTsS16mnVdyc2TSZh3KzotJ2GWJhHmzNfyZKTfFeoapyXfohYKhNwoywAfSAAtUP4DFiH2pG66CEXXFqhWCWomCD249K7CoisjiMF5VFE5kcsVS',
};

function launchpadTransaction(launch, payer = launch.creator, dbcPayerIndex = 10) {
  const { programId, data, signature, mint, creator } = launch;
  const accounts = Array(18).fill(profile);
  if (launch === letsBonk) {
    accounts[0] = payer;
    accounts[1] = creator;
    accounts[3] = 'FfYek5vEz23cMkWsdJwG2oa6EphsvXSHrGpdALN4g6W1';
    accounts[6] = mint;
  } else {
    accounts[2] = creator;
    accounts[3] = mint;
    accounts[dbcPayerIndex] = payer;
  }
  const tx = transaction({ programId, data, accounts });
  tx.transaction.signatures = [signature];
  tx.transaction.message.accountKeys = [...new Set([payer, mint, ...accounts])].map((pubkey) => ({
    pubkey,
    signer: pubkey === payer || pubkey === mint,
  }));
  return tx;
}

test('LaunchLab recognizes LetsBonk by its platform account, independent of the mint suffix', () => {
  const tx = launchpadTransaction(letsBonk);
  const [row] = readLaunches(tx);
  assert.deepEqual(row, {
    platform: 'LetsBonk',
    name: 'USELESS COIN',
    symbol: 'USELESS',
    mint: letsBonk.mint,
    creator: letsBonk.creator,
    signature: letsBonk.signature,
    createdAt: tx.blockTime,
    signed: true,
  });
  tx.transaction.message.instructions[0].accounts[3] = profile;
  assert.equal(readLaunches(tx)[0].platform, 'Raydium LaunchLab');
});

test('a wrapped Meteora DBC launch identifies the named signer and retains its receipt', () => {
  const tx = launchpadTransaction(meteora);
  const message = tx.transaction.message;
  tx.meta.innerInstructions = [{ index: 0, instructions: message.instructions }];
  message.instructions = [{ programId: 'wrapper' }];
  const [row] = readLaunches(tx);
  assert.deepEqual(row, {
    platform: 'Meteora DBC',
    name: 'Onchain Serotonin',
    symbol: 'C10H12N2O',
    mint: meteora.mint,
    creator: meteora.creator,
    signature: meteora.signature,
    createdAt: tx.blockTime,
    signed: true,
  });
});

test('V2 and Token-2022 layouts use the named creator even with a separate payer', () => {
  // The original LaunchLab constant curve and lock parameters precede the fee flags.
  const curve = Buffer.from(
    '000080c6a47e8d03000078c5fb51d10200001265ca1300000001000000000000000000000000000000000000000000000000',
    'hex',
  );
  for (const [launch, method, prefix, suffix, dbcPayerIndex] of [
    [letsBonk, 'initialize_v2', [6], [...curve, 1]],
    [letsBonk, 'initialize_with_token_2022', [6], [...curve, 1, 0]],
    [meteora, 'initialize_virtual_pool_with_token2022', [], [], 8],
    [meteora, 'initialize_virtual_pool_with_token2022_transfer_hook', [], [], 9],
  ]) {
    const tx = launchpadTransaction(launch, creator, dbcPayerIndex);
    const msg = tx.transaction.message;
    msg.accountKeys.find((key) => key.pubkey === launch.creator).signer = true;
    msg.instructions[0].data = launchData(method, 'Variant', prefix, suffix);
    const [row] = readLaunches(tx);
    assert.equal(row?.creator, launch.creator, method);
    assert.equal(row.mint, launch.mint);
    assert.equal(row.signed, true);
    const badTail = launch === meteora ? [9] : suffix.slice(0, -1);
    msg.instructions[0].data = launchData(method, 'Variant', prefix, badTail);
    assert.deepEqual(readLaunches(tx), [], method);
  }
});

test('a launch payer cannot establish a developer badge for itself or an unsigned creator', () => {
  const payer = '1'.repeat(31) + 'X';
  for (const launch of [letsBonk, meteora]) {
    const tx = launchpadTransaction(launch, payer);
    const [row] = readLaunches(tx);
    assert.equal(row.creator, launch.creator);
    assert.equal(row.signed, false);
    observeLaunches([tx]);
    assert.equal(knownCreator(launch.creator), null);
    assert.equal(knownCreator(payer), null);
  }
});

test('rejects spoofed, truncated and malformed launch instructions and a real LaunchLab buy', () => {
  for (const launch of [letsBonk, meteora]) {
    const tx = launchpadTransaction(launch);
    const [ix] = tx.transaction.message.instructions;
    for (const bad of [
      { ...ix, programId: profile },
      { ...ix, data: ix.data.slice(0, 12) },
      { ...ix, accounts: ix.accounts.slice(0, 3) },
      { ...ix, accounts: ix.accounts.map((id) => (id === launch.creator ? 'invalid' : id)) },
      { ...ix, accounts: ix.accounts.map((id) => (id === launch.mint ? 'invalid' : id)) },
      { ...ix, data: 'HtTvTxyWwMDLvk3TLaysnXhP2Rm9Zkbkh8K8otU21g95' },
    ]) {
      tx.transaction.message.instructions = [bad];
      assert.deepEqual(readLaunches(tx), []);
    }
  }
});

const listedCoin = { creator, mint, program: 'pump', ath_market_cap: 42_500 };
const indexed = {
  id: mint,
  dev: creator,
  name: 'Chill House',
  symbol: 'CHILLHOUSE',
  launchpad: 'pump.fun',
};
test('independent indexes must agree on developer and mint, and explicit unsigned records veto a label', () => {
  const find = (row, token = indexed, signed = []) => rankLaunches(creator, signed, [row], [token]);
  assert.deepEqual(find({ ...listedCoin, creator: profile }), []);
  assert.deepEqual(find(listedCoin, { ...indexed, dev: profile }), []);
  assert.deepEqual(find(listedCoin, { ...indexed, id: syntheticMint }), []);
  assert.deepEqual(find({ ...listedCoin, creator_signed_launch: false }), []);
  assert.deepEqual(find(listedCoin, indexed, [{ creator, mint, signed: false }]), []);
  assert.deepEqual(find(listedCoin, { ...indexed, name: '<span>not a name</span>' }), []);
  const [result] = find(listedCoin, { ...indexed, icon: 'https://untrusted.example/track' });
  assert.equal(result.evidence, 'indexed');
  assert.equal(result.icon, null);
  assert.equal(result.signature, undefined);
});

test('non-Pump profiles retain the launchpad and keep Jupiter conflicts separate from Pump profiles', () => {
  const [launch] = readLaunches(launchpadTransaction(letsBonk));
  const [result] = rankLaunches(launch.creator, [launch], [
    { ...listedCoin, mint: launch.mint },
  ], [{ id: launch.mint, dev: profile }]);
  assert.equal(result.platform, 'LetsBonk');
  assert.equal(result.indexedDev, profile);
  assert.equal(result.platformCreator, null);
  assert.equal(result.peak, null);
  assert.equal(result.creator, launch.creator);
  assert.equal(result.signature, launch.signature);
});

test('rank by recorded peak, fall back to current cap and never substitute FDV or quote tokens', () => {
  const second = { ...listedCoin, mint: syntheticMint, ath_market_cap: 0 };
  const other = { ...indexed, id: syntheticMint, name: 'Second', mcap: 2100000 };
  const pairs = [
    { chainId: 'solana', baseToken: { address: mint }, liquidity: { usd: 1 }, marketCap: 999999 },
    { chainId: 'solana', baseToken: { address: mint }, liquidity: { usd: 900 }, marketCap: 1250 },
    { chainId: 'base', baseToken: { address: mint }, liquidity: { usd: 2000 }, marketCap: 45000 },
    {
      chainId: 'solana',
      baseToken: { address: profile },
      quoteToken: { address: mint },
      liquidity: { usd: 3000 },
      marketCap: 130000,
    },
  ];
  const result = rankLaunches(creator, [], [second, listedCoin, listedCoin], [other, indexed], pairs);
  assert.deepEqual(
    result.map((r) => [r.name, r.marketCap, r.peak]),
    [
      ['Chill House', 1250, 42500],
      ['Second', 2100000, null],
    ],
  );
  assert.equal(
    rankLaunches(creator, [], [{ ...listedCoin, ath_market_cap: 0 }, second], [other, indexed], pairs)[0]
      .name,
    'Second',
  );
  assert.equal(rankLaunches(creator, [], [listedCoin], [{ ...indexed, fdv: 500 }])[0].marketCap, null);
});

test('signed launches remain available when every remote source is offline', async (t) => {
  const remote = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('disconnected');
  });
  const [a, b] = await Promise.all([creatorProfile(creator), creatorProfile(creator)]);
  assert.equal(a, b);
  assert.equal(a.label, 'ChillHouse Dev');
  assert.equal(a.launches[0].signature, launchSignature);
  assert.equal(a.launches[0].platformCreator, profile);
  assert.equal(a.unavailable, true);
  assert.equal(a.partial, true);
  assert.equal(remote.mock.callCount(), 4);
  assert.equal(await creatorProfile('invalid'), null);
});

test('creator discovery works without any seeded address and reports partial coverage', async (t) => {
  const address = '1'.repeat(31) + 'Z';
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.includes('pump.fun'))
      return Response.json({
        count: 300,
        coins: [{ ...listedCoin, creator: address, mint: syntheticMint }],
      });
    if (url.includes('api.jup.ag'))
      return Response.json([
        {
          ...indexed,
          id: syntheticMint,
          dev: address,
          name: 'Demo',
          audit: { devMints: 40, devMigrations: 4 },
        },
      ]);
    return Response.json([]);
  });
  const result = await creatorProfile(address);
  assert.equal(result.label, 'Demo Dev');
  assert.equal(result.launches[0].evidence, 'indexed');
  assert.equal(result.partial, true);
  assert.equal(result.sampled, 1);
  assert.deepEqual(result.stats, { total: 40, migrated: 4 });
});

import { settledTransfers } from '../server/graph.js';
import { getTransactionParsed } from '../server/rpc.js';

test('batch recipient counts are distinct per sender and exclude failed transfers', () => {
  const transfer = (source, destination) => ({
    program: 'system',
    parsed: { type: 'transfer', info: { source, destination, lamports: 100 } },
  });
  const tx = transaction(transfer('A', 'B'));
  tx.transaction.message.instructions.push(transfer('A', 'C'), transfer('A', 'C'), transfer('D', 'B'));
  assert.deepEqual(
    settledTransfers(tx).map((t) => t.solRecipients),
    [2, 2, 2, 1],
  );
  tx.meta.err = { InstructionError: [2, 'InsufficientFunds'] };
  assert.deepEqual(settledTransfers(tx), []);
});

test('parsed transaction requests accept Solana v1 receipts', async (t) => {
  let args;
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    args = JSON.parse(options.body);
    return Response.json({ result: { version: 1 } });
  });
  const result = await getTransactionParsed(launchSignature, 'https://example.invalid');
  assert.equal(args.method, 'getTransaction');
  assert.deepEqual(args.params[1], { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 });
  assert.equal(result.version, 1);
});

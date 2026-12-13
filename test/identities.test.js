import test from 'node:test';
import assert from 'node:assert/strict';
import { aliasesFor } from '../server/identities.js';

const addresses = [...'123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'].map(
  (c) => '1'.repeat(31) + c,
);
const vybe = 'https://api.vybenetwork.com/wallets/known-accounts?ownerAddress=';
const openDex = 'https://api.opendex.ws/v2/wallets/labeled?chain=SOL&query=';

// Never send network traffic or read real credentials during a unit test.
function setup(t, env, respond) {
  const previous = process.env;
  process.env = { ...env };
  t.after(() => {
    process.env = previous;
  });
  return t.mock.method(globalThis, 'fetch', respond);
}

test('unconfigured providers and invalid input do not make requests', async (t) => {
  const fetch = setup(t, {}, async () => Response.json({}));
  assert.deepEqual(await aliasesFor(addresses), {});
  process.env.VYBE_API_KEY = 'test';
  assert.deepEqual(await aliasesFor(['bad', 'a'.repeat(31), '0'.repeat(44), null]), {});
  assert.deepEqual(await aliasesFor(null), {});
  assert.equal(fetch.mock.callCount(), 0);
});

test('aggregates source-specific aliases, rejecting lookalikes, other chains and markup', async (t) => {
  const id = addresses[33];
  const wrong = id.toUpperCase();
  assert.notEqual(wrong, id);
  const fetch = setup(t, { VYBE_API_KEY: 'v', OPENDEX_API_KEY: 'o' }, async (url) => {
    if (url.startsWith(vybe))
      return Response.json({
        data: [
          { ownerAddress: wrong, name: 'wrong' },
          { ownerAddress: id, name: ' Lila ', labels: ['VC', 'KOL'] },
          { ownerAddress: id, name: 'Lila', labels: ['KOL'] },
          { ownerAddress: id, name: 'disguise\u202etext' },
        ],
      });
    return Response.json({
      wallets: [
        { chain: 'SOL', walletAddress: wrong, labels: [{ label: 'search hit' }] },
        { chain: 'RH', walletAddress: id, labels: [{ label: 'other chain' }] },
        {
          chain: 'SOL',
          walletAddress: id,
          labels: [
            { label: 'Lila', source: 'KOL' },
            { label: 'Lila', source: 'KOL' },
            { handle: '@lila', source: 'FOMO' },
            { label: '<b>token</b>' },
            null,
          ],
        },
      ],
    });
  });
  const expected = {
    [id]: [
      { name: 'Lila', source: 'Vybe', category: 'KOL' },
      { name: 'Lila', source: 'OpenDEX', category: 'KOL' },
      { name: '@lila', source: 'OpenDEX', category: 'FOMO' },
    ],
  };
  assert.deepEqual(await aliasesFor([id, id]), expected);
  assert.deepEqual(await aliasesFor([id]), expected);
  assert.deepEqual(
    fetch.mock.calls.map((c) => [
      c.arguments[0],
      c.arguments[1].headers['X-API-Key'],
      c.arguments[1].redirect,
    ]),
    [
      [vybe + id, 'v', 'error'],
      [openDex + id, 'o', 'error'],
    ],
  );
  delete process.env.VYBE_API_KEY;
  assert.deepEqual(await aliasesFor([id]), { [id]: expected[id].slice(1) });
});

test('coalesces concurrent requests and expires both positive and negative results', async (t) => {
  const id = addresses[35];
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let found = false;
  const fetch = setup(t, { VYBE_API_KEY: 'v' }, async () =>
    Response.json({ data: found ? [{ ownerAddress: id, entityName: 'Desk', labels: ['MM'] }] : [] }),
  );
  await Promise.all([aliasesFor([id]), aliasesFor([id])]);
  found = true;
  assert.deepEqual(await aliasesFor([id]), {});
  assert.equal(fetch.mock.callCount(), 1);
  now += 61_000;
  assert.deepEqual((await aliasesFor([id]))[id], [{ name: 'Desk', source: 'Vybe', category: 'MM' }]);
  found = false;
  now += 601_000;
  assert.deepEqual(await aliasesFor([id]), {});
  assert.equal(fetch.mock.callCount(), 3);
});

test('a failed or malformed response remains retryable and does not erase another provider', async (t) => {
  const id = addresses[38];
  let attempt = 0;
  setup(t, { VYBE_API_KEY: 'v', OPENDEX_API_KEY: 'o' }, async (url) => {
    if (url.startsWith(openDex))
      return Response.json({
        wallets: [{ chain: 'SOL', walletAddress: id, labels: [{ label: 'Alias' }] }],
      });
    attempt++;
    if (attempt === 1) throw new Error('network');
    if (attempt === 2) return Response.json({ data: { invalid: true } });
    return Response.json({ data: [{ ownerAddress: id, name: 'Desk' }] });
  });
  assert.equal((await aliasesFor([id]))[id][0].source, 'OpenDEX');
  assert.equal((await aliasesFor([id]))[id].length, 1);
  assert.equal((await aliasesFor([id]))[id].length, 2);
});

test('bounds large scans and backs off on quota exhaustion', async (t) => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  let limited = false;
  const fetch = setup(t, { OPENDEX_API_KEY: 'o' }, async () =>
    limited ? new Response(null, { status: 429 }) : Response.json({ wallets: [] }),
  );
  await aliasesFor(addresses);
  assert.equal(fetch.mock.callCount(), 8);
  limited = true;
  await aliasesFor(addresses);
  await aliasesFor([addresses.at(-1)]);
  assert.equal(fetch.mock.callCount(), 9);
  now += 61_000;
  await aliasesFor([addresses.at(-1)]);
  assert.equal(fetch.mock.callCount(), 10);
});

test('public profile facts work offline and only for the exact account', async (t) => {
  const fetch = setup(t, {}, async () => Response.json({}));
  const address = 'CyaE1VxvBrahnPWkqm5VsdCvyS2QmNht2UFrKJHga54o';
  const rows = await aliasesFor([address, address.replace('Brahn', 'BrahN')]);
  assert.deepEqual(Object.keys(rows), [address]);
  assert.equal(rows[address][0].source, 'Solscan profile');
  assert.equal(fetch.mock.callCount(), 0);
});

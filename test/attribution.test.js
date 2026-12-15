import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runnerImport } from 'vite';

test('the data credit links to the API and keeps the logo decorative', async () => {
  const file = fileURLToPath(new URL('../src/GeckoCredit.jsx', import.meta.url));
  const { module } = await runnerImport(file, { esbuild: { jsx: 'automatic' } });
  const html = renderToStaticMarkup(createElement(module.default));
  assert.match(html, /<a\b[^>]*class="[^"]*\bgecko-credit\b/);
  assert.match(html, /<a\b[^>]*href="https:\/\/www\.coingecko\.com\/en\/api"/);
  assert.match(html, /<img\b[^>]*src="\/brands\/coingecko\.svg"/);
  assert.match(html, /<img\b[^>]*alt=""/);
  assert.equal(html.replace(/<[^>]+>/g, '').trim(), 'Data by Coingecko API');
});

test('the wallet panel distinguishes Solana RPC balances from unavailable data', async () => {
  const file = fileURLToPath(new URL('../src/Inspector.jsx', import.meta.url));
  const { module: { walletBalance } } = await runnerImport(file, { esbuild: { jsx: 'automatic' } });
  assert.equal(walletBalance({ context: { slot: 123 }, value: 1250000000 }), '1.25 SOL');
  assert.equal(walletBalance({ value: 0 }), '0.00 SOL');
  assert.equal(walletBalance({ value: 1 }), '0.000000001 SOL');
  for (const unavailable of [0, null, {}, { value: -1 }, { value: null }, { value: NaN }])
    assert.equal(walletBalance(unavailable), 'Unavailable');
});

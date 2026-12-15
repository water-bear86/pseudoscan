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

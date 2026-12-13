// Solana RPC client — throttled, retried. Accepts a per-call endpoint override
// so the app can point at a private RPC (Helius/QuickNode/Triton) at runtime.

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ENV_FILE = join(__dirname, '..', '.env');

function readEnvFile() {
  try {
    if (!existsSync(ENV_FILE)) return '';
    for (const line of readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const m = line.match(/^\s*SOLANA_RPC_URL=(.+)\s*$/);
      if (m) return m[1].trim();
    }
  } catch {
    /* ignore */
  }
  return '';
}

export const DEFAULT_RPC_URL =
  process.env.SOLANA_RPC_URL || readEnvFile() || 'https://api.mainnet-beta.solana.com';

const MIN_GAP = 120; // ms between request *starts*
const CONCURRENCY = 6;

let lastStart = 0;
let active = 0;
const waiters = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function acquire() {
  if (active < CONCURRENCY) {
    active++;
    return;
  }
  await new Promise((r) => waiters.push(r));
  active++;
}
function release() {
  active--;
  if (waiters.length) waiters.shift()();
}

const RETRYABLE = new Set([429, -32005, -32001, -32429, -32007, -32603]);

export async function rpc(method, params, baseUrl = DEFAULT_RPC_URL, { signal } = {}) {
  signal ??= AbortSignal.timeout(20_000);
  signal?.throwIfAborted();
  await acquire();
  try {
    const now = Date.now();
    const wait = Math.max(0, MIN_GAP - (now - lastStart));
    lastStart = now + wait;
    if (wait) await sleep(wait);

    for (let attempt = 0; attempt < 5; attempt++) {
      signal?.throwIfAborted();
      const res = await fetch(baseUrl, {
        signal,
        redirect: 'error',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (!res.ok) {
        if (res.status === 429 || res.status >= 500) {
          await sleep(600 * (attempt + 1));
          continue;
        }
        throw new Error(`HTTP ${res.status} from RPC`);
      }
      const json = await res.json();
      if (json.error) {
        const code = json.error.code;
        if (RETRYABLE.has(code)) {
          await sleep(600 * (attempt + 1));
          continue;
        }
        if (code === -32601) throw new Error(`${method} not supported by RPC`);
        throw new Error(json.error.message || JSON.stringify(json.error));
      }
      return json.result;
    }
    throw new Error(`RPC rate-limited after retries (${method})`);
  } finally {
    release();
  }
}

export async function getSignaturesForAddress(address, limit = 15, baseUrl) {
  try {
    return await rpc('getSignaturesForAddress', [address, { limit }], baseUrl);
  } catch {
    return [];
  }
}

export async function getTransactionParsed(signature, baseUrl) {
  try {
    return await rpc(
      'getTransaction',
      [signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }],
      baseUrl,
    );
  } catch {
    return null;
  }
}

export async function getTokenAccountsByOwner(owner, programId, baseUrl) {
  try {
    return await rpc(
      'getTokenAccountsByOwner',
      [owner, { programId }, { encoding: 'jsonParsed' }],
      baseUrl,
    );
  } catch {
    return { value: [] };
  }
}

export async function getBalance(address, baseUrl) {
  try {
    return await rpc('getBalance', [address], baseUrl);
  } catch {
    return 0;
  }
}

export async function getTransactions(signatures, baseUrl) {
  return Promise.all(signatures.map((s) => getTransactionParsed(s, baseUrl)));
}

export async function getMultipleAccounts(addresses, baseUrl) {
  try {
    return await rpc('getMultipleAccounts', [addresses, { encoding: 'base64' }], baseUrl);
  } catch {
    return { value: [] };
  }
}

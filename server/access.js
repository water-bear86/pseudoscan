import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createSignInMessage, verifySignIn } from '@solana/wallet-standard-util';
import bs58 from 'bs58';
import { isAddress } from './names.js';

const CHALLENGE_SECONDS = 5 * 60;
const SESSION_SECONDS = 8 * 60 * 60;
const productionOrigin = 'https://pseudoscan.xyz';
const error = (status, message) => ({ status, data: { error: message } });
const ok = data => ({ status: 200, data });

// Fixed lifetime, insertion order. A flood of challenges cannot evict sessions.
function store(seconds, capacity) {
  const entries = new Map();
  return {
    prune(now) {
      for (const [key, entry] of entries) {
        if (entry.expires > now) break;
        entries.delete(key);
      }
    },
    put(origin, value, now) {
      if (entries.size >= capacity) entries.delete(entries.keys().next().value);
      const key = randomBytes(32).toString('hex');
      entries.set(key, { origin, value, expires: now + seconds * 1000 });
      return key;
    },
    get(key, origin) {
      const entry = entries.get(key);
      return entry?.origin === origin ? entry.value : null;
    },
    remove(key, origin) {
      if (entries.get(key)?.origin === origin) entries.delete(key);
    },
  };
}

function readCookie(header, name) {
  const pair = header?.split(/;\s*/).find(item => item.startsWith(name + '='));
  return pair?.slice(name.length + 1);
}

function validSignature(input, { address, message, signature }) {
  if (address !== input.address || typeof signature !== 'string' || signature.length !== 88) return false;
  const bytes = Buffer.from(signature, 'base64');
  if (bytes.length !== 64 || bytes.toString('base64') !== signature) return false;
  // Only accept the exact SIWS bytes issued by this server.
  const signedMessage = createSignInMessage(input);
  if (Buffer.from(signedMessage).toString('base64') !== message) return false;
  try {
    return verifySignIn(input, {
      account: { address, publicKey: bs58.decode(address) }, signedMessage, signature: bytes,
    });
  } catch {
    return false;
  }
}

export function createAccess({ hosted = true, judgeCodeHashes = process.env.PSEUDO_JUDGE_CODE_HASHES } = {}) {
  const hashes = (judgeCodeHashes || '').split(/[,\s]+/).filter(s => /^[\da-f]{64}$/i.test(s))
    .map(s => Buffer.from(s, 'hex'));
  const challenges = store(CHALLENGE_SECONDS, 1024);
  const sessions = store(SESSION_SECONDS, 4096);
  const prefix = hosted ? '__Host-pseudo-' : 'pseudo-';
  const cookie = (name, value, seconds) =>
    prefix + name + '=' + value + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' + seconds + (hosted ? '; Secure' : '');
  const session = (wallet = null, judge = false) => ({ wallet, judge, codes: hashes.length > 0 });

  return (req, res, path, body = {}) => {
    res.setHeader('Cache-Control', 'no-store');
    const route = path.slice('/api/access/'.length);
    if (!['session', 'challenge', 'verify', 'logout', 'code'].includes(route)) return error(404, 'Unknown sign-in route.');
    const method = route === 'session' ? 'GET' : 'POST';
    if (req.method !== method) {
      res.setHeader('Allow', method);
      return error(405, 'Unsupported sign-in method.');
    }
    const { host, origin: sent, cookie: header } = req.headers;
    // An untrusted Host or forwarding header must never set the production SIWS domain.
    const origin = hosted ? productionOrigin
      : /^(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(host) ? 'http://' + host : null;
    const site = req.headers['sec-fetch-site'];
    if (!origin || ((method === 'POST' || sent !== undefined) && sent !== origin) ||
        (site && site !== 'same-origin' && site !== 'none')) {
      return error(403, 'Open Pseudo directly to sign in.');
    }
    if (method === 'POST' && req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
      return error(415, 'Expected a JSON request.');

    const now = Date.now();
    challenges.prune(now);
    sessions.prune(now);
    const challengeKey = readCookie(header, prefix + 'challenge');
    const sessionKey = readCookie(header, prefix + 'session');
    if (route === 'session') return ok(sessions.get(sessionKey, origin) || session());

    if (route === 'challenge') {
      if (!isAddress(body.address)) return error(400, 'Select a valid Solana wallet.');
      const input = {
        domain: new URL(origin).host,
        address: body.address,
        statement: 'Sign in to Pseudo. This does not authorize a transaction or transfer.',
        uri: origin,
        version: '1',
        chainId: 'solana:mainnet',
        nonce: randomBytes(24).toString('hex'),
        issuedAt: new Date(now).toISOString(),
        expirationTime: new Date(now + CHALLENGE_SECONDS * 1000).toISOString(),
      };
      challenges.remove(challengeKey, origin);
      const key = challenges.put(origin, input, now);
      res.setHeader('Set-Cookie', cookie('challenge', key, CHALLENGE_SECONDS));
      return ok({ input });
    }

    let next = session();
    if (route === 'verify') {
      const input = challenges.get(challengeKey, origin);
      // Consume before verification. Even an unsuccessful attempt needs a fresh nonce.
      challenges.remove(challengeKey, origin);
      if (!input || !validSignature(input, body)) return error(401, 'Could not verify your wallet. Sign in again.');
      next = session(input.address);
    } else if (route === 'code') {
      if (!hashes.length) return error(403, 'Judge codes are disabled.');
      const code = typeof body.code === 'string' ? body.code.trim() : '';
      const digest = createHash('sha256').update(code).digest();
      let match = false;
      for (const hash of hashes) match = timingSafeEqual(digest, hash) || match;
      if (!code || !match) return error(401, 'Check the judge code and try again.');
      next = session(null, true);
    }

    // Rotate on every successful sign-in. Logout also cancels pending prompts.
    challenges.remove(challengeKey, origin);
    sessions.remove(sessionKey, origin);
    const key = route === 'logout' ? '' : sessions.put(origin, next, now);
    res.setHeader('Set-Cookie', [
      cookie('challenge', '', 0),
      cookie('session', key, key ? SESSION_SECONDS : 0),
    ]);
    return ok(next);
  };
}

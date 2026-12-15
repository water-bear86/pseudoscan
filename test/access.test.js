import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createSignInMessage } from '@solana/wallet-standard-util';
import bs58 from 'bs58';
import { Readable } from 'node:stream';
import { createApi } from '../server/plugin.js';
import { createAccess } from '../server/access.js';

const origin = 'https://pseudoscan.xyz';
const guest = { wallet: null, judge: false, codes: false };
const hosted = () => createAccess({ hosted: true, judgeCodeHashes: '' });
const digest = code => createHash('sha256').update(code).digest('hex');

function wallet() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const address = bs58.encode(Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url'));
  return {
    address,
    sign(input) {
      const message = Buffer.from(createSignInMessage(input));
      return { address, message: message.toString('base64'), signature: sign(null, message, privateKey).toString('base64') };
    },
  };
}

function send(access, route, body = {}, cookie = '', headers = {}, method = route === 'session' ? 'GET' : 'POST') {
  const req = {
    method,
    headers: {
      host: 'pseudoscan.xyz', cookie, 'content-type': 'application/json; charset=utf-8',
      ...(method === 'POST' && { origin }), ...headers,
    },
  };
  const response = {};
  const res = { setHeader(name, value) { response[name] = value; } };
  const { status, data } = access(req, res, '/api/access/' + route, body);
  assert.equal(response['Cache-Control'], 'no-store');
  const cookies = [response['Set-Cookie']].flat().filter(Boolean);
  const next = cookies.find(s => !s.includes('Max-Age=0'))?.split(';')[0];
  return { status, data, cookies, next };
}

test('SIWS binds the exact message to the browser and permits one successful signature', () => {
  const access = hosted();
  const signer = wallet();
  assert.deepEqual(send(access, 'session').data, guest);
  const start = send(access, 'challenge', { address: signer.address }, '', {
    host: 'proxy.invalid', 'x-forwarded-host': 'evil.invalid',
  });
  const { input } = start.data;
  assert.equal(input.domain, 'pseudoscan.xyz');
  assert.equal(input.uri, origin);
  assert.equal(input.address, signer.address);
  assert.equal(input.version, '1');
  assert.equal(input.chainId, 'solana:mainnet');
  assert.match(input.nonce, /^[A-Za-z0-9]{8,}$/);
  assert.equal(Date.parse(input.expirationTime) - Date.parse(input.issuedAt), 300_000);
  assert.ok(!start.next.includes(input.nonce));
  const signed = signer.sign(input);
  assert.equal(send(access, 'verify', signed).status, 401);
  const login = send(access, 'verify', signed, start.next);
  assert.equal(login.status, 200);
  assert.deepEqual(login.data, { ...guest, wallet: signer.address });
  assert.deepEqual(send(access, 'session', {}, login.next).data, login.data);
  assert.equal(send(access, 'verify', signed, start.next).status, 401);
  assert.deepEqual(send(hosted(), 'session', {}, login.next).data, guest);
  for (const header of [...start.cookies, ...login.cookies]) {
    assert.match(header, /^__Host-/);
    for (const attr of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Strict']) assert.ok(header.split('; ').includes(attr));
    assert.doesNotMatch(header, /Domain=/i);
    assert.ok(!header.includes(signer.address));
  }
});

test('SIWS rejects altered fields, invalid encodings, incorrect signers and replay after rejection', () => {
  const access = hosted();
  const a = wallet(), b = wallet();
  for (const invalid of [
    input => a.sign({ ...input, nonce: 'different' }),
    input => a.sign({ ...input, domain: 'wrong.invalid' }),
    input => a.sign({ ...input, uri: 'https://wrong.invalid' }),
    input => ({ ...a.sign(input), address: b.address }),
    input => ({ ...b.sign(input), address: a.address }),
    input => ({ ...a.sign(input), signature: Buffer.alloc(64).toString('base64') }),
    input => ({ ...a.sign(input), signature: '*'.repeat(88) }),
    input => ({ ...a.sign(input), message: a.sign(input).message + '\n' }),
    () => ({ address: a.address, signature: [], message: {} }),
  ]) {
    const start = send(access, 'challenge', { address: a.address });
    const result = send(access, 'verify', invalid(start.data.input), start.next);
    assert.equal(result.status, 401);
    assert.ok(!JSON.stringify(result).includes(a.address));
    assert.equal(result.cookies.length, 0);
    assert.equal(send(access, 'verify', a.sign(start.data.input), start.next).status, 401);
  }
});

test('Only same-origin JSON writes can change access, with loopback allowed only in development', () => {
  const access = hosted();
  const signer = wallet();
  const body = { address: signer.address };
  for (const invalid of [undefined, 'null', 'http://pseudoscan.xyz', origin + '.invalid', 'http://localhost:5173']) {
    for (const path of ['challenge', 'verify', 'logout', 'code']) {
      assert.equal(send(access, path, body, '', { origin: invalid }).status, 403);
    }
  }
  assert.equal(send(access, 'session', {}, '', { 'sec-fetch-site': 'cross-site' }).status, 403);
  assert.equal(send(access, 'challenge', body, '', { 'content-type': 'text/plain' }).status, 415);
  assert.equal(send(access, 'challenge', { address: 'not an address' }).status, 400);
  assert.equal(send(access, 'challenge', body, '', {}, 'GET').status, 405);
  assert.equal(send(access, 'unknown').status, 404);
  const dev = createAccess({ hosted: false, judgeCodeHashes: '' });
  const local = host => ({ host, origin: 'http://' + host });
  assert.equal(send(dev, 'challenge', body, '', local('localhost.invalid')).status, 403);
  for (const host of ['localhost:5173', '127.0.0.1:8080']) {
    const start = send(dev, 'challenge', body, '', local(host));
    assert.equal(start.data.input.domain, host);
    const signed = signer.sign(start.data.input);
    assert.equal(send(dev, 'verify', signed, start.next, local('localhost:8888')).status, 401);
    const login = send(dev, 'verify', signed, start.next, local(host));
    assert.equal(login.data.wallet, signer.address);
    assert.deepEqual(send(dev, 'session', {}, login.next, local('localhost:8888')).data, guest);
  }
});

test('New prompts retire older nonces and both cookies expire on the server', t => {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const access = hosted();
  const signer = wallet();
  const prompt = cookie => send(access, 'challenge', { address: signer.address }, cookie);
  const verify = start => send(access, 'verify', signer.sign(start.data.input), start.next);
  const first = prompt();
  const second = prompt(first.next);
  assert.notEqual(first.data.input.nonce, second.data.input.nonce);
  assert.equal(verify(first).status, 401);
  now = Date.parse(second.data.input.expirationTime);
  assert.equal(verify(second).status, 401);
  const login = verify(prompt());
  assert.equal(login.status, 200);
  now += 8 * 3600_000;
  assert.deepEqual(send(access, 'session', {}, login.next).data, guest);
});

test('Hashed judge codes work without wallets, rotate sessions, and sign out revokes pending prompts', () => {
  const code = 'temporary judge fixture';
  const disabled = createAccess({ judgeCodeHashes: code });
  assert.deepEqual(send(disabled, 'session').data, guest);
  assert.equal(send(disabled, 'code', { code }).status, 403);
  const access = createAccess({ judgeCodeHashes: digest('first') + ', ' + digest(code).toUpperCase() });
  assert.equal(send(access, 'session').data.codes, true);
  for (const invalid of ['', null, [], code.toUpperCase(), digest(code)]) {
    const result = send(access, 'code', { code: invalid });
    assert.equal(result.status, 401);
    assert.ok(!JSON.stringify(result).includes(digest(code)));
  }
  const judge = send(access, 'code', { code });
  assert.deepEqual(judge.data, { wallet: null, judge: true, codes: true });
  assert.deepEqual(send(access, 'session', {}, judge.next).data, judge.data);
  const signer = wallet();
  const prompt = send(access, 'challenge', { address: signer.address }, judge.next);
  const login = send(access, 'verify', signer.sign(prompt.data.input), judge.next + '; ' + prompt.next);
  assert.notEqual(login.next, judge.next);
  assert.deepEqual(login.data, { wallet: signer.address, judge: false, codes: true });
  assert.equal(send(access, 'session', {}, judge.next).data.judge, false);
  const pending = send(access, 'challenge', { address: signer.address }, login.next);
  const logout = send(access, 'logout', {}, login.next + '; ' + pending.next);
  assert.deepEqual(logout.data, { ...guest, codes: true });
  assert.equal(logout.cookies.length, 2);
  for (const header of logout.cookies) assert.match(header, /Max-Age=0/);
  assert.equal(send(access, 'session', {}, login.next).data.wallet, null);
  assert.equal(send(access, 'verify', signer.sign(pending.data.input), pending.next).status, 401);
});

test('Hosted API preserves sign-in cookies and exposes no checkout or payment routes', async () => {
  const api = createApi({ hosted: true });
  async function request(url, body, cookie) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    Object.assign(req, {
      url, method: body ? 'POST' : 'GET', socket: {},
      headers: { host: 'pseudoscan.xyz', origin, cookie, 'content-type': 'application/json' },
    });
    const res = { setHeader(k, v) { this[k] = v; }, end(data) { this.data = JSON.parse(data); } };
    await api(req, res, () => { res.statusCode = 404; });
    return res;
  }
  const signer = wallet();
  const start = await request('/api/access/challenge', { address: signer.address });
  assert.equal(start.statusCode, 200);
  const prompt = start['Set-Cookie'].split(';')[0];
  const login = await request('/api/access/verify', signer.sign(start.data.input), prompt);
  assert.equal(login.statusCode, 200);
  const session = login['Set-Cookie'].find(s => s.startsWith('__Host-pseudo-session=')).split(';')[0];
  const current = await request('/api/access/session', null, session);
  assert.equal(current['Cache-Control'], 'no-store');
  assert.equal(current.data.wallet, signer.address);
  for (const url of ['/api/checkout', '/api/payments', '/api/access/checkout'])
    assert.equal((await request(url, {}, session)).statusCode, 404);
  assert.equal((await request('/api/access/logout', {}, session)).statusCode, 200);
  assert.equal((await request('/api/access/session', null, session)).data.wallet, null);
});

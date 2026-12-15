import { useEffect, useRef, useState } from 'react';
import { getWallets } from '@wallet-standard/app';
import { post } from './api.js';
import { short } from './util.js';
import './access.css';

const registry = getWallets();
const solana = account => account.chains?.some(chain => chain.startsWith('solana:'));
const wallets = () => registry.get().filter(wallet =>
  solana(wallet) && wallet.features['standard:connect'] &&
  (wallet.features['solana:signIn'] || wallet.features['solana:signMessage']));
const base64 = bytes => btoa(String.fromCharCode(...bytes));

// Never display arbitrary instructions from wallet errors in the sign-in dialog.
async function promptWallet(request) {
  try {
    return await request();
  } catch (err) {
    const cancelled = err?.code === 4001 || /cancel|reject|declin/i.test(err?.message);
    throw new Error(cancelled ? 'Sign-in cancelled. You can try again or continue as a guest.'
      : 'Couldn’t reach your wallet. Unlock it and try again.');
  }
}

async function signIn(wallet, signal, setPending) {
  const features = wallet.features;
  const { accounts } = await promptWallet(() => features['standard:connect'].connect());
  signal.throwIfAborted();
  const account = accounts.find(solana);
  if (!account) throw new Error('Choose a Solana account in your wallet and try again.');
  const { address } = account;
  const { input } = await post('/api/access/challenge', { address }, signal);
  if (input.domain !== location.host || input.uri !== location.origin || input.address !== address)
    throw new Error('The sign-in request doesn’t match this site or wallet.');
  setPending('Approve the sign-in message in ' + wallet.name + '.');
  let result;
  if (features['solana:signIn']) {
    [result] = await promptWallet(() => features['solana:signIn'].signIn(input));
    if (result.account.address !== address) throw new Error('Your wallet changed. Please sign in again.');
  } else {
    const { createSignInMessage } = await import('@solana/wallet-standard-util');
    signal.throwIfAborted();
    [result] = await promptWallet(() => features['solana:signMessage'].signMessage({
      account, message: createSignInMessage(input),
    }));
  }
  signal.throwIfAborted();
  return post('/api/access/verify', {
    address, signature: base64(result.signature), message: base64(result.signedMessage),
  }, signal);
}

export default function Access() {
  const dialog = useRef(null);
  const operation = useRef(null);
  const [available, setAvailable] = useState(wallets);
  const [session, setSession] = useState({});
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const signedIn = session.judge || session.wallet;
  const label = session.wallet ? short(session.wallet) : session.judge ? 'Judge' : 'Sign in';

  useEffect(() => {
    const update = () => setAvailable(wallets());
    const off = [registry.on('register', update), registry.on('unregister', update)];
    update();
    refresh();
    const onFocus = () => { if (!operation.current) refresh(); };
    window.addEventListener('focus', onFocus);
    return () => {
      operation.current?.abort();
      off.forEach(remove => remove());
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  async function refresh() {
    const controller = new AbortController();
    operation.current = controller;
    try {
      const response = await fetch('/api/access/session', { signal: controller.signal });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (!controller.signal.aborted) setSession(data);
    } catch {
      if (dialog.current?.open && !controller.signal.aborted) setError('Couldn’t check your session. Try again shortly.');
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }

  async function run(message, action) {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setPending(message);
    setError('');
    try {
      const data = await action(controller.signal);
      if (controller.signal.aborted) return;
      setSession(data);
      dialog.current.close();
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof TypeError ? 'Couldn’t connect. Check your wallet and network and try again.'
        : err?.message || 'Couldn’t complete the request. Try again.');
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setPending('');
      }
    }
  }

  function reset() {
    operation.current?.abort();
    operation.current = null;
    setError('');
    setPending('');
    dialog.current.querySelector('form')?.reset();
    dialog.current.querySelector('details')?.removeAttribute('open');
  }

  return (
    <>
      <button type="button" className="ps-account" data-active={!!signedIn}
        title={signedIn ? 'Account · ' + label : 'Sign in with Solana'}
        aria-label={signedIn ? 'Account · ' + label : 'Sign in with Solana'}
        aria-haspopup="dialog" onClick={() => {
          dialog.current.showModal();
          if (!operation.current) refresh();
        }}>
        <svg aria-hidden="true" viewBox="0 0 24 20" width="17" fill="currentColor">
          <path d="M4 1H24L20 5H0ZM0 8H20L24 12H4ZM4 15H24L20 19H0Z" />
        </svg>
        <span className={session.wallet ? 'ps-address' : ''}>{label}</span>
      </button>
      <dialog className="ps-access" ref={dialog} aria-labelledby="access-title"
        onClose={reset} onKeyDown={event => event.stopPropagation()}
        onClick={event => { if (event.target === dialog.current) dialog.current.close(); }}>
        <div className="ps-access-body">
          <div className="ps-access-header">
            <img src="/pseudo-mark.svg" width="28" height="28" alt="" />
            <img src="/pseudo.svg" width="112" alt="Pseudo" />
            <button className="ps-dismiss" type="button" aria-label="Close" onClick={() => dialog.current.close()}>✕</button>
          </div>
          {signedIn ? (
            <>
              <h2 id="access-title">{session.judge ? 'Judge access' : 'Signed in'}</h2>
              {session.wallet && <code>{session.wallet}</code>}
              <p>All tools are free. Signing out keeps your current search open.</p>
              <button className="ps-action" type="button" disabled={!!pending}
                onClick={() => run('Signing out…', signal => post('/api/access/logout', {}, signal))}>Sign out</button>
            </>
          ) : (
            <>
              <h2 id="access-title">Sign in with <em>Solana</em></h2>
              <p>Sign a message to verify your wallet. No transaction or fee.</p>
              {available.length ? available.map(wallet => (
                <button key={wallet.name} type="button" className="ps-wallet" disabled={!!pending}
                  onClick={() => run('Open ' + wallet.name + ' to connect.', signal => signIn(wallet, signal, setPending))}>
                  {typeof wallet.icon === 'string' && wallet.icon.startsWith('data:image/') && <img src={wallet.icon} alt="" width="24" height="24" />}
                  {wallet.name}<span aria-hidden="true">→</span>
                </button>
              )) : (
                <div className="ps-no-wallet">
                  <strong>No wallet detected</strong>
                  Open this site in your Solana wallet’s browser or enable its extension.
                </div>
              )}
              {session.codes && (
                <details className="ps-code">
                  <summary>Have a judge code?</summary>
                  <p>Judges can sign in without a wallet.</p>
                  <form onSubmit={event => {
                    event.preventDefault();
                    const code = new FormData(event.currentTarget).get('code');
                    run('Checking code…', signal => post('/api/access/code', { code }, signal));
                  }}>
                    <input aria-label="Judge code" name="code" required autoComplete="off" autoCapitalize="none"
                      spellCheck="false" type="password" placeholder="Judge code" maxLength="128" />
                    <button className="ps-action" disabled={!!pending}>Apply</button>
                  </form>
                </details>
              )}
            </>
          )}
          {pending && <p role="status">{pending}</p>}
          {error && <p role="alert">{error}</p>}
          {!signedIn && <button type="button" className="ps-guest" onClick={() => dialog.current.close()}>
            Continue as guest
          </button>}
        </div>
      </dialog>
    </>
  );
}

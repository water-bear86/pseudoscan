import { useEffect, useState } from 'react';

function ActionIcon({ path }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={path} />
    </svg>
  );
}

// Keep address tools in the same order in every inspector. A view can
// prepend its own action, such as expanding a branch or tracing a transfer.
export function WalletActions({ address, onWallet, children }) {
  const [feedback, setFeedback] = useState(null);
  const copied = feedback?.address === address && feedback.ok;
  useEffect(() => {
    if (!feedback?.ok) return;
    const timer = setTimeout(() => setFeedback(null), 1800);
    return () => clearTimeout(timer);
  }, [feedback]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setFeedback({ address, ok: true });
    } catch {
      setFeedback({ address, ok: false });
    }
  }
  return (
    <>
      <div className="wallet-actions" role="group" aria-label="Wallet actions">
        {children}
        {onWallet && (
          <button type="button" className="wallet-primary" aria-label="Explore wallet"
            title="Explore wallet" onClick={() => onWallet(address)}>
            <ActionIcon path="M6 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM18 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM18 16a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM9 10l6-4M9 13l6 5" />
            Explore
          </button>
        )}
        <button type="button" aria-label={copied ? 'Wallet address copied' : 'Copy wallet address'}
          title="Copy wallet address" onClick={copy}>
          <ActionIcon path={copied ? 'm4 12 5 5L20 6' : 'M9 9h11v12H9zM15 6V3H4v12h2'} />
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </button>
        <a href={'https://solscan.io/account/' + encodeURIComponent(address)}
          target="_blank" rel="noreferrer" aria-label="View wallet on Solscan" title="View wallet on Solscan">
          <ActionIcon path="M14 3h7v7M21 3 10 14M10 5H4v15h15v-6" />
          Solscan
        </a>
      </div>
      {feedback?.address === address && !feedback.ok && (
        <label className="wallet-manual-copy">Copy this address manually
          <input readOnly autoFocus onFocus={(e) => e.target.select()} value={address} />
        </label>
      )}
    </>
  );
}

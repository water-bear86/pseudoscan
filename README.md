# Psuedo

A visual graph of wallet-to-wallet interactions on Solana.

- **Explore** — enter a wallet, Psuedo crawls on-chain transfers and draws every
  connected account at a configurable depth (1–3 hops).
- **Find link** — enter two addresses, Psuedo runs a bidirectional search to find
  the shortest interaction path between them.

No API key required to start — it works on the public Solana RPC out of the box.
That endpoint is heavily rate-limited, though, so paste a Helius / QuickNode /
Triton URL into the ⚙ settings (top-right) for fast, deep crawls.

## Run

```bash
npm install
npm run dev
```

Open http://localhost:5173.

## How it works

For each wallet, Psuedo fetches recent transaction signatures (plus its funded
token accounts, so SPL transfers are captured too), decodes each transaction, and
extracts wallet-to-wallet edges from SOL (`system.transfer`) and SPL
(`transfer`/`transferChecked`) instructions. The graph is built with a
breadth-first crawl; the link finder uses bidirectional BFS.

Accounts are classified on the fly (one batched `getMultipleAccounts` call) as
**wallet** vs **infrastructure** (program / pool / token). Wallets recurse;
pools and DEX routers are drawn as dimmed diamonds and terminate the crawl —
click any of them to expand what's on the other side (e.g. every wallet that
traded through a given Raydium pool).

## Names

Nodes auto-resolve to a name when one is known. You can also type a `.sol`/`.sns`
name into either input and it resolves to the wallet first.

- Keyless (default): Solana Name Service via Web3.bio — reverse lookup is
  best-effort (a wallet with no registered/primary name stays anonymous).
- Optional: set `ARKHAM_API_KEY` to add Arkham entity labels as a fallback for
  wallets Web3.bio doesn't name.

## Limitations

- The public RPC rate-limits `getTransaction` hard (429s under load), so scans
  are slow without a private endpoint. Paste one in the ⚙ settings.
- Transaction history comes from `getSignaturesForAddress`, which returns up to
  ~1000 signatures per account (roughly the last few months for an active wallet).
  Psuedo samples the most recent ~60–100 per wallet to stay within rate limits.
- Token transfers are captured via the wallet's funded token accounts; transfers
  through arbitrary third-party accounts a wallet never directly owns may be
  missed.
- Transfer amounts are shown in raw units (lamports / token base units), not USD.

## Donate

If you found this to be useful, consider donating by sending magic internet monies to:

```text
sol: 79TNuyFNZWhDeFF1RUNA5Xk9Pccvb7xPYqLukBxCeWbb
evm: 0xa2c0abd1a1fcb5aee12f80651ae7f646371a66ed
```

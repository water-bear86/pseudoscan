# PSEUDO · Is Anon Anonymous?

[Replay Miami Golf Dinner in Buyers](https://pseudoscan.xyz/?replay=ARpfgfwwRRALpacJqNfZATQtSDrxR8FiaeCHCJaqkfHm&at=1797120972&view=buyers) · [Try the penny filter](https://pseudoscan.xyz/?replay=ARpfgfwwRRALpacJqNfZATQtSDrxR8FiaeCHCJaqkfHm&at=1797120972&view=buyers&min=0.01) · [Open PSEUDO](https://pseudoscan.xyz/)

**How much did 1,765 buying addresses spend between them? Three dollars.**

PSEUDO lets you replay a Solana market in 3D, check who funded the wallets and open the transactions behind a price move. You can investigate as a guest.

## Try it in a minute

1. Open **Buyers** above at **00:16:12 UTC on December 13, 2026**. By that second, 1,812 addresses had made 2,138 buys in the captured PumpSwap data. Earlier buyers sit nearer the mint. Dot size shows spend.
2. Tap **1¢** beside **Minimum buy**. Just **47** addresses made a purchase of at least one cent. Each of the 1,765 hidden addresses made one smaller buy. Together they spent $3.0027697 before network fees.
3. Choose **Shared funders**, then **Side**. Select a purple sender to see direct SOL payments. Higher senders paid more wallets. Wallets below the disc sold down from their estimated peak.
4. Open [Activity one second later](https://pseudoscan.xyz/?replay=ARpfgfwwRRALpacJqNfZATQtSDrxR8FiaeCHCJaqkfHm&at=1797120973&view=activity). The last indexed swap price fell **98.76%** between two tiny trades. Check [the withdrawal and sale](https://pseudoscan.xyz/?tx=2BSY2Hs3VjQxxmingEaG19G6jaWERqTzsHzRmJrALGJxqrBunCBfddNR8JqGunUDGMgFgXCx93wgN4xhAYeEPqRs). The pool’s wrapped SOL balance fell from **160.539431684 to 1.785553139 SOL**. [A second withdrawal](https://solscan.io/tx/5B5VRpPreRgzxuNEUZXoJmRhstAEtnyaQ2hWGcVqMWkru2hRKw1GrEB4kUUnasc7wFXKXz1R8x9YXHXyp9cptGWQ) 92 seconds later took the balance from **1.805367124 SOL to one lamport**.

Data by [Coingecko API](https://www.coingecko.com/en/api), captured December 15, 2026. Counts use each swap’s `tx_from_address`, which can be a fee payer. One person can use several addresses.

![Miami Golf Dinner in Buyers at 00:16:12 UTC with the one-cent filter, Side view and Shared funders](docs/replay.png)

### Why the film and screenshot show different scans

| Shared funders at 00:16:12 UTC | Wallets checked | Partial checks |
| --- | ---: | ---: |
| [Holdings in the film](https://pseudoscan.xyz/?replay=ARpfgfwwRRALpacJqNfZATQtSDrxR8FiaeCHCJaqkfHm&at=1797120972&view=holdings) · largest estimated open positions | 100 | 95 |
| Buyers in the screenshot · qualifying spend of at least 1¢ per buy, including sellers | 47 | 37 |

Partial checks mean some history or receipts were capped or unavailable. Three holders in the film received SOL in [one 18-recipient batch](https://solscan.io/tx/2djnRaEG3YiBSwEAYvndDHb9YNbd9EhtB2hQgqmQHkSUwK6FX4Cjy9C7at9qaVyD9Y8x8ANBPaWPcneBLB3nYtNw) on November 14, about a month before launch. This establishes a common payment. It leaves ownership and any connection to the withdrawals unresolved.

**Holdings** starts every wallet at zero, nets loaded buys and sells each second and floors the result at zero. Opening balances, transfers and missing swaps can change the ranking. **Activity** sizes dots by USD traded in the last 60 seconds.

**Copy link** saves the mint, UTC second, view, Buyers threshold, isolated group and selected wallet when applicable. Choose **Side** and run **Shared funders** again after opening a link. Replay loads a rolling 30-day window with page limits. Check the displayed time. If the requested second is missing, Replay opens at peak volume. **Load earlier** can extend partial history while trades remain available.

## Check a launch signer

Open [DXPC in FindMyRugger](https://pseudoscan.xyz/token/GASvKaSGZGN6xowNC9bxUu1mfPHcwnLsNgoNR1uaD9Qr). Compare the [launch signer](https://solscan.io/tx/64B1ZHgh8We2r81Q7zaPc7NdpXnvi8WS7roMa1sunda7GDcduXyeV8J3gLHK95C91uLBcLMaTz1YsRotJbBetBvP) with the ranked addresses. On December 15, 2026 at 21:18 UTC, the top ten held 99.85% of supply. The largest address held 99.28% and matched [Raydium’s V4 pool authority](https://github.com/raydium-io/raydium-ui/blob/master/src/utils/pools.ts). The signer was absent from that top ten. Liquidity ownership, lock status and smaller positions remain open questions.

Data by [Coingecko API](https://www.coingecko.com/en/api). The live ranking can change.

![PSEUDO token investigation with launch evidence and holder concentration](docs/investigation.png)

## Run locally

Use Node.js 22 or newer, npm and a WebGL 2 browser for 3D. Install dependencies and create the local configuration from the repository root.

```sh
npm ci
cp -n .env.example .env
```

Edit `.env` using the [example](.env.example). Keep credentials on the server. Leave optional values empty to omit them.

| Variable | Use |
| --- | --- |
| `COINGECKO_API_KEY` | Pro API key with access to the relevant onchain endpoints. Required for market context and Replay. |
| `SOLANA_RPC_URL` | Mainnet RPC. Defaults to the public endpoint, which can throttle scans. Funding needs Helius history access with `getTransfersByAddress` and `getTransactionsForAddress`. |
| `ARKHAM_API_KEY` | Optional fallback for account labels. Export it in the development process if needed. |
| `PORT` | Production HTTP port, default 8080. |

```sh
npm run dev -- --host 127.0.0.1
```

Open [127.0.0.1:5173](http://127.0.0.1:5173/). Paste a wallet or transaction signature into **Explore**, two addresses into **Find a link**, or a mint into **FindMyRugger** or **Replay**. Restart the server after changing credentials.

The investigation tools work without sign-in. [Optional Solana sign-in](docs/access.md) uses a signed message. Payment receipt checks run only in tests. The app requests no payment.

### Verify and serve the production build

```sh
npm run check
node --env-file=.env server/start.js
```

Open [127.0.0.1:8080](http://127.0.0.1:8080/) or check [server health](http://127.0.0.1:8080/api/health). A healthy server can still have limited upstream coverage.

On Railway, set credentials as service variables, build with `npm ci && npm run build` and start with `npm start`. The Node server serves `dist/` and `/api/` on the assigned port. Hosted mode disables browser RPC overrides.

## How Coingecko API is used

- **Replay** discovers eligible pools and pages through indexed swaps. The mint’s side determines buy or sell. Timestamps, USD values, token amounts and sender addresses drive the timeline, penny filter and position estimates.
- **Reports** compare up to ten ranked holders with launch signers by exact public key. Wallet PnL spans Solana tokens.
- **Wallet graphs** use batched token quotes and decimals to value sampled transfers at current prices. Historical values can differ.
- The Node API caches market responses in memory for up to five minutes.

## How Solana is used

PSEUDO decodes SOL and SPL transfers, checks transaction signers and reads launch instructions for Pump.fun, Raydium LaunchLab and Meteora DBC. A mint creation receipt can establish authority roles when creator verification is unavailable. The [Actions manifest](https://pseudoscan.xyz/actions.json) maps report URLs to read-only cards for compatible clients.

[Two checked-in launch records](server/creators.js) supply previously verified receipt metadata, including DXPC. New mints use bounded history searches. Check the linked transaction or provide the original launch signature when prompted.

**Shared funders** checks up to 100 wallets for signed, direct payments of at least 0.001 SOL before each wallet’s first loaded buy. It samples up to 40 incoming transfers per wallet and verifies up to 120 receipts. **Trace funding** in a launch report checks pre-launch payments and samples up to eight other recipients. Transaction tracing distinguishes recorded recipients from possible onward transfers.

## Long Tail · Analytics, Data & Media

Since December 1, 2026, the [Long Tail](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data/) build has added two investigations to the original wallet explorer. **Replay** reconstructs a market second by second with buyer filters, estimated positions and shared funding receipts. **FindMyRugger** compares signed launch evidence with current holder concentration in a shareable report. Both lead back to individual Solana transactions.

## Donate

If you found this to be useful, consider donating by sending magic internet monies to:

```text
sol: 8qjvgQJL4jkqL3fWrREc95t1aHQengJsjh2UjQ7QpjX2
evm: 0xa2c0abd1a1fcb5aee12f80651ae7f646371a66ed
```

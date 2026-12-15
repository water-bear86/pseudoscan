# PSEUDO · Is Anon Anonymous?

[Open PSEUDO](https://pseudoscan.xyz/) · [Try an investigation](https://pseudoscan.xyz/token/GASvKaSGZGN6xowNC9bxUu1mfPHcwnLsNgoNR1uaD9Qr) · [Watch trades in 3D](https://pseudoscan.xyz/?replay=GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump)

PSEUDO checks a Solana token’s largest holders against the wallet that signed its launch. Follow funding payments, inspect the receipts and replay buys and sells in a 3D graph. The hosted app is read-only and works without a wallet connection.

Data by [Coingecko API](https://www.coingecko.com/en/api).

## Try a claim

**One address holds almost the entire supply. Is it the developer?**

1. Open [DXPC](https://pseudoscan.xyz/token/GASvKaSGZGN6xowNC9bxUu1mfPHcwnLsNgoNR1uaD9Qr) in **FindMyRugger**. Compare the [launch signer](https://solscan.io/tx/64B1ZHgh8We2r81Q7zaPc7NdpXnvi8WS7roMa1sunda7GDcduXyeV8J3gLHK95C91uLBcLMaTz1YsRotJbBetBvP) with the top holder addresses.
2. In the screenshot from December 15, 2026 at 05:32 UTC, the top ten held 99.85% in total. The largest address held 99.28% and matched [Raydium’s V4 pool authority](https://github.com/raydium-io/raydium-ui/blob/master/src/utils/pools.ts). The signer was absent from that top ten. This leaves liquidity ownership, lock status and smaller positions open. The live report can change.
3. Open [Chill House](https://pseudoscan.xyz/token/GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump) to compare the signed creator with the current platform profile. Choose **Trace funding** to inspect a payment and the search coverage. **Explore wallet** opens the graph.

![PSEUDO token investigation with launch evidence and holder concentration](docs/investigation.png)

In [Replay](https://pseudoscan.xyz/?replay=GkyPYa7NnCFbduLknCfBfP7p8564X1VZhwZYJ6CZpump), **Holdings** shows up to 100 wallets with the largest estimated open positions at the selected second. Dots grow with token amounts. Select a wallet to pin it, then scrub or switch to **Activity** to size dots by USD traded in the last 60 seconds. Wallets stay in place. Colour shows the latest buy or sell, and bright dots mark trades this second. Isolate a group to rank only its members. Open a wallet or trace a swap from its trade list.

Replay estimates positions from the loaded pools. Every wallet starts at zero. Each second adds purchases and subtracts sales, with a floor of zero. Opening balances, transfers and missing swaps can change the actual rankings. Loading earlier trades can revise the estimates. **Copy link** shares the second, view, group and selected wallet within the available history.

![PSEUDO 3D Replay in Activity view showing the timeline and swap details](docs/replay.png)

## Run locally

Use Node.js 22 or newer, npm and a WebGL 2 browser for 3D. From the repository root, install the locked dependencies and create a local configuration on first run.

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

Open [localhost:5173](http://127.0.0.1:5173/). Paste a wallet or transaction signature into **Trace funds**, two addresses into **Find a link**, or a mint into **FindMyRugger** or **Replay**. Use `/token/<mint>` for reports and `/?replay=<mint>` for trades. Restart the server after changing credentials.

### Verify and serve the production build

```sh
npm run check
node --env-file=.env server/start.js
```

Open [localhost:8080](http://127.0.0.1:8080/) or check [server health](http://127.0.0.1:8080/api/health). A healthy server can still have limited upstream coverage.

[The live app](https://pseudoscan.xyz/) runs on Railway. For that setup, supply credentials as service variables, install dependencies with `npm ci`, build with `npm run build` and run `npm start`. The Node server serves both `dist/` and `/api/` on the assigned port. Hosted mode disables browser RPC overrides. Production Action links point to `https://pseudoscan.xyz`.

## How Coingecko API is used

- **Reports** combine token information, market data and up to ten ranked holders. Exact public keys connect these records to the launch. PnL covers a wallet’s Solana activity across tokens. It cannot establish profit on this launch.
- **Wallet graphs** batch token quotes and decimals to estimate the value of sampled transfers at current prices. Missing prices or precision leave gaps. Historical settlement values can differ.
- **Replay** discovers eligible pools and pages through indexed swaps within a rolling 30-day window. An active market can exceed the page budget. Earlier trades, unsupported pools and swaps missing usable data can be absent.
- The Node API caches market responses in memory for up to five minutes. A shared report opens a fresh lookup subject to that cache.

## How Solana is used

PSEUDO decodes SOL and SPL transfers, checks transaction signers and reads launch instructions for Pump.fun, Raydium LaunchLab and Meteora DBC. A mint creation receipt can establish authority roles when creator verification is unavailable. The [Actions manifest](https://pseudoscan.xyz/actions.json) maps report URLs to read-only cards for compatible clients.

[Two checked-in launch records](server/creators.js) supply previously verified receipt metadata for DXPC and Chill House. Their market data comes from Coingecko. New mints use bounded history searches. A missing result can reflect the search window. Check the linked transaction or provide the original launch signature when prompted.

Funding verifies direct SOL payments of at least 0.001 SOL before launch and samples up to eight other recipients of the same source. Shared funding can come from a payout service. Neither a shared source nor a signature proves wrongdoing or common ownership. Transaction tracing distinguishes recorded recipients from possible onward transfers.

## Long Tail · Analytics, Data & Media

The [Long Tail](https://superteam.fun/earn/listing/long-tail-analytics-data-and-media-with-coingecko-data/) work since December 1, 2026 extends the original wallet graph with a separate launch investigation. It combines receipt verification, ranked holder comparisons, funding checks and shareable reports. The same build brings market data into the graph and connects 3D trade replay to wallet and transaction searches.

## Donate

If you found this to be useful, consider donating by sending magic internet monies to:

```text
sol: 8qjvgQJL4jkqL3fWrREc95t1aHQengJsjh2UjQ7QpjX2
evm: 0xa2c0abd1a1fcb5aee12f80651ae7f646371a66ed
```

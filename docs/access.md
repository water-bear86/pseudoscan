# Optional Pseudo sign-in

Every investigation works as a guest. Signing in identifies a Solana address for this browser session. It does not show who owns the address, change search limits or connect the wallet to addresses on the graph.

## Wallet flow

1. Choose **Sign in** and a Solana Wallet Standard wallet. Pseudo asks the wallet to connect only after that click.
2. The API issues a five-minute, single-use Sign In With Solana challenge for the selected address, browser and origin. Hosted sign-in uses `https://pseudoscan.xyz`. For local testing, run `npm run dev` on HTTP localhost or 127.0.0.1. Production builds and Vite preview enforce the hosted origin.
3. Wallets with `solana:signIn` receive the challenge. Wallets without it can use `solana:signMessage` for the same bytes. Declining a request ends the attempt. Pseudo never requests a transaction.
4. The server checks the exact message, key and signature with `@solana/wallet-standard-util`. A successful verification rotates the session. Open the account button and choose **Sign out** to revoke it. Wallet extension permissions are managed separately in the wallet.

Sessions use opaque HttpOnly, SameSite=Strict cookies with Secure and the `__Host-` prefix in production. They expire after eight hours at most. In-memory storage is bounded to 1,024 challenges and 4,096 sessions in **one process**. A deploy, restart or capacity eviction can sign users out. Use shared storage with atomic single-use challenges before adding replicas.

## Judge access

The server process accepts `PSEUDO_JUDGE_CODE_HASHES`, a comma-separated list of SHA-256 digests encoded as hex. Hash the UTF-8 text of each high-entropy code without whitespace at either end. Keep raw codes private and outside the repository and browser build. Set the variable in the server environment before startup. The field stays hidden when no valid digests are configured.

Choose **Sign in → Have a judge code?**, paste one code and choose **Apply**. A judge session requires no wallet. Codes are reusable. Remove their digests and restart to retire them. Guests, judges and signed-in wallets have the same free access and search limits.

## Payment work is staged

Only tests import `server/payments.js`. It compares a hypothetical trusted order with a parsed receipt for a single direct SOL transfer and a unique memo. There is no price, configured recipient, payment endpoint, transaction request, credit balance or paid tier. A receipt match alone grants nothing.

Any future checkout requires a separate decision on pricing, server-issued orders, a trusted finalized mainnet lookup and persistent, atomic redemption of each order and signature. Run `npm run check` for sign-in, guest access, disabled checkout routes and synthetic receipt tests.

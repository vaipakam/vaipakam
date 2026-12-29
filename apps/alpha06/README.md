# Alpha06

Start on Home to lend, borrow or rent. Browse Markets and Orders across Base Sepolia, Arbitrum Sepolia and BNB Smart Chain Testnet. Filters narrow discovery. Opening a market selects one deployment for the entire review. A wallet switch is only needed for connected actions. A network change reloads the app and discards drafts. Private offers remain on Base Sepolia. The language picker covers navigation and introductory labels. Review details and risk warnings use English.

Use #/markets/nft to lend or borrow mUSDC against a supported NFT or #/markets/rent to offer or request a rental. Orders have fixed quantities. In Portfolio, keep the collection and token number for vault lookup after cancellation or claim. Open Withdraw an NFT from your vault to check availability and release delayed payouts. Test contracts can differ across networks. Never combine balances across chains.

 Portfolio reads position tokens directly from the wallet provider and checks current ownership before loan actions.

After a successful Base Sepolia protocol transaction, Alpha06 refreshes current positions and the bell through the connected wallet provider. Position and balance reads retry a lagging provider before rejecting a snapshot older than the confirmed block. My activity shows up to 12 recent protocol receipts per wallet in tab memory for up to 30 minutes, reconciled against loaded history by transaction hash. Reloading the page clears that temporary list. Approvals are separate token operations. Counterparty and keeper history depends on indexing. Open On-chain positions to check current holdings while waiting. The first history batch refreshes every 45–50 seconds while visible. Loading older activity pauses automatic history refresh until you select Refresh.

Use Node 24 and the workspace pnpm version. From the repository root run `pnpm install --frozen-lockfile`. In this directory run `pnpm dev` for development, `pnpm test` for checks, or `pnpm build && pnpm start` to serve the build on PORT (default 3000). Both servers provide /api/market. Static hosting alone is insufficient.

The feed reads the public indexer, coalesces simultaneous requests and caches a completed scan for 30 seconds per process. It follows up to 20 pages of active orders and rejects incomplete scans. History covers the most recent page of up to 200 network loans. The fetched time does not establish chain freshness. No wallet credentials or private RPC are required. Wallet reads and simulations use the injected provider on chain 84532. Use test tokens only.

Supported markets are pairs of three 18-decimal deployment mocks and the configured wrapped asset. Rates and amounts are indicative posted terms. The order book excludes signed orders. Select a date and connect to see estimated Auto-lend funds separately from cumulative direct amounts. Direct acceptance supports unfilled, plain fixed-rate orders. New one-time orders expire in seven days and support pro-rata interest and partial repayments. When enabled, partial matching defaults to a minimum of one quarter of the amount rounded up or the protocol minimum, whichever is larger. Each match opens a separate loan. Claims credit the vault. Portfolio shows available vault funds beside wallet balances and supports separate withdrawals and release of queued payments to the connected account. Destination changes, emergency exits, NFTs, sale orders and liquidation operations are outside this release.

Use Best match in a market to compare individual pro-rata orders with partial repayment. The duration filter is a minimum for borrowers and a maximum for lenders. A direct take uses the displayed direct size and actual term. A borrower request can close at its minimum. For matched orders the lender sets a minimum APR and the borrower sets a maximum. One-time terms start at funding, so the due date can move. Use a dated Auto-lend rule for a firm cutoff on scheduled maturity. Eligibility is checked at review.

Portfolio reads active positions and shows gross holder interest, current borrowing costs above principal, deadlines and risk. Alerts link to position actions. Browser notifications are opt-in per wallet and require a visible, connected tab. The bell counts outstanding checks from current wallet positions. Review them under Activity → Needs attention. Reading an item never clears it. The browser stores only the optional notification setting and delivery deduplication for alerts. Activity → My activity loads supported linked events on demand from the existing wallet index and groups them by receipt. A skipped payment in history does not establish a current problem. Pending and blocked payments come from the current protocol payment plan. Network time and oracle availability matter. The early warning at 1.2 is a UI threshold.

Portfolio → Auto-lend lets the connected lender manage fixed APR floors, shared funding, rule cancellation and optional reinvestment. Dated rules have a UTC maturity cutoff and default to reinvestment off. No end date requires an explicit maximum per loan and consent to ongoing matching and reinvestment. Both modes support smaller fills down to the chosen minimum and allow pro-rata requests with partial repayment. Borrowers can search any term but each loan has a fixed term from funding. Pauses, grace and defaults can delay return. Reinvestment lets runners recommit eligible payments across the shared asset balance. The browser does not run the keeper. Price-guarded fills require checkpoints for both assets in each of the two preceding UTC hours. A runner must submit eligible matches and returns. Never add operator credentials to the browser.

### Wallet connection

Alpha06 uses the ConnectKit picker and wagmi connectors from apps/app, configured for the supported test networks. Select a wallet once. This tab remembers the connector and public address. Reloading checks that the wallet still authorizes the same account. The wallet controls session expiry. Disconnect before leaving a shared device. Clearing site data removes the choice. Refreshing discards transaction reviews. The official Safe app can load the custom app manifest and connect its host account automatically. After disconnecting, select Connect wallet to rejoin. Allow site storage in the frame to load the wallet tools. The selected provider handles protocol reads and signature requests. Switching the account, connector or chain clears open reviews. Select the connected address to disconnect.

To enable WalletConnect QR codes and mobile links, set the public build variable `VITE_WALLETCONNECT_PROJECT_ID` in the Alpha06 Workers Builds environment or a local `.env.local`. Allow the deployment origin (including `https://alpha06.vaipakam.com`) in the WalletConnect project and rebuild. A Worker runtime binding alone does not configure the browser bundle. Without an ID the picker explains the limitation and still offers available extensions and Coinbase Wallet. Safe is available inside the official Safe app frame.

### Cloudflare Workers Builds

Use the existing Worker named `vaipakam-alpha06` with root `apps/alpha06`, Node 24 and the workspace pnpm version. Leave the dashboard build command empty. Wrangler runs the build from `wrangler.jsonc`. Use `pnpm exec wrangler deploy` on main and `pnpm exec wrangler versions upload` for previews. Run `pnpm exec wrangler deploy --dry-run` locally to check packaging. No wallet, RPC or keeper secrets belong on this Worker.

Static assets come from dist. The Worker serves GET /api/market from the public indexer and reuses completed snapshots for 30 seconds per isolate. Check the home page and that the endpoint returns JSON with offers, loans and time after deployment.

Market depth groups compatible full orders by APR, with direct amounts and individual terms available on expansion. Choose the next Sunday, next 15th, next month-end, or a quarter-end within 365 days. Dates that coincide appear once. Any other day in that window is available in the calendar. Dates use UTC and assume funding today. A posted order fixes duration from funding, so later fills can mature later. Auto-lend sets an actual agreed maturity cutoff and supports shorter loans. Late payments can still delay returns.

For borrowers with a selected date, the public indexer's /market/lend-book termDays view shows indicative Auto-lend capacity separately. An owner's shared lending balance is allocated only once for the requested term. This view can include your own funds. Price checks, funding changes, collateral rules and matching conditions can prevent a fill. The order ticket still checks individual orders on chain.

## Managing a loan

In Portfolio, select Manage borrowing. Active token loans support wallet payments, vault payments when eligible, and collateral deposits. Interest-only payments use a wallet ceiling and leave principal unchanged. A vault repayment has no on-chain debit ceiling. The estimate can change until mining. The holder delay applies to vault repayments. The health estimate scales the latest factor with pledged collateral at unchanged prices.

Lending earnings reads the connected account’s current loan and unlent balances through its provider. Loading history sends the address to the public indexer for a 30-day statement and up to 200 wallet events. Gross interest includes held amounts and excludes principal. Reinvestment activity counts money returned to Auto-lend separately. It does not guarantee a later match.

## Portfolio automation

Use Automate on an active borrowing. Record the borrowing number to find leftover reserves after settlement. Funding requires wallet tokens and an exact approval. Release returns funds to the vault. Payment and collateral rules replace the whole instruction set for every loan in the borrowing. A collateral reserve does not improve health until applied. A short payment reserve can leave debt unpaid.

Renewal requires both sides to opt in. Lenders set limits per loan. Borrowers set shared limits including a per-renewal fee cap, separate from interest. Renewal can use free vault funds. Disable full repayment before consenting to renewal. A protected account may delay changes. A successful transaction confirms the submitted change, not future execution. Keep checking deadlines and health manually. Settings and group membership are rechecked before submission and can still change before mining.

### Advanced Portfolio controls on Base Sepolia

Borrowers can open **Convert or refinance** on an active loan. Full conversion uses the registered mock adapter, subject to the holder delay, pricing and protocol checks. Collateral sales have a capped input. Vault sales require enough proceeds for full repayment.

For refinancing, set the rate and final date limits, post a fixed single-fill request, then authorize any payoff shortfall. Keep funds available until filled. Share the request number with a lender who can use **Fund a refinance request**. Check token approvals after settlement, including Permit2 shared with other applications.

Under **Account protection**, use a separate wallet to sign a short-lived backup proof. Verify the full address before requesting registration. Protection and lost-wallet claims are separate settings. Permanent recovery locks the original account. The recovery inventory here covers mUSDC, mWETH, WETH and tLIQ.

For ten minutes after posting, canceling or accepting an order in this tab, the connected wallet rechecks the affected order on Base Sepolia. The order book replaces the indexed row by ID, so a stale copy cannot double the displayed liquidity. If verification fails, the affected order is hidden. Repayments and claims can update the status of an already indexed loan. The app leaves original amounts, historical rates, new loan history and shared Auto-lend capacity to their existing sources. Another wallet sees shared updates after indexing. No wallet data is written to the public market cache.

### Combined direct offers

Connect and enter the desired principal in Borrow → Best match. The estimate compares exact single orders and combinations of two or three among the first 80 eligible orders sorted by APR. It minimises estimated full-term interest plus opening fees, preferring fewer loans on ties. It respects total collateral and per-loan term and APR limits. Direct routes exclude shared Auto-lend estimates. Choose all-or-nothing for one strict batch after individual signatures, or review separately. Earlier separate transactions stand if a later offer becomes unavailable.

Check recent orders reads up to eight active slots for this pair and rechecks up to four recent indexed orders from the wallet RPC for one minute. Removals can reorder these slots. The result supplements the index and may miss new orders. Active borrowing totals cover all loans of this wallet in the pair.

### Instant Auto-lend

On an eligible pair, open a funded rule under Auto-lend and choose Instant lending settings. Enabling borrower fills requires a separate transaction and activation delay. Rules with renewal or takeover permissions must be managed in their original client. Ordinary matching stays available independently.

In Borrow → Best match enter a date, amount, collateral and maximum APR. Check instant rate searches the first 256 funded balances and up to 48 compatible rules by floor. One consenting rule must cover the full amount. The reviewed rate becomes the ceiling and the entire collateral entry is pledged. Available vault funds are used before wallet funds. A token approval can remain after a failed transaction. A posted request or a direct route requires a separate choice.

See [regression suites and the Anvil rehearsal](TESTING.md).

### Market access

Connect a wallet and open Portfolio → Account protection → Market access. The panel reads the effective tier, saved tier, enforcement switch and Strict mode on the selected network. Raising the tier and turning off Strict mode can have waiting periods. Refresh after the displayed time to verify activation. Review each change separately. Use the token-pair scan or enter the collection and token number for a supported NFT to revoke high-risk consent. These checks cover supported markets only. Grant individual permissions in the market review.

## Creating an order

Open Settings for help, language, appearance and connected wallet controls. The network filter saves your choices on this device. Use Create order in Markets or Orders, choose a network and compare opposite orders or set your own rate. A new pair needs two supported assets and can start without an existing order. Matching is never guaranteed. For NFT orders check the exact collection, token number and quantity. Cash-side orders reserve funds before a match.

### Asset integrity

Use chain and contract identity for discovery. Do not accept pasted token names, metadata or logos as proof. Unsupported assets stay out of the order picker. Check the contract on the chosen network and assess liquidity independently. Neither listing nor posted rates establish fair value.

Any future screening service should run behind a server cache keyed by chain and contract, without sending wallet identities or contact lists. Review contract privileges, transfer restrictions, liquidity changes, holder concentration and price history. Show the source and age of observations. Missing or stale coverage means unknown risk. A favourable report must never silently add a contract to the supported set.

### Token risks in Alpha06

The market shows separate evidence for ERC-20 identity, transfer and resale restrictions and market listings. Wallet tier, Strict mode and pair consent remain protocol permissions. A user cannot clear a token refusal by raising a tier. These app checks do not change the contracts or stop existing orders, other clients or automated fills.

- The connected wallet reads deployed code and decimals before new exposure. Missing code, unreadable checks, unexpected units or a changed recorded fingerprint stop the action. Four Base Sepolia addresses have recorded code hashes. Other configured test contracts show when no fingerprint exists. A proxy implementation or mutable state can change without a bytecode change. Review fresh deployments and update fingerprints by chain and address.
- The same-origin GET /api/token-check?network=84532 endpoint uses fixed deployment addresses for the requested test network. It queries a token-risk feed and a market directory separately and caches browsing results for up to five minutes. Reviews and signing checks bypass the cache and skip listing lookups. No wallet address, order or user-entered token is forwarded. Reports may be missing on testnets. Match listings only by chain and exact contract.
- Impersonation, blocked selling and incompatible fees can block new exposure. Owner balance controls, minting, upgradeability and pause controls are examples of warnings. Missing data stays unknown. Existing configured test tokens may proceed with incomplete external reports. An observed refusal survives incomplete refreshes in the current document. Review the screening policy, provider terms, rate limits and coverage before enabling any production assets.
- This does not assess NFT authenticity or detect all price manipulation. Independently check liquidation depth and collateral value. Claims, withdrawals, repayments, cancellations and disabling automation do not depend on these services.

## Preview a populated market on your computer

Keep this branch disposable. Bring the latest application commits into this branch only.
Never merge the preview into the application branch. Compare the application source with
`git diff origin/alpha06/order-amounts HEAD -- src public` from this directory.
The local build adapts wallet discovery, network and market data for the disposable node.

Use Linux, macOS or VS Code in WSL with Node 24, the repository pnpm version and Foundry
1.10.1 (both forge and anvil). If necessary, run `foundryup --install v1.10.1` first.
Check `anvil --version` and `forge --version`. In a trusted checkout, run from the repository root.

```sh
git submodule update --init --recursive
pnpm install --frozen-lockfile
cd apps/alpha06
pnpm preview:anvil
```

Leave ports 8545 and 4317 free. The command starts and owns both processes. It refuses
an existing node. The first build can take several minutes and Forge may need to download
Solidity 0.8.29. Wait for the verification message, then open http://127.0.0.1:4317/.
Choose mUSDC / mWETH, open Orders for 15 lending offers and 15 borrowing requests, or
follow Auto-lend rules for 10 rules funded by five lenders sharing 2,500 mock mUSDC in total.
Choose **Connect wallet** and **Anvil · Account 7** for a disposable account with both assets. The app asks before signing.

The fixture runs at http://127.0.0.1:8545, starts on 31337 and uses 84532 locally to
exercise the Base Sepolia configuration. Keep the RPC private. Never forward either
port, import Anvil keys into a real wallet or change your Base Sepolia RPC. Use the
preview tab alone for local transactions. The small local feed covers the seeded
pair and lending balances. It does not simulate a hosted indexer, keeper or history.
Time advances during setup. The preview uses the local chain clock.

### Restart and resume

Run these commands in `apps/alpha06` on the disposable branch. Stop the previous
preview with Ctrl+C first. Every launch builds the website from the current checkout.

| Command | Starting market |
| --- | --- |
| `pnpm preview:anvil` | Clean seeded snapshot. Automatically builds it on first use or when missing, incompatible or damaged. |
| `pnpm preview:anvil --resume` | Last saved wallet transaction on a matching deployment. Stops with an explanation if unavailable. |
| `pnpm preview:anvil --fresh` | Redeploy and seed a new baseline, even if the old one works. Existing sessions become incompatible. |

The local wallet saves one session after each submitted Anvil transaction, including approvals.
Wait for **Session saved** in the terminal before stopping. Opening the clean market preserves
your previous session until you transact. A new transaction replaces that session.
Direct RPC changes, browser preferences, drafts and unsubmitted actions are outside this guarantee.
Use `--check` with any mode to verify startup and exit.

The two files in `~/.cache/vaipakam/alpha06/` are private local test data. Keep them out of Git.
They contain the current contract state, deployment addresses and chain clock. Old blocks,
receipts and historical event queries are unavailable after a reload. Dates follow the saved
chain time, so time away does not consume the remaining term. The local feed covers open
orders and lending balances. An existing loan remains on the chain even if the hosted
Portfolio index is unavailable.

Changes to the contract sources, fixture scripts, compiler configuration, Foundry builds,
workspace lockfile, terms or seed script invalidate the baseline. For a change to seeding
logic in a shared frontend helper, use `--fresh`. Styling and layout changes reuse the cache.
The regular `pnpm dev` continues to use public testnets.

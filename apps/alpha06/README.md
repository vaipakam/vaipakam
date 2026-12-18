# Alpha06

A standalone Base Sepolia interface for fixed-rate ERC-20 orders. Start with Markets, compare posted orders by pair, then review a new order or an existing one in a browser wallet. Portfolio reads position tokens directly from the wallet provider and checks current ownership before loan actions.

Use Node 24 and the workspace pnpm version. From the repository root run `pnpm install --frozen-lockfile`. In this directory run `pnpm dev` for development, `pnpm test` for checks, or `pnpm build && pnpm start` to serve the build on PORT (default 3000). Both servers provide /api/market. Static hosting alone is insufficient.

The feed reads the public indexer, coalesces simultaneous requests and caches a completed scan for 30 seconds per process. It follows up to 20 pages of active orders and rejects incomplete scans. History covers the most recent page of up to 200 network loans. The fetched time does not establish chain freshness. No wallet credentials or private RPC are required. Wallet reads and simulations use the injected provider on chain 84532. Use test tokens only.

Supported markets are permutations of three 18-decimal deployment mocks. Rates and amounts are indicative posted terms. No signed or shared Auto-lend balances are added. Direct acceptance supports unfilled, plain fixed-rate orders. New orders are single-fill, expire in seven days, and allow pro-rata and partial repayments. Claims credit the vault. Portfolio shows available vault funds beside wallet balances and supports separate withdrawals and release of queued payments to the connected account. Destination changes, emergency exits, refinancing, NFTs, sale orders, automation and liquidation operations are outside this release.

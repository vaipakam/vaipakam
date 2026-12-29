/**
 * `GET /` — self-describing index of the indexer's PUBLIC read API.
 *
 * Why: the root URL previously answered `404 Not found`, which is a
 * dead end for the growing class of programmatic consumers (AI
 * agents, aggregators, integrators) that discover the API via
 * vaipakam.com/llms.txt. A machine-readable endpoint catalog at the
 * root turns "scrape the dapp" into "call the supported interface"
 * — the same discoverability convention the llms.txt file follows.
 *
 * Static JSON only — no D1/RPC reads, so it can never add load or
 * leak state; long CDN cache since it changes only on deploy.
 * Documents ONLY the public keyless GET surface (the webhook and
 * signed-offer POST paths are deliberately absent — this is a
 * discovery page for readers, not a full spec).
 */

const API_INDEX = {
  service: 'vaipakam-indexer',
  description:
    'Public read-only JSON API for Vaipakam — non-custodial, vault-to-vault lending and borrowing at a fixed rate and term that the lender and borrower agree, with no pool and no middleman, plus NFT rental. Data is indexed from the on-chain Diamond contract. All endpoints are keyless GETs with open CORS.',
  docs: 'https://vaipakam.com/llms.txt',
  website: 'https://vaipakam.com/',
  // The connected app. `app.vaipakam.com` is bound and serving the
  // `vaipakam-app` Worker, so this now advertises the canonical host
  // rather than the legacy one. This catalog is consumed by automated
  // clients, which is why it was held back until the host actually
  // answered rather than flipped on the rename alone.
  app: 'https://app.vaipakam.com/',
  conventions: {
    chainParam:
      "Most endpoints accept ?chainId=<id> (e.g. 84532 for Base Sepolia); omitting it defaults to Base mainnet (8453). Amounts are decimal strings in the asset's smallest unit unless a field says otherwise.",
    replayEnvelope:
      "Every 200 JSON answer that reads one chain's records (the chainId routes below, and the /public/v1 routes) carries `ingest`: the requested chain's replay state, with the same fields as `replay` on /health/ingest plus `chainId`. While `ingest.replaying` is true the chain's rows are being rebuilt from the deploy block, so lists may be incomplete and statuses out of date; null means the indexer cannot say.",
  },
  // #3774 — the stable, documented subset for callers outside the
  // platform. The endpoints below serve the app and may change with it;
  // build on the feed instead.
  publicFeed: {
    path: '/public/v1',
    description:
      'A versioned subset of these reads for integrators: each answer is wrapped with the block the indexer had reached, where its figures come from and what they leave out. Rate-limited per IP (120 a minute). GET /public/v1 lists the routes.',
    docs: 'https://github.com/vaipakam/vaipakam/blob/main/docs/PublicDataFeed.md',
  },
  endpoints: [
    { method: 'GET', path: '/offers/stats', description: 'Open-offer counts and totals per chain.' },
    { method: 'GET', path: '/offers/active', description: 'The live offer book (paginated).' },
    { method: 'GET', path: '/offers/markets', description: 'Quotable (lending asset, collateral asset, tenor) markets with per-market aggregates.' },
    { method: 'GET', path: '/offers/recent', description: 'Recently created offers.' },
    { method: 'GET', path: '/offers/by-creator/{address}', description: 'Offers created by a wallet.' },
    { method: 'GET', path: '/offers/by-current-holder/{address}', description: 'Open offers whose position NFT a wallet currently holds.' },
    { method: 'GET', path: '/offers/kept-amounts/{address}', description: "Offer amounts kept for the holder of an offer's position token until they collect them: token, offer, asset and its kind, token id, amount and since when, newest first in pages (`nextBefore` is sent back as `before`). Read getOfferRefundHeld on the contract before collecting. Rate-limited per IP." },
    { method: 'GET', path: '/offers/{id}', description: 'One offer by id.' },
    { method: 'GET', path: '/terms/{address}', description: "One wallet's Terms of Service acceptances on one network (version, fingerprint, time, transaction), the network's versions in force with the minimum and the latest, and whether the wallet is current now. 503 with `standing.state: 'unknown'` when the record cannot be read: treat it as not current." },
    { method: 'GET', path: '/signed-offers', description: "One (pair, tenor) market's active gasless signed-offer book. `awaitingReplay` counts the market's orders whose fills and cancels a reorg rebuild is re-reading from the chain: left out of the shared book until it has, and listed with `replayPending: true` in a signer-scoped read so the maker can still cancel them." },
    { method: 'GET', path: '/loans/stats', description: 'Loan counts by status.' },
    { method: 'GET', path: '/loans/due-on', description: 'Open loans of a pair due on one UTC date (#3822): count and total outstanding, by the stated due date. Query: chainId, lendingAsset, collateralAsset, date=YYYY-MM-DD.' },
    { method: 'GET', path: '/loans/active', description: 'Active loans (paginated).' },
    { method: 'GET', path: '/loans/recent', description: 'Recently initiated loans.' },
    { method: 'GET', path: '/loans/timeseries', description: 'Historical loan-activity series.' },
    { method: 'GET', path: '/loans/rate-candles', description: 'Executed-rate OHLC series per market.' },
    { method: 'GET', path: '/loans/slot-history', description: "One Auto-lend slot on one pair (?owner=0x…&lendingAsset=0x…&collateralAsset=0x…&slot=0): its terms, the share of time the money behind it was out on loan, and the rates of comparable past loans. A figure that can't be read is stated as unavailable with its reason. Past loans, not a forecast. Rate-limited per IP." },
    { method: 'GET', path: '/rates/curve', description: "One lending asset's rate curve at 7, 30, 90, 180 and 365 days (?asset=0x…): the outside-source term average and the platform's own repaid loans as a weighted quartile band, side by side and labelled apart, with every setting the own figures were built under. Observed averages only, never advice, a forecast or an offer. Rate-limited per IP." },
    { method: 'GET', path: '/rates/curve/history', description: "One curve point's daily history (?asset=0x…&days=30&range=90d), both halves. Rate-limited per IP." },
    { method: 'GET', path: '/loans/by-lender/{address}', description: 'Loans where a wallet holds the lender position.' },
    { method: 'GET', path: '/loans/by-borrower/{address}', description: 'Loans where a wallet holds the borrower position.' },
    { method: 'GET', path: '/loans/by-current-holder/{address}', description: 'Loans where a wallet currently holds either position.' },
    { method: 'GET', path: '/loans/by-participant', description: "A wallet's historical loan participation, all statuses (?wallet=…)." },
    { method: 'GET', path: '/loans/{id}', description: 'One loan by id.' },
    { method: 'GET', path: '/activity', description: 'Recent protocol activity feed. With pending=1, also the events above the chain\'s safe block, marked not final. With wallet=, one wallet\'s whole history: the events on its loans and the events that name it.' },
    { method: 'GET', path: '/claimables/{address}', description: 'Claimable payouts for a wallet.' },
    {
      method: 'GET',
      path: '/vaults/{chainId}/{owner}/unrecognised',
      description:
        "Token arrivals in the owner's vault, read from the token contracts' own Transfer logs (ERC-20, ERC-721, ERC-1155) from the vault's creation block. One candidate per asset, kind and token id, with the first and last block seen; no name, symbol, metadata, sender or amount. Whether the protocol's records name a candidate is for the reader to decide. The first page reads a few more block ranges each call and states how far it has read (`scannedFromBlock`, `scannedToBlock`, `headBlock`, `complete`); the indexer keeps a vault current for 30 days after it was last asked about. Newest first, 200 per page (`truncated`, `nextCursor` → ?cursor=). 404 `no-vault` when the Diamond reports no vault for the owner; rate-limited per IP; never cached.",
    },
    { method: 'GET', path: '/claim-candidates/{address}', description: 'Claim-candidate hints for a wallet.' },
    {
      method: 'GET',
      path: '/repayment-record/{address}',
      description:
        "#3778 — a count of what one address did as a borrower or renter on this platform, from the platform's own events: loans held to the end and how each closed (repaid on time, after the due date, by a sale of collateral on the holder's own route, refinanced, liquidated, defaulted, or unclassified), loans open now, interest periods, interest paid per token, rentals, the first loan, and how many closed loans it opened versus took over. Not a score and not advice: no figure is combined, ranked or coloured. Each answer carries `version`, `asOf` (the block), `historyBegins`, the statements every view must show, and what it leaves out. `feesPaid.stated` is false until the events state each loan's fees.",
    },
    { method: 'GET', path: '/notifications/{address}', description: "A wallet's loan-update notification feed." },
    {
      method: 'GET',
      path: '/config/{chainId}',
      description:
        "Protocol display-config snapshot for a chain — current fee rates, discount tiers and thresholds, name-keyed under `values` (the positional `bundle` mirrors the contract getter). The published docs carry the protocol's compiled starting rates and do not follow a governance retune; these do. Check `updatedAt` (unix seconds) before treating a figure as current, and skip a response carrying `stale: true` — that row predates a governance change not yet re-read. Values are the RAW configured settings: an applied per-party fee discount is additionally capped at 5000 BPS (50%), so a `tierDiscountBps` above that ceiling is not what any user receives.",
    },
    {
      method: 'GET',
      path: '/assets/rankings',
      description:
        "Public market-cap rankings of tokens on one chain (?chainId= is REQUIRED and is the token's own chain, e.g. 1 or 8453 — not a Vaipakam deployment). `assets` lists each ranked token address once, with each source's `rank`, `name` and `symbol` kept apart under `ranks` (sources `cg` and `cp`; lists can disagree). `sources` states per source when the stored list was fetched (`listFetchedAt`, unix seconds, null if none) and the last run (`lastRun`: `fetchedAt`, `ok`, `rowCount`, `detail`), so a failed refresh is visible beside the older list it left in place. Ranks only, no trust verdict. Refreshed daily; cached one hour; a 503 means the rankings cannot be read.",
    },
    {
      method: 'GET',
      path: '/assets/pauses',
      description:
        "The per-asset pauses in force on one network (?chainId=), from the Diamond's own events: `pauses` are the standing ones, with each one's `asset`, its `ground` (1 `HostileTokenCode`: the token's own code takes, freezes or blocks vault holdings or breaks a close-out; 2 `WrongReading`: a reading the platform uses for the asset is shown wrong; 3 `PosingAsAnother`: the token presents another's name or symbol and is not that token's contract here), `pausedAt` (unix seconds), the transaction, and `notice`, the keccak-256 of the public notice in the pause log, or `noticeToFollow: true` while a pause placed without one waits for it. A pause placed again on a paused asset takes over the ground and notice and leaves `pausedAt`. `windows` lists the watcher's timed pauses still open: the `signal` (1 `PricesDisagree`: the asset's price sources disagree; 2 `WithdrawalsTooFast`: withdrawals in it run at the speed limit), the figures in `reason`, and `until`, when it ends by itself. `count` is the asset's pause count, which a lift names. `record` lists the newest pauses, attached notices, lifts and windows (a lift carries its own notice hash and the first pause's time). As of the indexer's last scanned block; the chain's `getAssetPause` is the live answer. A 503 means the record cannot be read.",
    },
    {
      method: 'GET',
      path: '/assets/issuer-powers',
      description:
        "What the keeper checked about each asset's issuer powers on one chain (?chainId= REQUIRED; optional &address= for one asset). Each entry in `assets` states its `kind`, when it was checked (`checkedAt`, unix seconds, and `blockNumber`), the checker version used (`checkerVersion`; compare `currentCheckerVersion`), whether the check `complete`d, and per `checks` row the `result`, its `evidence` and whether the answer is `known`. `notChecked` lists requested assets with no record. A record states what was checked and when; it is not a safety verdict. Cached one hour; a 503 means the store cannot be read.",
    },
    {
      method: 'GET',
      path: '/health/keeper',
      description:
        "Whether each automatic keeper pass is on for one network (?chainId= REQUIRED), as the keeper last reported it. `rows` lists one entry per reported pass: `pass` (its name in the permissionless-steps ledger), `armed` (`present` = on, `absent` = the keeper reported it off, `unknown`), `reportedAt` (unix seconds) and `build` (the keeper build, or null). A row not refreshed within max(15 minutes, 3 x the pass's own interval) reads `unknown`, never `present`; so does `standingInstructions` while one of its steps reports that it did not run (`/keeper/steps`). A pass with no row is not listed and is unknown, not off. `reportedAt` at the top is the newest row's, or null. Posture only: no keys, addresses or figures. Cached one minute; a 503 means the posture cannot be read.",
    },
    {
      method: 'GET',
      path: '/health/ingest',
      description:
        "Whether scheduled ingest is advancing: per chain, the last block the indexer reached (`lastBlock`), when (`scannedAt`, unix seconds) and `ageSeconds` (negative if the cursor's time is ahead of the indexer's clock — its freshness is then unknown), plus the deployment the chain's rows were indexed from (`deployment`: the Diamond, its `deployBlock`, `adoptedAt`, `resetPending` while a reset is claimed but not landed, with `resetKind` naming it: `diamond-change`, or `rebuild` when the reorg guard found a replaced block and the chain's chain-derived rows are being rebuilt, and `adoptedBlind` when a first pass recorded the Diamond with nothing reset) — null before the indexer has recorded one. A chain is listed from its cursor OR its deployment record: right after a Diamond-change reset it may have a deployment and no cursor yet, and is then stated with `lastBlock`, `scannedAt` and `ageSeconds` null rather than omitted. Plus the schema gate's state for this build (`current`, `pending` naming the unapplied migrations, or `unknown`), and `configured.chains`: the chains this deployment is configured to scan (a deployment and an RPC binding present; secret values are not resolved by this route, so a configured chain whose secret fails stays listed). Plus `replay` per chain (#3733): `replaying` (true while the chain's rows are being replayed from the deploy block after a deployment was adopted or a reorganised block forced a rebuild; null when unknown), `reason` (`deployment`, `rebuild` or null), `cursorBlock`, `safeHead` (the safe head the last pass read; null when it could not read one), `safeHeadObservedAt`, `lagBlocks` (`safeHead - cursorBlock`; null when unknown, never 0 for unknown) and `caughtUpWithinBlocks` (a replay ends once the lag is at most this). The cursor's age cannot show a replay. Facts only — what counts as stale is the caller's to judge. Never cached; a 503 means the state could not be read.",
    },
  ],
} as const;

export function handleApiIndex(req: Request): Response {
  const headers: HeadersInit = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'public, max-age=3600',
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  return new Response(JSON.stringify(API_INDEX, null, 2), { headers });
}

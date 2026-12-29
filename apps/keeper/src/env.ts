import { getDeployment, isClosedNetwork } from '@vaipakam/contracts/deployments';
import { resolveD1Binding } from '@vaipakam/lib/d1Maintenance';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { readSecrets, type SecretBinding } from '@vaipakam/lib/secretsStore';
import { parseProviderList, type ProviderList } from './providers';

/**
 * This Worker's deployed name, used as the label on a D1 refusal so an
 * operator reading the log knows which deployment refused (#2239). Kept in
 * step with `wrangler.jsonc`'s `name` by hand — a wrong label costs a moment
 * of confusion in a log line, which is why it is not worth a build step.
 */
export const WORKER_NAME = 'vaipakam-keeper';

/**
 * Typed env for the apps/keeper Worker.
 *
 * T-078 — the secrets (per-chain RPC URLs, the Telegram bot token,
 * the Push channel signer, the aggregator API keys, and the keeper
 * signing key) moved from per-Worker `wrangler secret put` strings
 * to the account-level Cloudflare Secrets Store
 * (`docs/DesignsAndPlans/SecretsStoreMigration.md`). A Secrets Store
 * binding is read **asynchronously** (`await binding.get()`), so
 * there are two env shapes:
 *
 *   - `WorkerEnv` — the RAW Cloudflare bindings the Worker handler
 *     receives. Store-backed fields are Secrets Store bindings; every
 *     other field arrives as a plain string. "Plain string" describes
 *     the DELIVERY, not the sensitivity: per-Worker `secret_text`
 *     bindings arrive that way too.
 *   - `Env` — the RESOLVED env passed to every downstream function:
 *     every field is a plain string, exactly as before T-078.
 *
 * `resolveEnv()` bridges them — called **once** per `scheduled` tick
 * at the Worker entry point (`index.ts`); all downstream code keeps
 * taking the plain `Env` and stays synchronous. This is the
 * "resolve at the boundary" containment pattern from
 * `SecretsStoreMigration.md` §6.
 *
 * Config that is NOT migrated to the Secrets Store (`FRONTEND_ORIGIN`,
 * `KEEPER_ENABLED`, `REWARD_*_ENABLED`, the `LIQ_*` /
 * `SPLIT_*` knobs) needs no `.get()` resolution and is
 * typed as a plain string either way.
 *
 * "Needs no resolution" is NOT the same as "is a plain var", and an earlier
 * version of this comment conflated them. `KEEPER_ENABLED` and the two
 * `REWARD_*_ENABLED` flags are per-Worker `secret_text` on the live
 * deployment — set with `wrangler secret put`, and their VALUES cannot be
 * read back from the API or dashboard. That unreadability is the whole
 * reason each gated pass reports how it resolved them (#1475). Do not move
 * them into a committed `vars` block on the strength of this paragraph;
 * the restore runbook explains why that changes the deployment semantics.
 *
 * Diamond addresses come from `@vaipakam/contracts/deployments`.
 */

/** A Cloudflare Secrets Store secret binding — read with `.get()`. */
export type { SecretBinding } from '@vaipakam/lib/secretsStore';

/** Type-only brand; no value of it exists at runtime. */
declare const KEEPER_PRIVATE: unique symbol;

/**
 * The keeper's PRIVATE database handle (`KEEPER_DB`, `vaipakam-keeper-db`) —
 * distinct in the type system from the shared `DB` (#2450).
 *
 * Every helper that reads or writes a keeper-private table takes this type,
 * so handing one the shared database is a compile error rather than a
 * `no such table` at runtime on whichever pass happens to reach it. The brand
 * is one-directional: a `KeeperD1` still satisfies a plain `D1Database`
 * parameter, so a shared-table helper given the private handle is caught by
 * the tests (whose shared harness has no keeper tables), not by the compiler.
 */
export type KeeperD1 = D1Database & { readonly [KEEPER_PRIVATE]: true };

/**
 * `DB` + the config knobs that arrive as plain strings — identical shape in
 * both `WorkerEnv` and `Env`, because none of them needs `.get()`
 * resolution. Kept in one place so the knob docs aren't duplicated across
 * the two env interfaces.
 *
 * Not all of these are non-secret: `KEEPER_ENABLED` and the
 * `REWARD_*_ENABLED` flags are `secret_text` bindings on the live Worker.
 * They appear here because a `secret_text` binding is delivered as a
 * string, not because their values are public — see the module comment.
 */
interface BaseEnv {
  // Connected-app origin for deep-links inside push / Telegram
  // notifications (e.g. "View this loan" → `<FRONTEND_ORIGIN>/loans/{id}`).
  // OPTIONAL and there is no domain default: the consumers fall back to
  // the EMPTY string, so an unset value renders the alert with a bare
  // relative path rather than a wrong host. Set it to the connected app's
  // origin (`https://app.vaipakam.com`) on any deploy whose notifications
  // should be clickable. (This comment claimed a `defi.vaipakam.com`
  // default before #1854; no such default was ever implemented.)
  FRONTEND_ORIGIN?: string;

  // #1722 — the agent's origin (`https://…`), where the keeper posts its
  // Telegram alerts and reads and answers LOCK requests
  // (`agentClient.ts`). The agent alone holds the bot token and the chat
  // links. Unset (or with `KEEPER_AGENT_TOKEN` unset), no Telegram alert is
  // sent and the LOCK step reads no requests; each run says so.
  AGENT_ORIGIN?: string;

  // Whether Push alerts are offered. Only 'true' offers them; unset or
  // anything else, no Push alert is sent. The agent reads the same name.
  PUSH_ALERTS_OFFERED?: string;

  // The Push channel the alerts post as (#1456). A plain var, OPTIONAL:
  // unset or empty, the channel is the `PUSH_CHANNEL_PK` signer's own
  // address, as it always was. Set to another address, the signer posts as a
  // delegate of that channel, so rotating the key swaps the signer instead of
  // moving every send to a channel nobody subscribed to. Whether the
  // delegation exists is Push's record; a signer that is not a delegate shows
  // up as failed sends.
  PUSH_CHANNEL_ADDRESS?: string;

  // Phase 7a.4 — autonomous-keeper enable flag. When
  // `KEEPER_ENABLED == 'true'` AND `KEEPER_PRIVATE_KEY` is set, the
  // liquidator / matcher / liquidity-confidence passes arm their
  // on-chain submit paths.
  //
  // Bound as `secret_text` on the live Worker, NOT a plain var — an
  // earlier comment here said the opposite. That matters: a secret's
  // value cannot be read back from the API or dashboard, which is why
  // the pass gate has to REPORT its resolution (#1475). Set it with
  // `wrangler secret put`, not in `vars`.
  KEEPER_ENABLED?: string;

  // #2503 — this runner's name for the one-runner lease (`runnerLease.ts`).
  // A plain var: the Worker's is set in wrangler.jsonc, a machine's in its
  // env file (the install writes the host name). Unset declines every tick.
  KEEPER_RUNNER_ID?: string;

  // #925 — reward-budget remittance pass knobs. The `*_ENABLED` flags are
  // `secret_text` like KEEPER_ENABLED (so equally unreadable — see the
  // note above); the numeric tuning knobs below are plain vars.
  /** 'true' arms the reward-budget remit pass (in addition to KEEPER_ENABLED). */
  REWARD_REMIT_ENABLED?: string;
  /** #3100 — 'true' arms the remit-ack pass (in addition to KEEPER_ENABLED). Its own flag so a
   *  pre-deploy drain can stop new remits while the acks of the ones in flight still go out. */
  REWARD_REMIT_ACK_ENABLED?: string;
  /** recent-day window re-scanned for un-remitted budget each tick (default 45). */
  REWARD_REMIT_LOOKBACK_DAYS?: string;
  /** per-send VPFI ceiling in wei — perRemittanceCap + batch bound (default 50000e18, matches the on-chain lane default). */
  REWARD_REMIT_LANE_CAP?: string;
  /** #2960 — smallest part (wei) that may leave its day owing (default 1000e18; a completing part is exempt). */
  REWARD_REMIT_MIN_PART?: string;
  /** The most one budget remittance pays as its message fee, in the
   *  `REWARD_DAY_CLOSE_MAX_FEE_WEI` format (`src/messageFees.ts`). A plain var. */
  REWARD_REMIT_MAX_FEE_WEI?: string;
  /** The most one remittance acknowledgement pays as its message fee, in the
   *  `REWARD_DAY_CLOSE_MAX_FEE_WEI` format (`src/messageFees.ts`). A plain var. */
  REWARD_REMIT_ACK_MAX_FEE_WEI?: string;

  // #1222 M3 B2-d1 — mirror→Base commitment-report pass knobs.
  /** 'true' arms the commitment-report pass (in addition to KEEPER_ENABLED; the keeper EOA needs on-chain KEEPER_ROLE). */
  REWARD_COMMIT_ENABLED?: string;
  /** recent-day window re-scanned for un-reported commitments each tick (default 14). */
  REWARD_COMMIT_LOOKBACK_DAYS?: string;
  /** The most one commitment report pays as its message fee, in the
   *  `REWARD_DAY_CLOSE_MAX_FEE_WEI` format (`src/messageFees.ts`). A plain var. */
  REWARD_COMMIT_MAX_FEE_WEI?: string;

  // #2450 — the #1566 sanctions-hold observer (`rewardSanctionsHold.ts`).
  /** 'true' arms the sanctions-hold observer (in addition to KEEPER_ENABLED). `secret_text`, like the flags above. */
  REWARD_SANCTIONS_KEEPER_ENABLED?: string;

  // #2517 — the reward claim-horizon heartbeat (`rewardHorizonHeartbeat.ts`).
  /** 'true' arms the horizon heartbeat (in addition to KEEPER_ENABLED). `secret_text`, like the flags above. */
  REWARD_HORIZON_HEARTBEAT_ENABLED?: string;
  /** 'true' adds the #2984 entry close-out to the armed horizon heartbeat:
   *  retiring closed reward entries whose remaining window prices to nothing
   *  (`retireZeroPricedRemainders`) and sweeping forfeited entries' rewards
   *  into the recycle bucket (`sweepForfeitedInteractionRewards`). Both
   *  permissionless; neither pays a fee or moves value to the keeper. Read
   *  only while REWARD_HORIZON_HEARTBEAT_ENABLED arms the pass. */
  REWARD_ENTRY_SETTLE_ENABLED?: string;

  // #2612 — the reward day-close pass (`rewardDayClose/`).
  /** 'true' arms the reward day-close pass (in addition to KEEPER_ENABLED). `secret_text`, like the flags above. */
  REWARD_DAY_CLOSE_ENABLED?: string;
  /** #2627 — the most one day-close send pays as its CCIP fee: `<chainId>=<wei>` entries, comma-separated, plus an optional `*=<wei>` for the rest (default 0.002 native, 2e15 wei, on every chain). A plain var. */
  REWARD_DAY_CLOSE_MAX_FEE_WEI?: string;

  // OPERATOR alerts — the ops bot, never the user bot `TG_BOT_TOKEN`, which
  // only the agent holds (CLAUDE.md, "Two Telegram bots": split by who reads
  // the alert). Plain `wrangler secret
  // put` strings / machine env values, the same delivery `ops/mesh-watcher`
  // uses. Unset = alerts go to the log only, and the pass says so.
  /** Ops bot token. */
  TG_OPS_BOT_TOKEN?: string;
  /** The single operator chat the ops bot posts to. */
  TG_OPS_CHAT_ID?: string;

  // #2483 — time-based default pass. `secret_text` like the flags above.
  /** 'true' arms the grace-default pass (in addition to KEEPER_ENABLED). It
   *  submits `triggerDefault`, which sells a defaulted borrower's collateral. */
  GRACE_DEFAULT_ENABLED?: string;
  /** 'true' lets the armed grace-default pass also settle a loan in kind, once
   *  its sales failed and the chain's own window for that has opened. Off, such
   *  a loan is skipped with the reason. No guarantee: a call the trial run
   *  showed as a sale may still fail on the way and settle in kind. Ships
   *  unset. */
  GRACE_SETTLE_IN_KIND_ENABLED?: string;

  // Periodic-interest settler pass. `secret_text` like the flags above.
  /** 'true' arms the periodic-interest settler (in addition to
   *  KEEPER_ENABLED). It submits `settlePeriodicInterest`, which sells part
   *  of a borrower's collateral when a period's interest is overdue. */
  PERIODIC_SETTLE_ENABLED?: string;

  // Held-payment re-commit step of the matcher's roll pass (#3629).
  // `secret_text` like the flags above.
  /** 'true' lets the roll pass also run `recommitHeldToIntent` (in addition to
   *  KEEPER_ENABLED): for an OPEN intent loan whose origin slot lends again
   *  what comes back (#3934 K3), payments held for the lender position go back behind the
   *  intent so they can be lent again. Moves the owner's own held funds into
   *  their own intent; pays the keeper nothing. Ships unset. */
  HELD_RECOMMIT_ENABLED?: string;
  /** 'true' lets the passes that close or sell a loan's collateral serve
   *  basket loans (#4537 part D2), each on top of its own flag: the
   *  liquidator's `triggerBasketLiquidation`, the grace-default pass's
   *  `triggerBasketDefault`, the periodic pass's
   *  `settleBasketPeriodicInterest` and the exit runner's `runBasketExit` /
   *  `runBasketReduce`. Unset, those loans are passed over and alerted. It
   *  does not depend on the Diamond's switch for NEW basket loans: an open one
   *  is served either way. Ships unset. */
  BASKET_SERVICING_ENABLED?: string;
  /** 'true' arms the matcher's basket match step (#4537 part D, in addition
   *  to KEEPER_ENABLED): a lender's basket offer and a borrower's basket
   *  offer that fit are previewed with `previewBasketMatch`, simulated, and
   *  matched with the permissionless `matchBasketOffers`. The loan opens from
   *  the two parties' own vaults; the keeper is paid the matcher's slice of
   *  the opening fee. Ships unset. */
  BASKET_MATCH_ENABLED?: string;
  /** 'true' arms the matcher's basket slot fill step (#4537 A3d-2, in
   *  addition to KEEPER_ENABLED): a borrower's basket offer is filled whole
   *  from a lender's basket Auto-lend slot that names every pledged asset,
   *  through the permissionless `matchBasketSlot`, after `previewBasketSlot`
   *  and a simulation from the keeper account. The loan opens from the slot
   *  owner's and the borrower's own vaults. Ships unset. */
  BASKET_SLOT_FILL_ENABLED?: string;
  /** 'true' sends the offer matcher's matches several to a transaction
   *  (#4540, in addition to KEEPER_ENABLED): each pair is previewed after the
   *  matches already queued, and the queue goes as one `multicall` of
   *  `matchOffers` items, each allowed to fail alone. Unset, every match is
   *  its own transaction as before. Ships unset. */
  MATCH_BUNDLE_ENABLED?: string;
  /** 'true' arms the open loan-extension pass (#3934 K3, in addition to
   *  KEEPER_ENABLED): for a loan whose borrower turned on automatic
   *  extension, submits the permissionless `extendLoanInPlace(loanId)` at
   *  the rate and term the rule sets, after `previewExtension` reports no
   *  refusal. Anyone may run it; automated runs are also refused on-chain
   *  while the admin's automatic-extension switch is off. Ships unset. */
  AUTO_EXTEND_ENABLED?: string;

  // Reward close-out pass (#2984). `secret_text` like the flags above.
  /** 'true' arms the reward close-out pass (in addition to KEEPER_ENABLED):
   *  day-closure walks, era finalization, the pending-surplus drain, the
   *  transport-remainder park and the day-cursor prune. All permissionless;
   *  none pays a fee or moves value to the keeper. */
  REWARD_CLOSE_OUT_ENABLED?: string;
  /** How many days the close-out pass reads a run (default 60), rotating
   *  over every provable day not yet proven closed. A plain var. */
  REWARD_CLOSE_OUT_WINDOW_DAYS?: string;

  // Grace NFT sale pass (#2984, #3334). `secret_text` like the flags above.
  /** 'true' arms the grace NFT sale pass (in addition to KEEPER_ENABLED):
   *  `autoListAtFloorOnGrace` starts the falling-price sale of an overdue
   *  loan's NFT collateral and renews its marketplace order.
   *  Permissionless; it pays only gas and moves no value to the keeper. */
  PREPAY_AUTO_LIST_ENABLED?: string;

  // Grace-period sale pass (#3334). `secret_text` like the flags above.
  /** 'true' arms the grace-period sale pass (in addition to KEEPER_ENABLED):
   *  `postGraceSaleByAnyone` for ERC-20 loans on ERC-20 collateral in their
   *  grace period. The contract sizes the lot and sets the price; the pass
   *  pays only gas and moves no value to the keeper. */
  GRACE_SALE_ENABLED?: string;

  // Protected account pass (#3088). `secret_text` like the flags above.
  /** 'true' arms the protected account pass (in addition to KEEPER_ENABLED):
   *  the permissionless releases of queued payouts. It pays only
   *  gas and moves no value to the keeper. */
  PROTECTED_ACCOUNT_ENABLED?: string;
  /** 'true' adds the Telegram LOCK step to the armed protected account pass:
   *  `lockVaultFor` for the LOCK requests the agent recorded, answered in
   *  the owner's chat. Needs the owner's KEEPER_ACTION_LOCK_VAULT grant on
   *  chain; pays only gas. Read only while PROTECTED_ACCOUNT_ENABLED arms
   *  the pass. */
  PROTECTED_LOCK_ENABLED?: string;
  /** 'true' adds the owner alerts to the armed protected account pass: a
   *  lock, a queued payout, each protection step and a change the owner can
   *  apply now, on Telegram and Push. Sends nothing on chain. Read only while PROTECTED_ACCOUNT_ENABLED
   *  arms the pass. */
  PROTECTED_ALERTS_ENABLED?: string;

  // Sanctions stand-in refresh pass (#3113). `secret_text` like the flags above.
  /** 'true' arms the stand-in refresh pass (in addition to KEEPER_ENABLED):
   *  `markUpdated()` on the testnet sanctions stand-in once it nears the
   *  delisting timelocks' age limit. Needs the keeper named as the stand-in's
   *  refresher; it can flag nothing and pays only gas. Testnets only. */
  STANDIN_REFRESH_ENABLED?: string;

  // Position upkeep pass (#3097). `secret_text` like the flags above.
  /** 'true' arms the position upkeep pass (in addition to KEEPER_ENABLED):
   *  the daily NFT-rental deduction (`autoDeductDaily`) for a rental whose
   *  next agreed day has elapsed. The day's fee comes out of the renter's
   *  own prepayment and goes to the lender and the treasury under the
   *  loan's own split; the keeper pays only gas and receives nothing. */
  POSITION_UPKEEP_ENABLED?: string;
  // Reward staging upkeep pass (#3097). `secret_text` like the flags above.
  /** 'true' arms the reward staging upkeep pass (in addition to
   *  KEEPER_ENABLED): the permissionless staging steps that move a reward
   *  staging record, claim domain or legacy slice on (prepare, reserve,
   *  resolve, the legacy step) and the priority-window registration. Every
   *  value movement is the record's own; the keeper pays only gas and
   *  receives nothing. A claim payout the sanctions screen would hold is
   *  left to the sanctions-hold pass. */
  REWARD_STAGING_UPKEEP_ENABLED?: string;
  /** 'true' adds the unwinds to the armed reward staging upkeep pass: a
   *  record or claim domain past its deadline that cannot be covered, a
   *  record the contract finds stale, and an unwind already under way. An
   *  unwind returns exactly what the record held, so the claimant's day is
   *  released rather than paid. Read only while REWARD_STAGING_UPKEEP_ENABLED
   *  arms the pass. */
  REWARD_STAGING_UNWIND_ENABLED?: string;
  // Expired-teardown pass (#3097). `secret_text` like the flags above.
  /** 'true' arms the expired-teardown pass (in addition to KEEPER_ENABLED):
   *  the permissionless teardowns of a swap-to-repay intent past its cancel
   *  grace, a prepay listing past its grace window, and a lender-sale listing
   *  past its expiry or on a closed loan. Each moves no value and pays only
   *  gas. */
  EXPIRED_TEARDOWN_ENABLED?: string;

  // Vault beacon upkeep pass (#3282). `secret_text` like the flags above.
  /** 'true' arms the vault beacon upkeep pass (in addition to KEEPER_ENABLED):
   *  the VaultBeacon's permissionless applies of a matured change (a current
   *  version or revoke proposal, a vault's pin change, a vault's pin-delay
   *  lowering). Each only applies what its owner decided and waited out; it
   *  moves no value and pays only gas. */
  VAULT_BEACON_UPKEEP_ENABLED?: string;

  // Keeper fee balance alert (#3365). `secret_text` like the flags above.
  /** 'true' arms the keeper fee balance alert (in addition to KEEPER_ENABLED):
   *  every tick, per chain, an ops alert when the keeper wallet's native
   *  balance would not pay for the reserve of liquidations below, and a
   *  recovery message once it does again. Read-only; sends no transaction. */
  KEEPER_FEE_BALANCE_ALERT_ENABLED?: string;
  /** #4795 — 'true' arms the private per-machine operator status (in
   *  addition to KEEPER_ENABLED): each tick records this machine's row in
   *  `keeper_machine` (lease holder or declined, build, signing address,
   *  updater's last run), and the lease holder raises an ops alert for a
   *  standby that is not ready or silent, or an updater that failed or
   *  stopped. Read-only on chain; sends no transaction. */
  OPS_STATUS_ENABLED?: string;
  /** #4795 — 'true' lets the standby readiness check (`--readiness`, its
   *  own timer) run: it reads the lease, each network's RPC and this
   *  machine's key and updater record, records ready or not ready, and never
   *  claims the lease or signs anything. */
  STANDBY_READINESS_ENABLED?: string;
  /** #4783 — 'true' arms the sender pool: the HF liquidation of loan L is
   *  sent from `KEEPER_SENDER_KEYS` entry L mod N, every other pass stays on
   *  the primary key. Without `KEEPER_SENDER_KEYS` it is a problem the
   *  signing-key alert names, and everything sends from the primary key. */
  SENDER_POOL_ENABLED?: string;
  /** #4783 — HF liquidations sent per chain per tick (positive whole number,
   *  default 12). Raise it only with the sender pool armed. */
  LIQ_MAX_SUBMITS_PER_TICK?: string;
  /** 'true' arms the sanctions freshness alert (#4319, in addition to
   *  KEEPER_ENABLED): an ops alert when a chain's own sanctions list was last
   *  built from an OFAC publication more than 9 days old, or has had one part
   *  applied for more than a day. Read-only; sends no transaction. */
  SANCTIONS_FRESHNESS_ALERT_ENABLED?: string;
  /** 'true' arms the due price change alert (in addition to KEEPER_ENABLED):
   *  an ops alert, once a day per change, for a change of the price-feed
   *  registry or the price guard that is due and that nobody carried out.
   *  Read-only; sends no transaction. */
  PRICE_CHANGE_DUE_ALERT_ENABLED?: string;
  /** Liquidations the fee reserve covers (positive whole number, default 20). */
  KEEPER_FEE_RESERVE_LIQUIDATIONS?: string;
  /** Gas limit assumed per liquidation (positive whole number, default
   *  2500000). */
  KEEPER_FEE_RESERVE_LIQUIDATION_GAS?: string;

  // Terms announcement alert (#3734). `secret_text` like the flags above.
  /** 'true' arms the Terms announcement alert (in addition to KEEPER_ENABLED):
   *  hourly, per chain, while a new version of the Terms is in its notice
   *  period, one alert to each subscribed wallet whose open offers, Auto-lend
   *  or standing instructions it affects. Read-only; sends no transaction. */
  TERMS_ALERT_ENABLED?: string;
  /** Delivered Terms alerts per network per UTC day (positive whole number,
   *  default 500). */
  TERMS_ALERT_DAILY_BUDGET?: string;

  // Price checkpoint pass (#3384). `secret_text` like the flags above.
  /** 'true' arms the price checkpoint pass (in addition to KEEPER_ENABLED):
   *  twice an hour, per chain, `checkpointHourlyPrices` for the assets of
   *  active ERC-20 loans, guarded offers and funded guarded Auto-lend rules
   *  not yet checkpointed this UTC hour. Permissionless; stores only the
   *  oracle's own reading, moves no value and pays only gas. */
  PRICE_CHECKPOINT_ENABLED?: string;
  /** #3683 — priceCheckpoint's rate record step: `PriceGuard.recordRate` for
   *  every rate binding a rate-priced token has had, about once an hour. Pays
   *  only gas; moves no value. Read only while PRICE_CHECKPOINT_ENABLED arms
   *  the pass. */
  RATE_RECORD_ENABLED?: string;
  /** #3337 — arms the rate reference update pass (with KEEPER_ENABLED): every
   *  minute, per chain, `RateReference.update(asset)` for each asset with a
   *  pending or live series that would otherwise pass its interval before the
   *  next run. Permissionless; the reference forms the value from its own
   *  sources, moves no value and the keeper pays only gas. */
  RATE_REFERENCE_UPDATE_ENABLED?: string;
  /** #4003, #4455 — arms the sequencer record pass: every minute, per chain
   *  whose price guard has a sequencer feed, `record()` on the outage record
   *  the guard pins, when it would record something new (an unreadable
   *  episode opened or closed, or a feed round taken in), and hourly on a
   *  quiet feed. Late fees and ends of grace are counted from that record.
   *  Permissionless; moves no value and pays only gas. */
  SEQUENCER_RECORD_ENABLED?: string;
  /** #4009 — arms the cross-check reading pass: every five minutes, per
   *  chain, for each asset of an active loan or an open offer, reads the
   *  price guard's `crossCheckState` and sends `noteCrossCheckWait` when the
   *  cross-check source's silence may be announced (so a close-out may use
   *  the primary alone after the announced wait), and
   *  `noteCrossCheckDivergence` when a divergence starts or ends (the
   *  guard's on-chain record of it). Alerts the ops chat on both.
   *  Permissionless; moves no value and pays only gas. */
  CROSS_CHECK_READING_ENABLED?: string;
  /** #3752 — arms the exit-runner pass: every minute, per chain, for each
   *  active loan whose borrower set an exit instruction, reads
   *  `previewExit` and, when the run is due with no skip, sends
   *  `runExit` (close) or `runReduce` (reduce) with a quoted route. The
   *  holder's instruction fixes the sale; the caller chooses only the route,
   *  receives nothing and pays only gas. */
  EXIT_RUNNER_ENABLED?: string;
  /** #3681 / Borrowing A — arms the standing-instructions pass's top-up
   *  step (in addition to KEEPER_ENABLED): `runCollateralTopUp(borrowingId)`
   *  when the borrowing's own plan has a loan to top up from the owner's
   *  collateral reserve. The caller chooses nothing and pays only gas. */
  STANDING_TOPUP_ENABLED?: string;
  /** #3681 / Borrowing A — arms the standing-instructions pass's payment
   *  step: `runPayments(borrowingId)`, the one walk over the borrowing's
   *  ended-period interest and due repayments from the owner's payment
   *  reserve, when its plan has a payment to make. */
  STANDING_PAYMENTS_ENABLED?: string;
  /** #3865 — arms the fallback-end pass's reads and holder notices. */
  FALLBACK_END_ENABLED?: string;
  /** #3865 — arms the fallback-end pass's finish-in-kind sends. */
  FALLBACK_FINISH_ENABLED?: string;
  /** #3396 — arms the parked release pass: the permissionless release of each
   *  payment a token refused and left waiting in a vault (a lender payment on
   *  an open loan, a past lender's share, a treasury share), simulated first so
   *  nothing is sent while the token still refuses. Destination and amount are
   *  the record's; pays only gas. Ships unset. */
  PARKED_RELEASE_ENABLED?: string;
  /** #3640 — 'true' arms the price silence pass: hourly in `positionUpkeep`'s
   *  slot, it records on the price guard that an asset's price source has gone
   *  silent, confirms the record once its whole wait has counted, and starts
   *  the last sale of a loan whose source has ended. Every step is open to
   *  anyone and moves no funds; pays only gas. Ships unset. */
  PRICE_SILENCE_ENABLED?: string;
  /** #4230 — arms the pause record pass: once an hour, per chain whose vault
   *  code or registry names a `PauseRecord`, compares the record with the
   *  platform's pause log, calls the permissionless `note()` when the record
   *  is behind, and alerts the ops chat while the two differ. Moves no value
   *  and pays only gas. */
  PAUSE_RECORD_ENABLED?: string;
  /** #3384 — 'true' arms the past price days pass: hourly in
   *  `positionUpkeep`'s slot, it fills the days before an asset's own price
   *  record from the answers its price source gave then, until the asset has the
   *  30 days a higher tier needs. Open to anyone; moves no funds and pays only
   *  gas. Ships unset. */
  PRICE_DAY_FILL_ENABLED?: string;
  /** #4425 — arms the pre-grace watcher's automatic-step notices: the
   *  borrower-position holder is told when the repayment steps open and a
   *  continuation they set has not run, and at the due date when no
   *  automatic step has run. Read-only; sends no transaction. */
  AUTOMATION_NOTICE_ENABLED?: string;

  // Asset rankings pass (#3446). `secret_text` like the flags above.
  /** 'true' arms the asset rankings pass (in addition to KEEPER_ENABLED):
   *  once a UTC day, the top 500 tokens by market-cap rank on each mainnet
   *  chain from two public market-data sources, keyed by contract address,
   *  written to the shared `asset_ranking` table the app reads for its asset
   *  trust tiers. Off-chain only: reads two public APIs, sends no
   *  transaction. */
  ASSET_RANKINGS_ENABLED?: string;

  // Market-data sources (#4077). `secret_text` like the flags above. One
  // switch per outside source, shared by every pass that reads it, because a
  // plan is bought from one source at a time. On a keeper that serves a
  // mainnet a source switched on also needs its key; without one it is
  // refused by name, at start-up and on every run (`marketDataSources.ts`).
  // A source off is read by no pass: each treats it as a failed read.
  /** 'true' switches CoinGecko on: the asset rankings and the confidence
   *  tier's market-size reads. Key: {@link Env.COINGECKO_API_KEY}. */
  MARKET_DATA_COINGECKO_ENABLED?: string;
  /** 'true' switches CoinPaprika on: the asset rankings. Key:
   *  {@link Env.COINPAPRIKA_API_KEY}. */
  MARKET_DATA_COINPAPRIKA_ENABLED?: string;
  /** 'true' switches DeFiLlama on: the confidence tier's collateral-listing
   *  read. Key: {@link Env.DEFILLAMA_API_KEY}. */
  MARKET_DATA_DEFILLAMA_ENABLED?: string;
  /** 'true' arms the confidence-tier pass's `holdTier` sends (in addition
   *  to KEEPER_ENABLED): the keeper's hold beside the on-chain proven tier,
   *  which can only lower it (#4083). */
  LIQUIDITY_TIER_ENABLED?: string;
  /** 'true' arms the confidence-tier pass's permissionless `recordReading`
   *  and `callStep` sends (in addition to KEEPER_ENABLED), #4083. */
  CONFIDENCE_READING_ENABLED?: string;
  /** Comma list of extra assets the confidence pass reads, beside those on
   *  loans, offers and Auto-lend slots: `0xaddress` (every chain) or
   *  `chainId:0xaddress` (that chain only). Plain var. */
  CONFIDENCE_EXTRA_ASSETS?: string;
  /** 'true' arms the confidence-tier pass's ops alert (#4075): a confidence
   *  cap change on chain, or a hold or release that has not landed for longer
   *  than the pass needs. Read-only; ships off. */
  LIQUIDITY_TIER_ALERT_ENABLED?: string;
  /** 'true' arms the confidence-tier pass's ops alert for hours with no
   *  verdict on a held step (#4450, PRC-554): as many hours in a row as a
   *  loss needs in which the keeper's readings neither cleared nor failed the
   *  held step. Read-only; ships off. */
  CONFIDENCE_NO_VERDICT_ALERT_ENABLED?: string;

  // Protocol upkeep pass (#2984). `secret_text` like the flags above.
  /** 'true' arms the protocol upkeep pass (in addition to KEEPER_ENABLED):
   *  the buyback-intent expiry and the tier LTV cache refresh. Both
   *  permissionless; neither pays a fee or moves value to the keeper. */
  PROTOCOL_UPKEEP_ENABLED?: string;
  /** 'true' adds the #2984 prepay-sale sanctions sync to the armed protocol
   *  upkeep pass: `syncPrepaySaleListing` / `syncPrepaySaleOffer` for a live
   *  listing with a party the oracle flags, which commits the flag to the
   *  fail-closed registry and cancels the listing. Permissionless; no fee,
   *  nothing to the keeper. Read only while PROTOCOL_UPKEEP_ENABLED arms the
   *  pass. */
  PREPAY_SALE_SANCTIONS_SYNC_ENABLED?: string;
  /** #2984 — 'true' adds the tier-push retry to the protocol upkeep pass
   *  (step 4): deliverTierPush for a user whose committed tier push a
   *  broadcast lane is still owed, when the protocol broadcast budget can
   *  pay the lane now. Permissionless; the keeper attaches no value, and the
   *  lane's CCIP fee is the protocol budget's under the facet's own rule.
   *  Read only while PROTOCOL_UPKEEP_ENABLED arms the pass. */
  TIER_PUSH_RETRY_ENABLED?: string;
  /** #3097 — 'true' adds the tier-exclusion refresh to the protocol upkeep
   *  pass (step 5): refreshTierExclusion for the loans whose VPFI fee-tier
   *  exclusion record a simulation shows would change. Permissionless; no
   *  fee, nothing to the keeper. Read only while PROTOCOL_UPKEEP_ENABLED arms
   *  the pass. */
  TIER_EXCLUSION_REFRESH_ENABLED?: string;
  /** #3097 — 'true' adds the reward-entry index compaction to the protocol
   *  upkeep pass (step 6): compactRewardEntryIndex for a loan party whose
   *  index a simulation shows still holds settled entries. Permissionless
   *  bookkeeping; moves no value. Read only while PROTOCOL_UPKEEP_ENABLED
   *  arms the pass. */
  REWARD_INDEX_COMPACT_ENABLED?: string;
  /** #3097 — 'true' adds the sanctions-flag refresh to the protocol upkeep
   *  pass (step 7): refreshSanctionsFlag for an address whose committed flag
   *  disagrees with the oracle's authoritative read (flagged and not
   *  registered, or registered and now clean). Permissionless; no fee,
   *  nothing to the keeper. Read only while PROTOCOL_UPKEEP_ENABLED arms the
   *  pass. */
  SANCTIONS_FLAG_REFRESH_ENABLED?: string;
  /** #4399 — protocolUpkeep step 8: the ops alert for an asset whose pledged
   *  total is short (read-only), and the count of the live liens that
   *  corrects it. Each also needs PROTOCOL_UPKEEP_ENABLED. */
  PLEDGE_SHORT_ALERT_ENABLED?: string;
  PLEDGE_COUNT_ENABLED?: string;
  /** #4738 — protocolUpkeep step 9: run a repaid loan's side collection its
   *  holder allowed anyone to run (`ClaimFacet.runClaim`). Also needs
   *  PROTOCOL_UPKEEP_ENABLED. */
  CLAIM_RUN_ENABLED?: string;
  /** Seconds after which a cached tier LTV is refreshed even when its value
   *  would not change (default 7 days; the contract uses a cached tier only
   *  while it is under 14 days old). A plain var. */
  TIER_LTV_REFRESH_AFTER_SEC?: string;

  // Reward zeroed-day pass (#2984). `secret_text` like the flags above.
  /** 'true' arms the reward zeroed-day pass (in addition to KEEPER_ENABLED):
   *  a mirror's compensation quote for each deliberately zeroed day, and the
   *  two lapse terminals. Permissionless; the quote pays its CCIP fee. */
  REWARD_ZEROED_DAY_ENABLED?: string;
  // Reward delivery-conflict pass (#2961). `secret_text` like the flags above.
  /** 'true' arms the reward delivery-conflict pass (in addition to
   *  KEEPER_ENABLED): on a mirror, the skip of each day whose delivered parts
   *  disagree on its whole, and the recycling of what landed for it.
   *  Permissionless; it pays no fee. */
  REWARD_DELIVERY_CONFLICT_ENABLED?: string;
  /** How many days the zeroed-day pass reads a run (default 60), rotating
   *  over every elapsed day not yet settled. A plain var. */
  REWARD_ZEROED_DAY_WINDOW_DAYS?: string;
  /** The zeroed-day pass's CCIP fee ceiling per send, in the
   *  `REWARD_DAY_CLOSE_MAX_FEE_WEI` format (`src/feeCeiling.ts`). A plain var. */
  REWARD_ZEROED_DAY_MAX_FEE_WEI?: string;

  // Reward return-transport pass (#2984). `secret_text` like the flags above.
  /** 'true' arms the reward return-transport pass (in addition to
   *  KEEPER_ENABLED): repatriation instructions, executions and cancellation
   *  ACKs, stranded-compensation returns and a retired mirror's surplus
   *  return. Permissionless; every send pays its CCIP fee. */
  REWARD_RETURN_TRANSPORT_ENABLED?: string;
  /** 'true' adds the closed-day remainder return (#3360 part B) to the
   *  return-transport pass (needs REWARD_RETURN_TRANSPORT_ENABLED too): on a
   *  mirror, sends a transport batch's leftover home to the Base that sent it
   *  once its day is proven closed (`returnClosedDayRemainder`). KEEPER_ROLE;
   *  every send pays its CCIP fee from the keeper key. */
  REWARD_REMAINDER_RETURN_ENABLED?: string;
  /** The return-transport pass's CCIP fee ceiling per send, in the
   *  `REWARD_DAY_CLOSE_MAX_FEE_WEI` format (`src/feeCeiling.ts`). A plain var. */
  REWARD_RETURN_TRANSPORT_MAX_FEE_WEI?: string;
  /** The smallest chunked return (wei) that may leave something behind
   *  (default 1000e18). A plain var. */
  REWARD_RETURN_MIN_PART?: string;

  // #3543 — the ceilings every keeper send is held to before it is signed
  // (`src/signingGuard.ts`). Each is a comma list of `<chainId>=<wei>`
  // entries plus an optional `*=<wei>`; a chain neither names keeps the
  // built-in figure for that chain. Plain vars.
  /** Highest fee per gas (`maxFeePerGas`, or `gasPrice` on a legacy chain). */
  GAS_MAX_FEE_PER_GAS_WEI?: string;
  /** Highest tip per gas (`maxPriorityFeePerGas`). */
  GAS_MAX_PRIORITY_FEE_PER_GAS_WEI?: string;
  /** Highest gas limit × fee per gas: the most one send's fee can cost. */
  GAS_MAX_TX_FEE_WEI?: string;

  // The confidence-tier rule's times (`liquidityConfidence.ts`, approved
  // 2026-11-29). Each is bounded so the approved figure is the weakest a
  // deployment can set; a value out of bounds reads as the default.
  /** How many seconds into its minute a run may start, at random (5..40,
   *  default 20). */
  LIQ_CONFIDENCE_JITTER_SECONDS?: string;
  // The outside checks' thresholds (`outsideTierSources.ts`), plain USD.
  /** DeFiLlama — min USD TVL of an Aave v3 / Compound v3 pool that enables the
   *  asset as collateral. Default $10M. */
  LIQ_TIER3_MIN_TVL_USD?: string;
  /** CoinGecko — min USD circulating market cap. Default $1B. */
  LIQ_TIER3_MIN_MCAP_USD?: string;
  /** CoinGecko — min USD 24h trading volume. Default $50M/day. */
  LIQ_TIER3_MIN_VOL_USD?: string;

  /** Liquidator-hardening — minimum bps improvement (split-sum vs
   *  failover-top-1) required before the keeper submits
   *  `triggerLiquidationSplit` over the default failover path.
   *  Default 100 (1%). */
  SPLIT_MIN_IMPROVEMENT_BPS?: string;

  /** #4960 — how long a failing forced sale waits for a silent trading venue
   *  while another answered, in minutes from 10 up: an overdue, healthy loan
   *  (unset 360, at most 1440) and one under its liquidation line (unset 60,
   *  at most 360). With no venue answering, it waits those maximums. */
  SALE_HOLD_OVERDUE_MINUTES?: string;
  SALE_HOLD_LIQUIDATION_MINUTES?: string;

  /** #2633 — the chains the flash-loan discount path is armed on: a comma
   *  list of decimal chain ids (`discountPath.ts`). Unset arms none. A plain
   *  var (`PLAIN_VAR_KEYS`), not a secret; it is never echoed when it cannot
   *  be read. */
  DISCOUNT_PATH_CHAIN_IDS?: string;

  /** #3240 — the chains whose private sends may fall back to the ordinary
   *  RPC (`submissionRoute.ts`): a comma list of decimal chain ids, each of
   *  which must have a private route. Unset allows no fallback. A plain var,
   *  never echoed when it cannot be read. */
  PRIVATE_TX_FALLBACK_CHAIN_IDS?: string;

  /** #3408 — how long, in seconds, a send a private route accepted may stay
   *  unmined before the same signed bytes go to the ordinary RPC, on the
   *  chains `PRIVATE_TX_FALLBACK_CHAIN_IDS` names (`privateRebroadcast.ts`).
   *  24 to 180, default 60. A plain var; a value outside the bounds sends
   *  nothing, like every unreadable route setting. */
  PRIVATE_TX_PUBLIC_AFTER_SECONDS?: string;

  /** #4850 — chain-only mode on the machine (`host/chainOnlyHost.ts`): while
   *  a database is unreachable, keep sending the chain-only passes under the
   *  local record and the caps below. Exactly `true` arms it; ships unset. */
  CHAIN_ONLY_MODE_ENABLED?: string;
  /** #4850 — the longest stay in chain-only mode, in whole hours, 1 to 72,
   *  default 24. A malformed value sends nothing in the mode. */
  CHAIN_ONLY_MAX_HOURS?: string;
  /** #4850 — the per-network hourly spend cap in chain-only mode, counted in
   *  that network's `GAS_MAX_TX_FEE_WEI`: 1 to 10000 sends, default 20. */
  CHAIN_ONLY_SENDS_PER_HOUR?: string;
  /** #4850 — the per-network spend cap for one stay in chain-only mode, in
   *  the same unit: 1 to 10000 sends, default 200. */
  CHAIN_ONLY_SENDS_PER_MODE?: string;
  /** #4850 — where the machine keeps the mode's record, stay, spend and
   *  journal. Unset: `/var/lib/vaipakam-keeper`, the unit's state directory. */
  CHAIN_ONLY_STATE_DIR?: string;

  /** #3622 B2 — the share of each matcher pass the fresh lane may spend on
   *  new and re-priced offers (`freshLane.ts`): previews, submissions and
   *  wall time alike. A decimal from 0 (lane off) to 0.5; unset or
   *  unreadable is 0.25, and a value outside the range is clamped into it.
   *  A plain var. */
  MATCHER_FRESH_LANE_SHARE?: string;
  /** #4540 — the most matches one bundled send carries. A whole number,
   *  default 5, clamped to 1..30 (the Diamond's multicall bound). A plain
   *  var; read only while MATCH_BUNDLE_ENABLED is armed. */
  MATCH_BUNDLE_MAX_ITEMS?: string;
  /** #4540 — the highest gas limit a bundle is sent with (margin included);
   *  past it the bundle goes and the next pair starts a new one. A whole
   *  number, default 15600000, held to 16777216. A plain var; read only while MATCH_BUNDLE_ENABLED is armed. */
  MATCH_BUNDLE_GAS_CAP?: string;
}

/**
 * The RAW Cloudflare bindings the Worker handler receives. The
 * secret fields are Secrets Store bindings (declared in
 * `wrangler.jsonc` → `secrets_store_secrets`) — resolve via
 * `resolveEnv()` before any downstream use.
 *
 * No `RPC_ZKEVM` — Polygon zkEVM is out of scope (no secret bound);
 * `getChainConfigs` simply skips that chain.
 */
export interface WorkerEnv extends BaseEnv {
  /**
   * The D1 binding AS DELIVERED — possibly absent, and typed that way (#2239).
   *
   * A maintenance deployment omits `d1_databases` so that no code in the
   * isolate can obtain a database handle while a binding is being moved. That
   * is a real state, so the raw env tells the truth about it, and the compiler
   * then refuses `env.DB.prepare(...)` on a raw env. Every path has to go
   * through `resolveD1Binding` and gets the refusing stub instead of a
   * `Cannot read properties of undefined` — which is the whole point: the
   * chokepoint is enforced by the type checker rather than by remembering.
   *
   * `Env.DB` below is non-optional, so nothing downstream of the seam changes.
   */
  DB?: D1Database;

  /**
   * The keeper's private D1 (`vaipakam-keeper-db`) AS DELIVERED — possibly
   * absent for the same reason `DB` is: a maintenance build omits every
   * `d1_databases` entry, this one included (#2239, #2450).
   */
  KEEPER_DB?: D1Database;

  // Per-chain RPC URLs — HF reads + liquidation submission.
  RPC_BASE?: SecretBinding;
  RPC_ETH?: SecretBinding;
  RPC_ARB?: SecretBinding;
  RPC_OP?: SecretBinding;
  RPC_BNB?: SecretBinding;
  RPC_SEPOLIA?: SecretBinding;
  RPC_BASE_SEPOLIA?: SecretBinding;
  RPC_ARB_SEPOLIA?: SecretBinding;
  RPC_OP_SEPOLIA?: SecretBinding;
  RPC_BNB_TESTNET?: SecretBinding;

  // #1722 — the bearer the agent's keeper routes compare
  // (`agentClient.ts`). The keeper holds no Telegram bot token: the agent
  // sends every user-facing Telegram message. Not bound on the Worker, which
  // declines every invocation; the machine sets it in its env file.
  KEEPER_AGENT_TOKEN?: SecretBinding;
  // Push Protocol channel signer — parallel push-channel alert path.
  PUSH_CHANNEL_PK?: SecretBinding;
  // Aggregator API keys — server-side liquidation quoting.
  ZEROEX_API_KEY?: SecretBinding;
  ONEINCH_API_KEY?: SecretBinding;
  // #4077 — market-data keys, one per outside source: a paid plan's key,
  // which is what gives the right to use the source on a mainnet. Not bound
  // on the Worker, which declines every invocation; the machine sets them in
  // its env file.
  COINGECKO_API_KEY?: SecretBinding;
  COINPAPRIKA_API_KEY?: SecretBinding;
  DEFILLAMA_API_KEY?: SecretBinding;
  // Autonomous-keeper EOA signing key. The ONLY Worker that holds a
  // signing key (staging plan §2 least-privilege contract).
  KEEPER_PRIVATE_KEY?: SecretBinding;
  // #3240 — per-chain private submission endpoints (`submissionRoute.ts`),
  // `<chainId>=<https URL>` entries. A secret: an endpoint URL can carry an
  // access key. Not bound on the Worker, which declines every invocation;
  // the machine sets it in its env file.
  PRIVATE_TX_RPCS?: SecretBinding;
  // #4320 — extra RPCs a new lease holder reads the keeper's nonce counts
  // from before its first send (`nonceTakeover.ts`), `<chainId>=<https URL>`
  // entries. A secret for the same reason. The machine sets it.
  NONCE_CHECK_RPCS?: SecretBinding;
  // #4783 — the sender pool's signing keys (wallets funded with gas only), comma-separated
  // (`senderPool.ts`). Read only when SENDER_POOL_ENABLED is armed; never
  // logged, only the addresses they control are. The machine sets it.
  KEEPER_SENDER_KEYS?: SecretBinding;
}

/**
 * Every `WorkerEnv` field delivered as a Secrets Store binding, named once.
 *
 * The Worker gets these as `{ get() }` bindings from `wrangler.jsonc`. A host
 * that is not a Worker (`host/`, the always-on-machine runtime) has plain
 * strings instead, and wraps exactly these keys so `resolveEnv` runs
 * unchanged on both. `satisfies` keeps every entry a real `WorkerEnv` key;
 * `test/secretBindingKeys.test.ts` checks the list against `resolveEnv`, so
 * a secret added there and not here fails a test instead of reaching the
 * machine as a raw string where a binding was expected.
 */
export const SECRET_BINDING_KEYS = [
  'RPC_BASE',
  'RPC_ETH',
  'RPC_ARB',
  'RPC_OP',
  'RPC_BNB',
  'RPC_SEPOLIA',
  'RPC_BASE_SEPOLIA',
  'RPC_ARB_SEPOLIA',
  'RPC_OP_SEPOLIA',
  'RPC_BNB_TESTNET',
  'KEEPER_AGENT_TOKEN',
  'PUSH_CHANNEL_PK',
  'ZEROEX_API_KEY',
  'ONEINCH_API_KEY',
  'COINGECKO_API_KEY',
  'COINPAPRIKA_API_KEY',
  'DEFILLAMA_API_KEY',
  'KEEPER_PRIVATE_KEY',
  'PRIVATE_TX_RPCS',
  'NONCE_CHECK_RPCS',
  'KEEPER_SENDER_KEYS',
] as const satisfies readonly (keyof WorkerEnv)[];

/**
 * Every plain-string knob a host can set, named once (`BaseEnv`'s keys).
 *
 * The machine host's env template (`host/deploy/keeper.env.example`) is
 * checked against this list and `SECRET_BINDING_KEYS`, so the template
 * cannot omit a setting the keeper reads or list one it does not. The
 * `PlainVarKeysComplete` check below fails to compile if a knob is added to
 * `BaseEnv` without being added here.
 */
export const PLAIN_VAR_KEYS = [
  'FRONTEND_ORIGIN',
  'AGENT_ORIGIN',
  'PUSH_ALERTS_OFFERED',
  'PUSH_CHANNEL_ADDRESS',
  'KEEPER_ENABLED',
  'KEEPER_RUNNER_ID',
  'REWARD_REMIT_ENABLED',
  'REWARD_REMIT_ACK_ENABLED',
  'REWARD_REMIT_LOOKBACK_DAYS',
  'REWARD_REMIT_LANE_CAP',
  'REWARD_REMIT_MIN_PART',
  'REWARD_REMIT_MAX_FEE_WEI',
  'REWARD_REMIT_ACK_MAX_FEE_WEI',
  'REWARD_COMMIT_ENABLED',
  'REWARD_SANCTIONS_KEEPER_ENABLED',
  'REWARD_HORIZON_HEARTBEAT_ENABLED',
  'REWARD_ENTRY_SETTLE_ENABLED',
  'REWARD_DAY_CLOSE_ENABLED',
  'REWARD_DAY_CLOSE_MAX_FEE_WEI',
  'TG_OPS_BOT_TOKEN',
  'TG_OPS_CHAT_ID',
  'REWARD_COMMIT_LOOKBACK_DAYS',
  'REWARD_COMMIT_MAX_FEE_WEI',
  'GRACE_DEFAULT_ENABLED',
  'GRACE_SETTLE_IN_KIND_ENABLED',
  'PERIODIC_SETTLE_ENABLED',
  'HELD_RECOMMIT_ENABLED',
  'BASKET_MATCH_ENABLED',
  'BASKET_SERVICING_ENABLED',
  'BASKET_SLOT_FILL_ENABLED',
  'MATCH_BUNDLE_ENABLED',
  'AUTO_EXTEND_ENABLED',
  'REWARD_CLOSE_OUT_ENABLED',
  'REWARD_CLOSE_OUT_WINDOW_DAYS',
  'PROTOCOL_UPKEEP_ENABLED',
  'PREPAY_SALE_SANCTIONS_SYNC_ENABLED',
  'TIER_PUSH_RETRY_ENABLED',
  'TIER_EXCLUSION_REFRESH_ENABLED',
  'REWARD_INDEX_COMPACT_ENABLED',
  'SANCTIONS_FLAG_REFRESH_ENABLED',
  'PLEDGE_SHORT_ALERT_ENABLED',
  'PLEDGE_COUNT_ENABLED',
  'CLAIM_RUN_ENABLED',
  'PREPAY_AUTO_LIST_ENABLED',
  'GRACE_SALE_ENABLED',
  'PROTECTED_ACCOUNT_ENABLED',
  'PROTECTED_LOCK_ENABLED',
  'PROTECTED_ALERTS_ENABLED',
  'STANDIN_REFRESH_ENABLED',
  'POSITION_UPKEEP_ENABLED',
  'REWARD_STAGING_UPKEEP_ENABLED',
  'REWARD_STAGING_UNWIND_ENABLED',
  'EXPIRED_TEARDOWN_ENABLED',
  'VAULT_BEACON_UPKEEP_ENABLED',
  'KEEPER_FEE_BALANCE_ALERT_ENABLED',
  'SENDER_POOL_ENABLED',
  'OPS_STATUS_ENABLED',
  'STANDBY_READINESS_ENABLED',
  'LIQ_MAX_SUBMITS_PER_TICK',
  'SANCTIONS_FRESHNESS_ALERT_ENABLED',
  'PRICE_CHANGE_DUE_ALERT_ENABLED',
  'KEEPER_FEE_RESERVE_LIQUIDATIONS',
  'KEEPER_FEE_RESERVE_LIQUIDATION_GAS',
  'TERMS_ALERT_ENABLED',
  'TERMS_ALERT_DAILY_BUDGET',
  'PRICE_CHECKPOINT_ENABLED',
  'RATE_RECORD_ENABLED',
  'RATE_REFERENCE_UPDATE_ENABLED',
  'SEQUENCER_RECORD_ENABLED',
  'CROSS_CHECK_READING_ENABLED',
  'EXIT_RUNNER_ENABLED',
  'STANDING_TOPUP_ENABLED',
  'STANDING_PAYMENTS_ENABLED',
  'FALLBACK_END_ENABLED',
  'FALLBACK_FINISH_ENABLED',
  'PARKED_RELEASE_ENABLED',
  'PRICE_SILENCE_ENABLED',
  'PAUSE_RECORD_ENABLED',
  'PRICE_DAY_FILL_ENABLED',
  'AUTOMATION_NOTICE_ENABLED',
  'ASSET_RANKINGS_ENABLED',
  'MARKET_DATA_COINGECKO_ENABLED',
  'MARKET_DATA_COINPAPRIKA_ENABLED',
  'MARKET_DATA_DEFILLAMA_ENABLED',
  'LIQUIDITY_TIER_ENABLED',
  'CONFIDENCE_READING_ENABLED',
  'CONFIDENCE_EXTRA_ASSETS',
  'LIQUIDITY_TIER_ALERT_ENABLED',
  'CONFIDENCE_NO_VERDICT_ALERT_ENABLED',
  'TIER_LTV_REFRESH_AFTER_SEC',
  'REWARD_ZEROED_DAY_ENABLED',
  'REWARD_ZEROED_DAY_WINDOW_DAYS',
  'REWARD_ZEROED_DAY_MAX_FEE_WEI',
  'REWARD_DELIVERY_CONFLICT_ENABLED',
  'REWARD_RETURN_TRANSPORT_ENABLED',
  'REWARD_REMAINDER_RETURN_ENABLED',
  'REWARD_RETURN_TRANSPORT_MAX_FEE_WEI',
  'REWARD_RETURN_MIN_PART',
  'GAS_MAX_FEE_PER_GAS_WEI',
  'GAS_MAX_PRIORITY_FEE_PER_GAS_WEI',
  'CHAIN_ONLY_MODE_ENABLED',
  'CHAIN_ONLY_MAX_HOURS',
  'CHAIN_ONLY_SENDS_PER_HOUR',
  'CHAIN_ONLY_SENDS_PER_MODE',
  'CHAIN_ONLY_STATE_DIR',
  'GAS_MAX_TX_FEE_WEI',
  'LIQ_CONFIDENCE_JITTER_SECONDS',
  'LIQ_TIER3_MIN_TVL_USD',
  'LIQ_TIER3_MIN_MCAP_USD',
  'LIQ_TIER3_MIN_VOL_USD',
  'SPLIT_MIN_IMPROVEMENT_BPS',
  'SALE_HOLD_OVERDUE_MINUTES',
  'SALE_HOLD_LIQUIDATION_MINUTES',
  'DISCOUNT_PATH_CHAIN_IDS',
  'PRIVATE_TX_FALLBACK_CHAIN_IDS',
  'PRIVATE_TX_PUBLIC_AFTER_SECONDS',
  'MATCHER_FRESH_LANE_SHARE',
  'MATCH_BUNDLE_MAX_ITEMS',
  'MATCH_BUNDLE_GAS_CAP',
] as const satisfies readonly (keyof BaseEnv)[];

/** One plain-string knob's name. A reader that takes one of these, rather
 *  than any string, cannot be handed a name `resolveEnv` does not carry: such
 *  a lookup reads undefined forever, which is how #2633's lever came to do
 *  nothing. */
export type PlainVarKey = (typeof PLAIN_VAR_KEYS)[number];

type PlainVarKeysComplete =
  Exclude<keyof BaseEnv, (typeof PLAIN_VAR_KEYS)[number]> extends never ? true : false;
const plainVarKeysComplete: PlainVarKeysComplete = true;
void plainVarKeysComplete;

/**
 * The RESOLVED env passed to all downstream code. Every field is a
 * plain string; a missing / unconfigured chain or secret is
 * `undefined` and the dependent pass skips it this tick.
 */
export interface Env extends BaseEnv {
  /**
   * The RESOLVED D1 handle — always present, because the seam substitutes a
   * refusing stub when the binding is absent (#2239). Downstream code reads
   * `env.DB` exactly as it always has; on a maintenance build the operations
   * throw a named refusal rather than returning data from a database that is
   * being moved away.
   *
   * The SHARED database (`vaipakam-warm`): every table another Worker, the app
   * or the nightly backup also reads.
   */
  DB: D1Database;

  /**
   * The keeper's PRIVATE database (`vaipakam-keeper-db`, #2450): its scan
   * cursors, completion markers, ack log, HF-band edge state and redeploy
   * epoch — tables nothing outside this Worker reads. Resolved through the
   * same maintenance seam as `DB`, and branded so a keeper-table helper cannot
   * be handed the shared database (see `KeeperD1`).
   */
  KEEPER_DB: KeeperD1;

  // Per-chain RPC URLs — HF reads + liquidation submission. Each
  // missing URL skips that chain this tick.
  RPC_BASE?: string;
  RPC_ETH?: string;
  RPC_ARB?: string;
  RPC_OP?: string;
  RPC_ZKEVM?: string;
  RPC_BNB?: string;
  RPC_SEPOLIA?: string;
  RPC_BASE_SEPOLIA?: string;
  RPC_ARB_SEPOLIA?: string;
  RPC_OP_SEPOLIA?: string;
  RPC_BNB_TESTNET?: string;

  KEEPER_AGENT_TOKEN?: string;
  PUSH_CHANNEL_PK?: string;
  ZEROEX_API_KEY?: string;
  ONEINCH_API_KEY?: string;
  /** #4077 — the market-data sources' keys. Never logged or stored. */
  COINGECKO_API_KEY?: string;
  COINPAPRIKA_API_KEY?: string;
  DEFILLAMA_API_KEY?: string;
  KEEPER_PRIVATE_KEY?: string;
  /** #3240 — the one secret whose failed read is NOT collapsed to unset
   *  ({@link readSecretOrFailure}): unset means "every chain sends publicly",
   *  so a set-but-unreadable value must not read as that. */
  PRIVATE_TX_RPCS?: string | SecretReadFailed;
  /** #4320 — extra nonce-count RPCs for a lease takeover. Unset or unread
   *  leaves only the network's own RPC, and a takeover refuses on one. */
  NONCE_CHECK_RPCS?: string;
  /** #4783 — the sender pool's keys. Unset or unread leaves the pool off
   *  (or, when armed, a problem the signing-key alert names). */
  KEEPER_SENDER_KEYS?: string;
}

/** A Secrets Store binding that is present but whose read failed. */
export interface SecretReadFailed {
  readonly secretReadFailed: true;
}

/**
 * Read one secret whose ABSENCE is itself a setting, so a binding that is
 * present but cannot be read is reported as such rather than as unset.
 * #3240: no private routes means public sends, so an unreadable
 * `PRIVATE_TX_RPCS` must make the dependent feature refuse, never read as
 * "send publicly". Every other secret goes through the shared
 * `readSecrets` (`@vaipakam/lib/secretsStore`), whose policy is the
 * opposite: a failed read is unset for the run, so one unavailable secret
 * cannot take the whole tick down with it. The failure is logged by the
 * secret's name, as the shared reader does.
 */
async function readSecretOrFailure(
  name: string,
  b: SecretBinding | undefined,
): Promise<string | SecretReadFailed | undefined> {
  if (!b) return undefined;
  try {
    return await b.get();
  } catch (err) {
    // eslint-disable-next-line no-console
    console.error(`[env] Secrets Store: could not read ${name}; its dependent feature refuses this run: ${redactedError(err)}`);
    return { secretReadFailed: true };
  }
}

/**
 * Resolve the raw Worker bindings into the plain `Env` that every
 * downstream function expects. All secrets are fetched in parallel.
 * Call this **once** per cron tick, at the Worker entry point —
 * never inside a hot path.
 */
export async function resolveEnv(raw: WorkerEnv): Promise<Env> {
  // Every secret but one through the shared reader: unset for the run when
  // its read fails, logged by name, and one "store unavailable" line when
  // every bound secret fails together.
  const [secrets, privateTxRpcs] = await Promise.all([
    readSecrets({
      RPC_BASE: raw.RPC_BASE,
      RPC_ETH: raw.RPC_ETH,
      RPC_ARB: raw.RPC_ARB,
      RPC_OP: raw.RPC_OP,
      RPC_BNB: raw.RPC_BNB,
      RPC_SEPOLIA: raw.RPC_SEPOLIA,
      RPC_BASE_SEPOLIA: raw.RPC_BASE_SEPOLIA,
      RPC_ARB_SEPOLIA: raw.RPC_ARB_SEPOLIA,
      RPC_OP_SEPOLIA: raw.RPC_OP_SEPOLIA,
      RPC_BNB_TESTNET: raw.RPC_BNB_TESTNET,
      KEEPER_AGENT_TOKEN: raw.KEEPER_AGENT_TOKEN,
      PUSH_CHANNEL_PK: raw.PUSH_CHANNEL_PK,
      ZEROEX_API_KEY: raw.ZEROEX_API_KEY,
      ONEINCH_API_KEY: raw.ONEINCH_API_KEY,
      COINGECKO_API_KEY: raw.COINGECKO_API_KEY,
      COINPAPRIKA_API_KEY: raw.COINPAPRIKA_API_KEY,
      DEFILLAMA_API_KEY: raw.DEFILLAMA_API_KEY,
      KEEPER_PRIVATE_KEY: raw.KEEPER_PRIVATE_KEY,
      NONCE_CHECK_RPCS: raw.NONCE_CHECK_RPCS,
      KEEPER_SENDER_KEYS: raw.KEEPER_SENDER_KEYS,
    }),
    readSecretOrFailure('PRIVATE_TX_RPCS', raw.PRIVATE_TX_RPCS),
  ]);
  return {
    // Passed straight through — these need no `.get()` resolution. That is
    // NOT the same as "non-secret", which this label claimed until #2223:
    // KEEPER_ENABLED and the REWARD_*_ENABLED flags below are
    // `secret_text` bindings, delivered as strings like any other. See the
    // module comment, which already drew this distinction.
    // `DB` goes through the maintenance seam: the real binding untouched on
    // every ordinary deploy, a refusing stub when it is absent (#2239).
    DB: resolveD1Binding(raw.DB, WORKER_NAME),
    // So does `KEEPER_DB` (#2450) — the brand is a compile-time marker only,
    // so the cast changes nothing at runtime.
    KEEPER_DB: resolveD1Binding(raw.KEEPER_DB, WORKER_NAME) as KeeperD1,
    FRONTEND_ORIGIN: raw.FRONTEND_ORIGIN,
    AGENT_ORIGIN: raw.AGENT_ORIGIN,
    PUSH_ALERTS_OFFERED: raw.PUSH_ALERTS_OFFERED,
    PUSH_CHANNEL_ADDRESS: raw.PUSH_CHANNEL_ADDRESS,
    KEEPER_ENABLED: raw.KEEPER_ENABLED,
    KEEPER_RUNNER_ID: raw.KEEPER_RUNNER_ID,
    REWARD_REMIT_ENABLED: raw.REWARD_REMIT_ENABLED,
    REWARD_REMIT_ACK_ENABLED: raw.REWARD_REMIT_ACK_ENABLED,
    REWARD_REMIT_LOOKBACK_DAYS: raw.REWARD_REMIT_LOOKBACK_DAYS,
    REWARD_REMIT_LANE_CAP: raw.REWARD_REMIT_LANE_CAP,
    REWARD_REMIT_MIN_PART: raw.REWARD_REMIT_MIN_PART,
    REWARD_REMIT_MAX_FEE_WEI: raw.REWARD_REMIT_MAX_FEE_WEI,
    REWARD_REMIT_ACK_MAX_FEE_WEI: raw.REWARD_REMIT_ACK_MAX_FEE_WEI,
    REWARD_COMMIT_ENABLED: raw.REWARD_COMMIT_ENABLED,
    REWARD_SANCTIONS_KEEPER_ENABLED: raw.REWARD_SANCTIONS_KEEPER_ENABLED,
    REWARD_HORIZON_HEARTBEAT_ENABLED: raw.REWARD_HORIZON_HEARTBEAT_ENABLED,
    REWARD_ENTRY_SETTLE_ENABLED: raw.REWARD_ENTRY_SETTLE_ENABLED,
    REWARD_DAY_CLOSE_ENABLED: raw.REWARD_DAY_CLOSE_ENABLED,
    REWARD_DAY_CLOSE_MAX_FEE_WEI: raw.REWARD_DAY_CLOSE_MAX_FEE_WEI,
    TG_OPS_BOT_TOKEN: raw.TG_OPS_BOT_TOKEN,
    TG_OPS_CHAT_ID: raw.TG_OPS_CHAT_ID,
    REWARD_COMMIT_LOOKBACK_DAYS: raw.REWARD_COMMIT_LOOKBACK_DAYS,
    REWARD_COMMIT_MAX_FEE_WEI: raw.REWARD_COMMIT_MAX_FEE_WEI,
    GRACE_DEFAULT_ENABLED: raw.GRACE_DEFAULT_ENABLED,
    GRACE_SETTLE_IN_KIND_ENABLED: raw.GRACE_SETTLE_IN_KIND_ENABLED,
    PERIODIC_SETTLE_ENABLED: raw.PERIODIC_SETTLE_ENABLED,
    HELD_RECOMMIT_ENABLED: raw.HELD_RECOMMIT_ENABLED,
    BASKET_MATCH_ENABLED: raw.BASKET_MATCH_ENABLED,
    BASKET_SERVICING_ENABLED: raw.BASKET_SERVICING_ENABLED,
    BASKET_SLOT_FILL_ENABLED: raw.BASKET_SLOT_FILL_ENABLED,
    MATCH_BUNDLE_ENABLED: raw.MATCH_BUNDLE_ENABLED,
    AUTO_EXTEND_ENABLED: raw.AUTO_EXTEND_ENABLED,
    REWARD_CLOSE_OUT_ENABLED: raw.REWARD_CLOSE_OUT_ENABLED,
    REWARD_CLOSE_OUT_WINDOW_DAYS: raw.REWARD_CLOSE_OUT_WINDOW_DAYS,
    PROTOCOL_UPKEEP_ENABLED: raw.PROTOCOL_UPKEEP_ENABLED,
    PREPAY_SALE_SANCTIONS_SYNC_ENABLED: raw.PREPAY_SALE_SANCTIONS_SYNC_ENABLED,
    TIER_PUSH_RETRY_ENABLED: raw.TIER_PUSH_RETRY_ENABLED,
    TIER_EXCLUSION_REFRESH_ENABLED: raw.TIER_EXCLUSION_REFRESH_ENABLED,
    REWARD_INDEX_COMPACT_ENABLED: raw.REWARD_INDEX_COMPACT_ENABLED,
    SANCTIONS_FLAG_REFRESH_ENABLED: raw.SANCTIONS_FLAG_REFRESH_ENABLED,
    PLEDGE_SHORT_ALERT_ENABLED: raw.PLEDGE_SHORT_ALERT_ENABLED,
    PLEDGE_COUNT_ENABLED: raw.PLEDGE_COUNT_ENABLED,
    CLAIM_RUN_ENABLED: raw.CLAIM_RUN_ENABLED,
    PREPAY_AUTO_LIST_ENABLED: raw.PREPAY_AUTO_LIST_ENABLED,
    GRACE_SALE_ENABLED: raw.GRACE_SALE_ENABLED,
    PROTECTED_ACCOUNT_ENABLED: raw.PROTECTED_ACCOUNT_ENABLED,
    PROTECTED_LOCK_ENABLED: raw.PROTECTED_LOCK_ENABLED,
    PROTECTED_ALERTS_ENABLED: raw.PROTECTED_ALERTS_ENABLED,
    STANDIN_REFRESH_ENABLED: raw.STANDIN_REFRESH_ENABLED,
    POSITION_UPKEEP_ENABLED: raw.POSITION_UPKEEP_ENABLED,
    REWARD_STAGING_UPKEEP_ENABLED: raw.REWARD_STAGING_UPKEEP_ENABLED,
    REWARD_STAGING_UNWIND_ENABLED: raw.REWARD_STAGING_UNWIND_ENABLED,
    EXPIRED_TEARDOWN_ENABLED: raw.EXPIRED_TEARDOWN_ENABLED,
    VAULT_BEACON_UPKEEP_ENABLED: raw.VAULT_BEACON_UPKEEP_ENABLED,
    KEEPER_FEE_BALANCE_ALERT_ENABLED: raw.KEEPER_FEE_BALANCE_ALERT_ENABLED,
    SENDER_POOL_ENABLED: raw.SENDER_POOL_ENABLED,
    OPS_STATUS_ENABLED: raw.OPS_STATUS_ENABLED,
    STANDBY_READINESS_ENABLED: raw.STANDBY_READINESS_ENABLED,
    LIQ_MAX_SUBMITS_PER_TICK: raw.LIQ_MAX_SUBMITS_PER_TICK,
    SANCTIONS_FRESHNESS_ALERT_ENABLED: raw.SANCTIONS_FRESHNESS_ALERT_ENABLED,
    PRICE_CHANGE_DUE_ALERT_ENABLED: raw.PRICE_CHANGE_DUE_ALERT_ENABLED,
    KEEPER_FEE_RESERVE_LIQUIDATIONS: raw.KEEPER_FEE_RESERVE_LIQUIDATIONS,
    KEEPER_FEE_RESERVE_LIQUIDATION_GAS: raw.KEEPER_FEE_RESERVE_LIQUIDATION_GAS,
    TERMS_ALERT_ENABLED: raw.TERMS_ALERT_ENABLED,
    TERMS_ALERT_DAILY_BUDGET: raw.TERMS_ALERT_DAILY_BUDGET,
    PRICE_CHECKPOINT_ENABLED: raw.PRICE_CHECKPOINT_ENABLED,
    RATE_RECORD_ENABLED: raw.RATE_RECORD_ENABLED,
    RATE_REFERENCE_UPDATE_ENABLED: raw.RATE_REFERENCE_UPDATE_ENABLED,
    SEQUENCER_RECORD_ENABLED: raw.SEQUENCER_RECORD_ENABLED,
    CROSS_CHECK_READING_ENABLED: raw.CROSS_CHECK_READING_ENABLED,
    EXIT_RUNNER_ENABLED: raw.EXIT_RUNNER_ENABLED,
    STANDING_TOPUP_ENABLED: raw.STANDING_TOPUP_ENABLED,
    STANDING_PAYMENTS_ENABLED: raw.STANDING_PAYMENTS_ENABLED,
    FALLBACK_END_ENABLED: raw.FALLBACK_END_ENABLED,
    FALLBACK_FINISH_ENABLED: raw.FALLBACK_FINISH_ENABLED,
    PARKED_RELEASE_ENABLED: raw.PARKED_RELEASE_ENABLED,
    PRICE_SILENCE_ENABLED: raw.PRICE_SILENCE_ENABLED,
    PAUSE_RECORD_ENABLED: raw.PAUSE_RECORD_ENABLED,
    PRICE_DAY_FILL_ENABLED: raw.PRICE_DAY_FILL_ENABLED,
    AUTOMATION_NOTICE_ENABLED: raw.AUTOMATION_NOTICE_ENABLED,
    ASSET_RANKINGS_ENABLED: raw.ASSET_RANKINGS_ENABLED,
    MARKET_DATA_COINGECKO_ENABLED: raw.MARKET_DATA_COINGECKO_ENABLED,
    MARKET_DATA_COINPAPRIKA_ENABLED: raw.MARKET_DATA_COINPAPRIKA_ENABLED,
    MARKET_DATA_DEFILLAMA_ENABLED: raw.MARKET_DATA_DEFILLAMA_ENABLED,
    LIQUIDITY_TIER_ENABLED: raw.LIQUIDITY_TIER_ENABLED,
    CONFIDENCE_READING_ENABLED: raw.CONFIDENCE_READING_ENABLED,
    CONFIDENCE_EXTRA_ASSETS: raw.CONFIDENCE_EXTRA_ASSETS,
    LIQUIDITY_TIER_ALERT_ENABLED: raw.LIQUIDITY_TIER_ALERT_ENABLED,
    CONFIDENCE_NO_VERDICT_ALERT_ENABLED: raw.CONFIDENCE_NO_VERDICT_ALERT_ENABLED,
    TIER_LTV_REFRESH_AFTER_SEC: raw.TIER_LTV_REFRESH_AFTER_SEC,
    REWARD_ZEROED_DAY_ENABLED: raw.REWARD_ZEROED_DAY_ENABLED,
    REWARD_ZEROED_DAY_WINDOW_DAYS: raw.REWARD_ZEROED_DAY_WINDOW_DAYS,
    REWARD_ZEROED_DAY_MAX_FEE_WEI: raw.REWARD_ZEROED_DAY_MAX_FEE_WEI,
    REWARD_DELIVERY_CONFLICT_ENABLED: raw.REWARD_DELIVERY_CONFLICT_ENABLED,
    REWARD_RETURN_TRANSPORT_ENABLED: raw.REWARD_RETURN_TRANSPORT_ENABLED,
    REWARD_REMAINDER_RETURN_ENABLED: raw.REWARD_REMAINDER_RETURN_ENABLED,
    REWARD_RETURN_TRANSPORT_MAX_FEE_WEI: raw.REWARD_RETURN_TRANSPORT_MAX_FEE_WEI,
    REWARD_RETURN_MIN_PART: raw.REWARD_RETURN_MIN_PART,
    GAS_MAX_FEE_PER_GAS_WEI: raw.GAS_MAX_FEE_PER_GAS_WEI,
    GAS_MAX_PRIORITY_FEE_PER_GAS_WEI: raw.GAS_MAX_PRIORITY_FEE_PER_GAS_WEI,
    GAS_MAX_TX_FEE_WEI: raw.GAS_MAX_TX_FEE_WEI,
    LIQ_CONFIDENCE_JITTER_SECONDS: raw.LIQ_CONFIDENCE_JITTER_SECONDS,
    LIQ_TIER3_MIN_TVL_USD: raw.LIQ_TIER3_MIN_TVL_USD,
    LIQ_TIER3_MIN_MCAP_USD: raw.LIQ_TIER3_MIN_MCAP_USD,
    LIQ_TIER3_MIN_VOL_USD: raw.LIQ_TIER3_MIN_VOL_USD,
    SPLIT_MIN_IMPROVEMENT_BPS: raw.SPLIT_MIN_IMPROVEMENT_BPS,
    SALE_HOLD_OVERDUE_MINUTES: raw.SALE_HOLD_OVERDUE_MINUTES,
    SALE_HOLD_LIQUIDATION_MINUTES: raw.SALE_HOLD_LIQUIDATION_MINUTES,
    DISCOUNT_PATH_CHAIN_IDS: raw.DISCOUNT_PATH_CHAIN_IDS,
    PRIVATE_TX_FALLBACK_CHAIN_IDS: raw.PRIVATE_TX_FALLBACK_CHAIN_IDS,
    PRIVATE_TX_PUBLIC_AFTER_SECONDS: raw.PRIVATE_TX_PUBLIC_AFTER_SECONDS,
    MATCHER_FRESH_LANE_SHARE: raw.MATCHER_FRESH_LANE_SHARE,
    MATCH_BUNDLE_MAX_ITEMS: raw.MATCH_BUNDLE_MAX_ITEMS,
    MATCH_BUNDLE_GAS_CAP: raw.MATCH_BUNDLE_GAS_CAP,
    CHAIN_ONLY_MODE_ENABLED: raw.CHAIN_ONLY_MODE_ENABLED,
    CHAIN_ONLY_MAX_HOURS: raw.CHAIN_ONLY_MAX_HOURS,
    CHAIN_ONLY_SENDS_PER_HOUR: raw.CHAIN_ONLY_SENDS_PER_HOUR,
    CHAIN_ONLY_SENDS_PER_MODE: raw.CHAIN_ONLY_SENDS_PER_MODE,
    CHAIN_ONLY_STATE_DIR: raw.CHAIN_ONLY_STATE_DIR,
    // Resolved secrets.
    RPC_BASE: secrets.RPC_BASE,
    RPC_ETH: secrets.RPC_ETH,
    RPC_ARB: secrets.RPC_ARB,
    RPC_OP: secrets.RPC_OP,
    RPC_BNB: secrets.RPC_BNB,
    RPC_SEPOLIA: secrets.RPC_SEPOLIA,
    RPC_BASE_SEPOLIA: secrets.RPC_BASE_SEPOLIA,
    RPC_ARB_SEPOLIA: secrets.RPC_ARB_SEPOLIA,
    RPC_OP_SEPOLIA: secrets.RPC_OP_SEPOLIA,
    RPC_BNB_TESTNET: secrets.RPC_BNB_TESTNET,
    KEEPER_AGENT_TOKEN: secrets.KEEPER_AGENT_TOKEN,
    PUSH_CHANNEL_PK: secrets.PUSH_CHANNEL_PK,
    ZEROEX_API_KEY: secrets.ZEROEX_API_KEY,
    ONEINCH_API_KEY: secrets.ONEINCH_API_KEY,
    COINGECKO_API_KEY: secrets.COINGECKO_API_KEY,
    COINPAPRIKA_API_KEY: secrets.COINPAPRIKA_API_KEY,
    DEFILLAMA_API_KEY: secrets.DEFILLAMA_API_KEY,
    KEEPER_PRIVATE_KEY: secrets.KEEPER_PRIVATE_KEY,
    PRIVATE_TX_RPCS: privateTxRpcs,
    NONCE_CHECK_RPCS: secrets.NONCE_CHECK_RPCS,
    KEEPER_SENDER_KEYS: secrets.KEEPER_SENDER_KEYS,
    // RPC_ZKEVM intentionally unset — Polygon zkEVM is out of scope.
  };
}

export interface ChainConfig {
  id: number;
  name: string;
  /** #4921 — the network's ordered providers; only `providers.ts` reads them. */
  providers: ProviderList;
  diamond: string;
}

/** The RPC settings {@link chainMeta} reads. */
type ChainRpcSettings = Pick<
  Env,
  | 'RPC_BASE'
  | 'RPC_ETH'
  | 'RPC_ARB'
  | 'RPC_OP'
  | 'RPC_ZKEVM'
  | 'RPC_BNB'
  | 'RPC_BASE_SEPOLIA'
  | 'RPC_SEPOLIA'
  | 'RPC_ARB_SEPOLIA'
  | 'RPC_OP_SEPOLIA'
  | 'RPC_BNB_TESTNET'
>;

/**
 * #4077 — the MAINNETS this keeper has an RPC for, by name. A setting that
 * must differ on a mainnet keeper (the market-data sources' keys) reads
 * this rather than a deployment record, so it holds before a Diamond is
 * recorded and on a host whose secrets are still plain strings. An RPC set
 * to an empty string counts as unset. A chain counts as a mainnet unless
 * {@link chainMeta} marks it a testnet, so a chain added there without the
 * mark is treated as the stricter case.
 */
export function mainnetRpcChainNames(env: ChainRpcSettings): string[] {
  return chainMeta(env)
    .filter((m) => parseProviderList(m.id, m.rpc) !== null && m.testnet !== true)
    .map((m) => m.name);
}

/**
 * The chains the keeper knows, with the RPC setting each reads. #4921 — a
 * setting may name an ordered list of providers (separated by spaces or
 * commas); `providers.ts` is the only reader of the URLs, and until stage 3 of
 * #4921 it serves the first entry only.
 */
function chainMeta(
  env: ChainRpcSettings,
): { id: number; name: string; rpc: string | undefined; testnet?: true }[] {
  return [
    // Mainnets — included once both the deployment artifact and the
    // matching RPC secret land.
    { id: 8453, name: 'Base', rpc: env.RPC_BASE },
    { id: 1, name: 'Ethereum', rpc: env.RPC_ETH },
    { id: 42161, name: 'Arbitrum', rpc: env.RPC_ARB },
    { id: 10, name: 'Optimism', rpc: env.RPC_OP },
    { id: 1101, name: 'Polygon zkEVM', rpc: env.RPC_ZKEVM },
    { id: 56, name: 'BNB Chain', rpc: env.RPC_BNB },
    // Testnets — pre-mainnet phase indexes these too.
    { id: 84532, name: 'Base Sepolia', rpc: env.RPC_BASE_SEPOLIA, testnet: true },
    { id: 11155111, name: 'Sepolia', rpc: env.RPC_SEPOLIA, testnet: true },
    { id: 421614, name: 'Arbitrum Sepolia', rpc: env.RPC_ARB_SEPOLIA, testnet: true },
    { id: 11155420, name: 'Optimism Sepolia', rpc: env.RPC_OP_SEPOLIA, testnet: true },
    { id: 97, name: 'BNB Testnet', rpc: env.RPC_BNB_TESTNET, testnet: true },
  ];
}

/**
 * Resolve chain configs from env + the consolidated deployments
 * JSON imported via `@vaipakam/contracts/deployments`. Chains with
 * no RPC configured OR no Diamond deployment recorded are filtered
 * out — the watcher skips them this tick.
 *
 * #3858 — a network whose record says Closed (`networkState: 'closed'`,
 * written in a reviewed commit only after the Closed test passes: the
 * closing switch on and no loan open) is left out too, so every pass stops
 * there. Nothing is left for a keeper to back on such a network. A network
 * that is only Closing is NOT left out: that is the chain's own fact, and the
 * opening passes read it themselves while the close-out passes keep running.
 * {@link closedChainNames} names the networks left out, for the run log.
 *
 * Adding a chain = one entry in {@link chainMeta} + matching RPC secret +
 * `contracts/deployments/<slug>/addresses.json` regenerated by the
 * post-deploy export script. No JSON schema change.
 */
export function getChainConfigs(env: Env): ChainConfig[] {
  const meta = chainMeta(env);
  const out: ChainConfig[] = [];
  for (const m of meta) {
    const providers = parseProviderList(m.id, m.rpc);
    if (!providers) continue;
    const dep = getDeployment(m.id);
    if (!dep) continue;
    if (isClosedNetwork(dep)) continue;
    out.push({
      id: m.id,
      name: m.name,
      providers,
      diamond: dep.diamond,
    });
  }
  return out;
}

/**
 * The networks with an RPC configured whose deployment record says Closed
 * (#3858), which {@link getChainConfigs} leaves out. The tick logs them once,
 * so a network the keeper no longer serves is stated rather than silent.
 */
export function closedChainNames(env: Env): string[] {
  return chainMeta(env)
    .filter((m) => parseProviderList(m.id, m.rpc) !== null && isClosedNetwork(getDeployment(m.id)))
    .map((m) => `${m.name} (${m.id})`);
}

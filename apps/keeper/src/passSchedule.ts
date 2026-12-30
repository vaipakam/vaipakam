/**
 * The keeper's passes, as data (#1896).
 *
 * ── Why a table ──────────────────────────────────────────────────────
 *
 * `scheduled()` used to be ten hand-written blocks, each repeating the
 * same four concerns: wrap in `ctx.waitUntil`, attach a `.catch` so one
 * failure cannot wedge the next, name the pass in the error, and — once
 * this change lands — decide the cadence and time the run. Four things
 * remembered ten times is the shape that produced this card: every pass
 * fires every minute because firing every minute is what you get when
 * nobody writes down how often a pass actually needs to run.
 *
 * Written down here, each concern is applied by construction. A new
 * pass cannot forget its `.catch` or its timer, because it does not
 * write either.
 *
 * ── Cadences are derived, not chosen ─────────────────────────────────
 *
 * Every cadence below comes from a timing assumption the pass already
 * documents in its own file, not from taste. The three latency-
 * sensitive passes stay on every tick deliberately: `watcher` and
 * `liquidator` are protocol-safety functions, and `matcher` is the one
 * users feel. Those three are also the two the card names as
 * structurally expensive — which is exactly why they are left alone
 * until there is a profile. Slowing an expensive pass without measuring
 * it is how you find out later that it was not the expensive one.
 *
 * ── The groups (2026-12) ─────────────────────────────────────────────
 *
 * Every request to a network's provider costs the same whatever it reads, so
 * a pass is no faster than its own deadline needs: every minute, every five
 * minutes, every half hour or every hour. Three reward passes that also carry
 * a backlog keep a quick cadence and rest while a network has no work for
 * them (`idleRest.ts`).
 *
 * The passes slower than five minutes each have a minute to themselves; the
 * offsets below keep it so. The five-minute ones run beside them. The two
 * grace-period passes over the open loans share a minute on purpose: passes
 * that start together read the open-loan list once (`activeLoanWindow.ts`).
 */
import type { Env } from './env';
import { isTickDue, isWithinUtcMinuteWindow } from '@vaipakam/lib/cronCadence';
import { passWouldRun } from './keeper';
import { RUN_DEADLINE_MARGIN_MS, runInTurn } from './runWindow';

import { runWatcher } from './watcher';
import { runDailyOracleSnapshot } from './dailyOracleSnapshot';
import { runMatcher } from './matcher';
import { runLiquidityConfidence } from './liquidityConfidence';
import { PASS_CADENCE_SEC as LIQUIDATOR_CADENCE_SEC, runLiquidator } from './liquidator';
import { PASS_CADENCE_SEC as AUTO_LIFECYCLE_CADENCE_SEC, runAutoLifecycle } from './autoLifecycle';
import { runPreGraceWatcher } from './preGraceWatcher';
import { runRewardBudgetRemit } from './rewardBudgetRemit';
import { PASS_CADENCE_SEC as SANCTIONS_HOLD_CADENCE_SEC, runRewardSanctionsHold } from './rewardSanctionsHold';
import { PASS_CADENCE_SEC as HORIZON_HEARTBEAT_CADENCE_SEC, runRewardHorizonHeartbeat } from './rewardHorizonHeartbeat';
import { runCommitmentReport } from './commitmentReport';
import { runRemitAck } from './remitAck';
import { runGraceDefault } from './graceDefault';
import { PASS_CADENCE_SEC as PERIODIC_SETTLE_CADENCE_SEC, runPeriodicSettle } from './periodicSettle';
import { PASS_CADENCE_SEC as DAY_CLOSE_CADENCE_SEC, runRewardDayClose } from './rewardDayClose';
import { PASS_CADENCE_SEC as CLOSE_OUT_CADENCE_SEC, runRewardCloseOut } from './rewardCloseOut';
import { PASS_CADENCE_SEC as ZEROED_DAY_CADENCE_SEC, runRewardZeroedDay } from './rewardZeroedDay';
import { PASS_CADENCE_SEC as DELIVERY_CONFLICT_CADENCE_SEC, runRewardDeliveryConflict } from './rewardDeliveryConflict';
import { PASS_CADENCE_SEC as RETURN_TRANSPORT_CADENCE_SEC, runRewardReturnTransport } from './rewardReturnTransport';
import { PASS_CADENCE_SEC as PROTOCOL_UPKEEP_CADENCE_SEC, runProtocolUpkeep } from './protocolUpkeep';
import { PASS_CADENCE_SEC as PREPAY_AUTO_LIST_CADENCE_SEC, runPrepayAutoList } from './prepayAutoList';
import { PASS_CADENCE_SEC as GRACE_SALE_CADENCE_SEC, runGraceSale } from './graceSale';
import { PASS_CADENCE_SEC as PROTECTED_ACCOUNT_CADENCE_SEC, runProtectedAccount } from './protectedAccount';
import { PASS_CADENCE_SEC as STANDIN_REFRESH_CADENCE_SEC, runSanctionsStandInRefresh } from './sanctionsStandInRefresh';
import { PASS_CADENCE_SEC as POSITION_UPKEEP_CADENCE_SEC, runPositionUpkeep } from './positionUpkeep';
import { runFallbackEnd } from './fallbackEnd';
import { runParkedRelease } from './parkedRelease';
import { runPriceDayFill } from './priceDayFill';
import { runPriceSilence } from './priceSilence';
import { PASS_CADENCE_SEC as PAUSE_RECORD_CADENCE_SEC, runPauseRecord } from './pauseRecord';
import { PASS_CADENCE_SEC as REWARD_STAGING_UPKEEP_CADENCE_SEC, runRewardStagingUpkeep } from './rewardStagingUpkeep';
import { PASS_CADENCE_SEC as EXPIRED_TEARDOWN_CADENCE_SEC, runExpiredTeardown } from './expiredTeardown';
import { PASS_CADENCE_SEC as VAULT_BEACON_UPKEEP_CADENCE_SEC, runVaultBeaconUpkeep } from './vaultBeaconUpkeep';
import { runKeeperFeeBalance } from './keeperFeeBalance';
import { runSanctionsFreshness } from './sanctionsFreshness';
import { runPriceChangeDue } from './priceChangeDue';
import { runTermsAnnouncementAlert } from './termsAnnouncementAlert';
import { PASS_CADENCE_SEC as PRICE_CHECKPOINT_CADENCE_SEC, runPriceCheckpoint } from './priceCheckpoint';
import { PASS_CADENCE_SEC as RATE_REFERENCE_UPDATE_CADENCE_SEC, runRateReferenceUpdate } from './rateReferenceUpdate';
import { PASS_CADENCE_SEC as SEQUENCER_RECORD_CADENCE_SEC, runSequencerRecord } from './sequencerRecord';
import { PASS_CADENCE_SEC as CROSS_CHECK_READING_CADENCE_SEC, runCrossCheckReading } from './crossCheckReading';
import { PASS_CADENCE_SEC as EXIT_RUNNER_CADENCE_SEC, runExitRunner } from './exitRunner';
import { PASS_CADENCE_SEC as STANDING_INSTRUCTIONS_CADENCE_SEC, runStandingInstructions } from './standingInstructions';
import { PASS_CADENCE_SEC as ASSET_RANKINGS_CADENCE_SEC, runAssetRankings } from './assetRankings';

/** The UTC hour `dailyOracleSnapshot` acts in, and how long it stays
 *  open — mirroring the window that pass already self-checks against.
 *  Wider than the snapshot needs so a few missed ticks cannot skip a
 *  day; the pass's own guard still decides whether it acts. */
export const DAILY_SNAPSHOT_HOUR_UTC = 0;
export const DAILY_SNAPSHOT_WINDOW_MINUTES = 10;

export interface KeeperPass {
  /** Matches the name the pass passes to `passIsArmed`, so a cadence
   *  skip and an arming skip read as lines about the same thing. */
  readonly name: string;
  /** Act when the scheduled UTC minute divides by this. A pass whose own
   *  bounds are derived from its cadence (an alert aged in scans, say) exports
   *  that cadence and is scheduled FROM it, so the two cannot drift (#2775). */
  readonly cadenceMinutes: number;
  /** Which minute inside each cadence window to act on. Distinct
   *  offsets are what keep the staggered passes off each other's ticks
   *  — see the peak-tick note in the header. */
  readonly offsetMinutes?: number;
  /** Extra gate for a pass that only acts inside a daily window. */
  readonly dailyWindow?: boolean;
  /** One line, for the log, on why this cadence and not every tick. */
  readonly why: string;
  readonly run: (env: Env, tick: PassTick) => Promise<void>;
}

/** What a pass knows about the tick that launched it. */
export interface PassTick {
  /** The tick's SCHEDULED epoch (`controller.scheduledTime`), so a pass that
   *  derives anything from the tick — a rotation, a window — agrees with the
   *  cadence gate on which tick this is even when delivery is late.
   *  Undefined only for an invocation that is not a cron tick. */
  readonly scheduledTimeMs: number | undefined;
  /** When this run must have finished: its scheduled minute plus its own
   *  cadence, less a margin (#2497 r18). The host never relaunches a pass whose
   *  previous run is still going, so a run past this costs the pass its next
   *  run. A pass doing unbounded work checks it in its read AND send loops and
   *  leaves the rest for the next run. */
  readonly deadlineMs: number;
}

// Lives in the leaf module `runWindow.ts`, which passes import without a cycle.
export { RUN_DEADLINE_MARGIN_MS } from './runWindow';

/** The deadline of one run of `pass` launched for `scheduledTimeMs`. Pure. */
export function runDeadline(pass: Pick<KeeperPass, 'cadenceMinutes'>, scheduledTimeMs: number | undefined, nowMs: number = Date.now()): number {
  return (scheduledTimeMs ?? nowMs) + pass.cadenceMinutes * 60_000 - RUN_DEADLINE_MARGIN_MS;
}

export const KEEPER_PASSES: readonly KeeperPass[] = [
  {
    name: 'watcher',
    cadenceMinutes: 1,
    why: 'health-factor band notifications — safety, every tick',
    run: runWatcher,
  },
  {
    name: 'liquidator',
    cadenceMinutes: LIQUIDATOR_CADENCE_SEC / 60,
    why: 'autonomous liquidation — protocol safety, every tick',
    run: runLiquidator,
  },
  {
    name: 'keeperFeeBalance',
    cadenceMinutes: 1,
    why: 'warns ops when the keeper wallet cannot pay for its liquidations; fees jump in the same crash that makes liquidations due, so every tick (#3365)',
    run: runKeeperFeeBalance,
  },
  {
    name: 'sanctionsFreshness',
    // EVERY TICK, and paced inside: every staggered minute of the hour is
    // taken. The pass looks at a chain once an hour (one batch of reads), and
    // five minutes after a look that could not read the list
    // (sanctionsFreshness.nextLookMs).
    cadenceMinutes: 1,
    why: 'warns ops when a sanctions list falls behind OFAC; the thresholds are days, so it paces itself hourly per chain, since no staggered minute is free (#4319)',
    run: runSanctionsFreshness,
  },
  {
    name: 'priceChangeDue',
    // Every tick and paced inside, as sanctionsFreshness is
    // (priceChangeDue.nextLookMs).
    cadenceMinutes: 1,
    why: 'tells ops of price and price-setting changes that are due and not carried out; it paces itself hourly per chain, since no staggered minute is free',
    run: runPriceChangeDue,
  },
  {
    name: 'matcher',
    cadenceMinutes: 1,
    why: 'match latency is user-visible; left every tick pending a profile',
    run: runMatcher,
  },
  {
    name: 'dailyOracleSnapshot',
    cadenceMinutes: 1,
    dailyWindow: true,
    why: 'acts once per UTC day inside a fixed window; ~99% of ticks were overhead',
    run: runDailyOracleSnapshot,
  },
  {
    name: 'liquidityConfidence',
    // EVERY TICK, and the first cut of this table had it at 30m on a
    // misreading (Codex #1913 r1 P1). The 1h TTL that was derived from
    // covers only the off-chain ADVISORY caches, which gate a Tier-3
    // PROMOTION. Demotion is a different path entirely: it re-quotes
    // 0x/1inch fresh on every invocation and holds the tier down the
    // moment realized liquidity degrades, with no window at all — the
    // file calls it the fail-safe direction.
    //
    // A 30-minute cadence therefore delayed a safety demotion by up to
    // 29 minutes, and while the on-chain single-hop approximation stayed
    // optimistic, new loans could originate at an LTV the relay exists
    // to revoke. That is a safety regression, not a saving.
    //
    // Splitting the cached promotion advisory from the per-tick demotion
    // check is the better answer and would recover most of this CPU. It
    // is deliberately NOT done here: it changes the pass's internals and
    // deserves its own measurement, and growing this diff to reach it is
    // how a scheduling change turns into a liquidity-relay change.
    cadenceMinutes: 1,
    why: 'demotion re-quotes fresh each tick and is the fail-safe direction',
    run: runLiquidityConfidence,
  },
  {
    name: 'autoLifecycle',
    // Its cap per run holds five loans for each minute of the cadence, so a
    // backlog drains as fast as it did every minute, and it takes the loans
    // whose windows close first (`closingFirst`), so what a run leaves is what
    // has the most time.
    cadenceMinutes: AUTO_LIFECYCLE_CADENCE_SEC / 60,
    offsetMinutes: 2,
    why: 'extends loans inside a window of days, the one that closes first going first — minutes are not material',
    run: runAutoLifecycle,
  },
  {
    name: 'preGraceWatcher',
    // Warns on loans within 24h of their grace boundary, and throttles
    // repeat warnings on the same loan.
    cadenceMinutes: 30,
    offsetMinutes: 4,
    why: 'warns inside a 24h window with a repeat throttle — minutes are not material',
    run: runPreGraceWatcher,
  },
  {
    name: 'graceDefault',
    // Every loan it acts on is already past a grace period measured in
    // days, so a few minutes' delay changes nothing material, and each
    // candidate costs a quote round, an eth_simulateV1 and a send. The cap is
    // one chain, one bounded scan window and one attempt per run — the
    // invocation's subrequest allowance is shared — rotated rather than
    // urgency-ordered (graceDefault.ts): twelve attempts an hour across all
    // chains, which a testnet backlog never strains; revisit cadence and cap
    // together if a mainnet one does. A sale already recorded as failed does
    // not wait for its turn: every run tries those again on every chain, inside
    // the ten minutes before the in-kind close can open (#4537).
    cadenceMinutes: 5,
    offsetMinutes: 3,
    why: 'acts on loans already days past grace; each attempt costs quotes and a simulation',
    run: runGraceDefault,
  },
  {
    name: 'periodicSettle',
    // Settles a periodic-interest period already past its grace window,
    // which is measured in days. Same bounds as graceDefault: one chain, one
    // scan window and one attempt per run, each costing a quote round, a
    // simulation and a send. :05/:20/:35/:50 — clear of the passes slower than five minutes.
    cadenceMinutes: PERIODIC_SETTLE_CADENCE_SEC / 60,
    offsetMinutes: 5,
    why: 'acts on periods already days past grace; each attempt costs quotes and a simulation',
    run: runPeriodicSettle,
  },
  {
    name: 'rewardBudgetRemit',
    cadenceMinutes: 5,
    offsetMinutes: 2,
    why: 'funds budgets on demand over a multi-day window; rests while every mirror is settled',
    run: runRewardBudgetRemit,
  },
  {
    name: 'remitAck',
    // EVERY TICK while a reservation waits (Codex #1913 r2 P2), and a rest
    // while none does (`ackRest`). The 15-minute backoff I derived a
    // 5m cadence from is an ATTEMPT backoff governing re-sends. First
    // discovery has no prior attempt, so nothing bounds it but this
    // cadence: a delivery landing just after the offset stayed Pending
    // on Base for the rest of the window.
    cadenceMinutes: 1,
    why: 'first-receipt discovery is unbounded by the re-send backoff; rests while nothing waits',
    run: runRemitAck,
  },
  {
    name: 'commitmentReport',
    // EVERY TICK while a day has work, and a rest while none does
    // (`commitmentRest`) (Codex #1913 r2 P1). It pauses after 20 pages or 8
    // batches and resumes from a D1-persisted frontier on the NEXT
    // tick, so a historical gap needs several invocations to drain. A
    // 30-minute cadence turned each continuation from a one-minute wait
    // into a thirty-minute one — and Base gates that chain's ShareOfPool
    // remittance until the report completes.
    //
    // I derived the cadence from "reports are keyed by day", which is
    // true and irrelevant: what matters is that the pass carries
    // persisted work whose drain rate IS the tick rate.
    cadenceMinutes: 1,
    why: 'resumes a persisted frontier — the drain rate is the tick rate; rests while no day has work',
    run: runCommitmentReport,
  },
  {
    name: 'rewardSanctionsHold',
    cadenceMinutes: SANCTIONS_HOLD_CADENCE_SEC / 60,
    // :14, not :13 — graceDefault (#2483, 5-minute cadence from :03) took
    // :13 when the two branches met; the stagger test pins one pass a minute.
    offsetMinutes: 14,
    why: 'observes a held claimant every 6 h inside a 24 h gap; hourly keeps each alert within one cadence (#2450)',
    run: runRewardSanctionsHold,
  },
  {
    name: 'rewardHorizonHeartbeat',
    cadenceMinutes: HORIZON_HEARTBEAT_CADENCE_SEC / 60,
    // :44 — clear of the passes slower than five minutes.
    offsetMinutes: 44,
    why: 'touches every live reward entry about every 12 h, far inside the 7-day observation gap; hourly spreads the batches and retries a failed touch within the hour (#2517)',
    run: runRewardHorizonHeartbeat,
  },
  {
    name: 'rewardDayClose',
    cadenceMinutes: DAY_CLOSE_CADENCE_SEC / 60,
    // :10/:40 — clear of the passes slower than five minutes.
    offsetMinutes: 10,
    why: 'a reward day closes once a day, then waits on CCIP and a 4 h grace; a half hour is a small part of either (#2612)',
    run: runRewardDayClose,
  },
  {
    name: 'rewardCloseOut',
    cadenceMinutes: CLOSE_OUT_CADENCE_SEC / 60,
    // :00/:30 — clear of the passes slower than five minutes.
    offsetMinutes: 0,
    why: 'proves finished reward days closed and releases what they held; a day proven closed stays closed, so minutes are not material (#2984)',
    run: runRewardCloseOut,
  },
  {
    name: 'rewardZeroedDay',
    cadenceMinutes: ZEROED_DAY_CADENCE_SEC / 60,
    // :09/:39 — clear of the passes slower than five minutes.
    offsetMinutes: 9,
    why: 'quotes a zeroed reward day so Base can compensate it before its lapse, and lapses it once the frozen window passes; a lapse window is days long (#2984)',
    run: runRewardZeroedDay,
  },
  {
    name: 'rewardDeliveryConflict',
    cadenceMinutes: DELIVERY_CONFLICT_CADENCE_SEC / 60,
    // :01/:31 — clear of the passes slower than five minutes.
    offsetMinutes: 1,
    why: 'skips a mirror day whose delivered parts conflict once the contract allows it, a day after the conflict, and recycles what landed for it; a conflict is a source fault, so minutes are not material (#2961)',
    run: runRewardDeliveryConflict,
  },
  {
    name: 'rewardReturnTransport',
    cadenceMinutes: RETURN_TRANSPORT_CADENCE_SEC / 60,
    // :29 — clear of the passes slower than five minutes.
    offsetMinutes: 29,
    why: 'sends reward VPFI home and the messages that release Base\'s reservations; each waits on CCIP for minutes to hours, and each send pays a CCIP fee (#2984)',
    run: runRewardReturnTransport,
  },
  {
    name: 'protocolUpkeep',
    cadenceMinutes: PROTOCOL_UPKEEP_CADENCE_SEC / 60,
    // :59 — the last hourly minute clear of the passes slower than five minutes.
    offsetMinutes: 59,
    why: 'rolls back expired buyback intents and keeps the tier LTV cache from lapsing; an expired intent and a 14-day cache wait hours without harm (#2984)',
    run: runProtocolUpkeep,
  },
  {
    name: 'prepayAutoList',
    cadenceMinutes: PREPAY_AUTO_LIST_CADENCE_SEC / 60,
    // The same minute as graceSale: the two share one reading of the loans.
    offsetMinutes: 1,
    why: 'starts the falling-price sale of NFT collateral in grace and renews its marketplace order; the shortest grace in the deploy settings is six hours (#4423), and a sale started late has less time to fall (#2984, #3334)',
    run: runPrepayAutoList,
  },
  {
    name: 'graceSale',
    cadenceMinutes: GRACE_SALE_CADENCE_SEC / 60,
    offsetMinutes: 1,
    why: 'posts the grace-period sale of ERC-20 collateral; the order runs to the grace end, the shortest grace in the deploy settings is six hours (#4423), and five minutes of it are a small part (#3334)',
    run: runGraceSale,
  },
  {
    name: 'protectedAccount',
    cadenceMinutes: PROTECTED_ACCOUNT_CADENCE_SEC / 60,
    why: 'releases protected payouts and transfers and applies matured protected-mode changes; each is due the second its delay ends, and every staggered minute of the hour is already taken (#3088)',
    run: runProtectedAccount,
  },
  {
    name: 'sanctionsStandInRefresh',
    cadenceMinutes: STANDIN_REFRESH_CADENCE_SEC / 60,
    // :21 — one of the minutes still clear of the passes slower than five minutes.
    offsetMinutes: 21,
    why: 'refreshes the testnet sanctions stand-in a day before the timelocks\' 7-day age limit; an hour is far inside that day (#3113)',
    run: runSanctionsStandInRefresh,
  },
  {
    name: 'positionUpkeep',
    cadenceMinutes: POSITION_UPKEEP_CADENCE_SEC / 60,
    // :36 — one of the minutes still clear of the passes slower than five minutes.
    offsetMinutes: 36,
    why: 'deducts each NFT rental\'s elapsed day and finishes and announces the dated end of loans left in the fallback state; a rental day is due once a day and a fallback end is weeks after entry, so an hour is not material; its slot also releases parked payments and keeps the record of silent price sources and fills an asset\'s missing price days (#3097, #3865, #3396, #3640, #3384)',
    // #3865 — the fallback-end pass (`fallbackEnd.ts`) runs in this slot,
    // after the position steps. Every minute of the hour already carries one
    // staggered pass, so it cannot have a minute of its own, and its finish
    // is the same kind of step this pass exists for (a permissionless step on
    // one loan that nothing else calls on a schedule). It stays its own
    // module with its own flags (FALLBACK_END_ENABLED, FALLBACK_FINISH_ENABLED),
    // so arming one does not arm the other. Sequential, never side by side:
    // both sign from the one keeper key on each chain's nonce lane.
    // #3396 — the parked release pass (`parkedRelease.ts`) runs after it in
    // the same slot for the same reasons, under its own flag
    // (PARKED_RELEASE_ENABLED): a payment a token refused waits on its
    // token, not on a deadline, so an hour is not material.
    // #3640 — the price silence pass (`priceSilence.ts`) runs next, under its
    // own flag (PRICE_SILENCE_ENABLED): a silence without a date must be looked
    // at once a day, and a record's wait is counted in weeks.
    // #3384 — the past price days pass (`priceDayFill.ts`) runs last, under
    // its own flag (PRICE_DAY_FILL_ENABLED): each asset needs it once, over a
    // few runs.
    // The five share the slot's window by turn (`runInTurn`), so a slow one
    // never leaves those after it no time.
    run: async (env, tick) => {
      await runInTurn(tick, [
        { works: passWouldRun(env, 'POSITION_UPKEEP_ENABLED'), run: (t) => runPositionUpkeep(env, t) },
        { works: passWouldRun(env, 'FALLBACK_END_ENABLED'), run: (t) => runFallbackEnd(env, t) },
        { works: passWouldRun(env, 'PARKED_RELEASE_ENABLED'), run: (t) => runParkedRelease(env, t) },
        { works: passWouldRun(env, 'PRICE_SILENCE_ENABLED'), run: (t) => runPriceSilence(env, t) },
        { works: passWouldRun(env, 'PRICE_DAY_FILL_ENABLED'), run: (t) => runPriceDayFill(env, t) },
      ]);
    },
  },
  {
    name: 'expiredTeardown',
    cadenceMinutes: EXPIRED_TEARDOWN_CADENCE_SEC / 60,
    // :06 — clear of the passes slower than five minutes, and it leaves
    // :11 modulo 15, the last free one, for a pass that needs it.
    offsetMinutes: 6,
    why: 'tears down intents, prepay listings and sale listings already past windows measured in hours or days; nothing is time-critical, so hourly (#3097)',
    run: runExpiredTeardown,
  },
  {
    name: 'vaultBeaconUpkeep',
    cadenceMinutes: VAULT_BEACON_UPKEEP_CADENCE_SEC / 60,
    // :26 — clear of the passes slower than five minutes.
    // It shares :11 modulo 15 with priceCheckpoint (:11 and :41) and
    // assetRankings (:56), which fill it.
    offsetMinutes: 26,
    why: 'applies VaultBeacon changes whose delay (hours or days) has passed; each only applies what its owner decided, so an hour past maturity is not material (#3282)',
    run: runVaultBeaconUpkeep,
  },
  {
    name: 'pauseRecord',
    // EVERY TICK, and paced inside: every staggered minute of the hour is
    // taken. A chain is looked at once an hour (pauseRecord.paceAfter).
    cadenceMinutes: PAUSE_RECORD_CADENCE_SEC / 60,
    why: "compares the record of manual pauses the vaults read with the platform's pause log; the shortest escape period is 7 days, so it paces itself hourly per chain, since no staggered minute is free (#4230)",
    run: runPauseRecord,
  },
  {
    name: 'priceCheckpoint',
    cadenceMinutes: PRICE_CHECKPOINT_CADENCE_SEC / 60,
    // :11 and :41 — half an hour apart and clear of the passes slower than
    // five minutes. With vaultBeaconUpkeep at :26 and assetRankings at :56, :11 modulo 15 is full.
    offsetMinutes: 11,
    why: "records hourly prices for forced sales, guarded offers and funded Auto-lend rules. The second run retries missing checkpoints",
    run: runPriceCheckpoint,
  },
  {
    name: 'rateReferenceUpdate',
    cadenceMinutes: RATE_REFERENCE_UPDATE_CADENCE_SEC / 60,
    offsetMinutes: 0,
    why: 'writes each rate reference series no later than its interval, which is an hour at the defaults; a run with nothing due only reads (#3337)',
    run: runRateReferenceUpdate,
  },
  {
    name: 'sequencerRecord',
    cadenceMinutes: SEQUENCER_RECORD_CADENCE_SEC / 60,
    why: "records when the sequencer feed stops and starts being readable and takes in its rounds, so the loan clock knows how long it was out; until a failure is recorded the clock counts it from now, so a minute's lag lets nothing fall due (#4003)",
    run: runSequencerRecord,
  },
  {
    name: 'crossCheckReading',
    cadenceMinutes: CROSS_CHECK_READING_CADENCE_SEC / 60,
    why: "announces a silent price cross-check source and records where a divergence starts and ends, so a close-out may use the primary price once the announced wait has passed; a run with nothing to note only reads (#4009)",
    run: runCrossCheckReading,
  },
  {
    name: 'exitRunner',
    cadenceMinutes: EXIT_RUNNER_CADENCE_SEC / 60,
    why: "runs a borrower's exit instruction as soon as it is due, ahead of the liquidation it exists to avoid; every staggered minute of the hour is already taken, and a run with nothing due only reads (#3752)",
    run: runExitRunner,
  },
  {
    name: 'rewardStagingUpkeep',
    cadenceMinutes: REWARD_STAGING_UPKEEP_CADENCE_SEC / 60,
    // :51 — clear of the passes slower than five minutes, and
    // it keeps :11 modulo 15 free for another pass.
    offsetMinutes: 51,
    why: "continues, resolves and (past their deadlines) unwinds reward staging records, domains and legacy slices, and registers for released batches' windows; deadlines and windows are days long, so an hour is not material (#3097)",
    run: runRewardStagingUpkeep,
  },
  {
    name: 'assetRankings',
    cadenceMinutes: ASSET_RANKINGS_CADENCE_SEC / 60,
    // :56 — the last minute clear of the passes slower than five minutes.
    offsetMinutes: 56,
    why: 'refreshes the daily market-cap rankings the app\'s asset trust tiers read; a pair is fetched once a UTC day and a failed fetch is retried the next hour (#3446)',
    run: runAssetRankings,
  },
  {
    name: 'standingInstructions',
    cadenceMinutes: STANDING_INSTRUCTIONS_CADENCE_SEC / 60,
    why: "runs the collateral top-up walk and the payment walk borrowers set on a borrowing; a top-up answers a falling health factor, so every minute, and every staggered minute of the hour is already taken (#3681, Borrowing A)",
    run: runStandingInstructions,
  },
  {
    name: 'termsAnnouncementAlert',
    // EVERY TICK, and paced inside: every staggered minute of the hour is
    // taken (the hourly passes hold :06, :14, :21, :26, :29, :36, :44, :51,
    // :56 and :59, the 30-minute price checkpoint :11 and :41). The pass looks
    // at a chain again an hour after a look with nothing to do (one read when
    // nothing is announced), and the next minute only while subscribed wallets
    // wait for its per-run cap (termsAnnouncementAlert.nextLook).
    cadenceMinutes: 1,
    why: 'tells subscribed wallets about a new version of the Terms during its notice period of at least 7 days; it paces itself hourly per chain, since no staggered minute is free (#3734)',
    run: runTermsAnnouncementAlert,
  },
];

/**
 * Is this pass due on this tick, and why not if it is not?
 *
 * Returns `null` when due, or the reason to log when skipped. The
 * reason is returned rather than logged here so the caller emits
 * exactly one line per pass per tick — the contract `passIsArmed`
 * (#1475) established for the arming dimension, extended to cadence
 * rather than duplicated beside it.
 */
export function cadenceSkipReason(
  pass: KeeperPass,
  scheduledTimeMs: number | undefined,
): string | null {
  if (
    pass.dailyWindow === true &&
    !isWithinUtcMinuteWindow(
      scheduledTimeMs,
      DAILY_SNAPSHOT_HOUR_UTC,
      DAILY_SNAPSHOT_WINDOW_MINUTES,
    )
  ) {
    return (
      `outside its ${String(DAILY_SNAPSHOT_HOUR_UTC).padStart(2, '0')}:00–` +
      `${String(DAILY_SNAPSHOT_HOUR_UTC).padStart(2, '0')}:` +
      `${String(DAILY_SNAPSHOT_WINDOW_MINUTES).padStart(2, '0')} UTC window ` +
      `(${pass.why})`
    );
  }
  if (!isTickDue(scheduledTimeMs, pass.cadenceMinutes, pass.offsetMinutes ?? 0)) {
    return (
      `not this tick — cadence ${pass.cadenceMinutes}m` +
      `@:${String(pass.offsetMinutes ?? 0).padStart(2, '0')} (${pass.why})`
    );
  }
  return null;
}

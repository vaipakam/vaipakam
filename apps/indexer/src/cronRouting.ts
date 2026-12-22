// Cron tick routing (Codex #1357 r1, reworked post-merge) — free-plan
// DO rows_written diet, WITHOUT degrading the legacy rollback path and
// WITHOUT a second cron trigger.
//
// The first cut registered TWO schedules (every-minute for the legacy
// fallback, every-5-minutes for the DO path) and routed by which one
// fired. That deploy failed in production: the free plan caps cron
// triggers at FIVE per ACCOUNT and the budget was full, so a sixth
// schedule could not exist. Same routing,
//
// Do NOT reopen the two-schedule design on the strength of apparent
// headroom. Headroom here is temporary by construction — apps/keeper's
// empty `"crons": []` since #1896 is a slot RESERVED for its return,
// not a free one, and its re-enable procedure begins by confirming that
// slot is still there. The time-routing below is also strictly better
// than a second trigger regardless: it costs one Worker request on a
// skipped tick and nothing else.
//
// What the budget actually looks like today is stated once, with the
// date it was last checked against the account, in
// `docs/ops/CloudflareCronSlots.md`. It is not restated here, because
// the count belongs to the account rather than to this tree and every
// copy of it in this repository was wrong at once (#1977).
// different discriminator: ONE every-minute schedule, and the tick's
// SCHEDULED TIME decides who acts.
//
//   - Legacy inline ingest (DO path disabled — incident rollback): acts
//     on EVERY tick. It round-robins one chain per invocation (the
//     50-subrequest budget forbids all-chains-inline), so rollback
//     freshness stays `N × 1min`.
//   - DO ingest path: every fifth minute runs all configured chains and
//     maintenance. Intermediate ticks only scan the configured chains in
//     MINUTE_SCAN_CHAINS.
//     An unknown scheduled time runs the full tick.

import { isTickDue } from '@vaipakam/lib/cronCadence';

export const DO_PATH_CADENCE_MINUTES = 5;

// The testnets the apps trade on get a one-minute backstop. Webhooks can
// arrive before the block becomes safe, so a missed hint must not wait five
// minutes for the next scan. Mainnets keep the five-minute backstop until
// their cadence is decided at launch; a chain joins this set by name here,
// never by a default, so a new mainnet cannot pick up the faster cadence
// (and its RPC and Durable Object cost) without a reviewed change.
export const MINUTE_SCAN_CHAINS: ReadonlySet<number> = new Set([
  84532, // Base Sepolia
  421614, // Arbitrum Sepolia
  97, // BNB Chain testnet
]);

export function scanCadenceSec(chainId: number): number {
  return MINUTE_SCAN_CHAINS.has(chainId) ? 60 : DO_PATH_CADENCE_MINUTES * 60;
}

/** Is this a full tick, including maintenance and all configured chains?
 *  `scheduledTimeMs` is `controller.scheduledTime` — the tick's
 *  SCHEDULED epoch (not the actual run time), so the modulo is exact
 *  even when the runtime fires a few seconds late. */
export function shouldRunCronTick(
  scheduledTimeMs: number | undefined,
  doPathEnabled: boolean,
): boolean {
  if (!doPathEnabled) return true; // legacy: every minute
  // The modulo, the scheduled-time reading and the fail-open all moved
  // to `@vaipakam/lib/cronCadence` when apps/keeper needed the same
  // discriminator (#1896). Two copies of "is this minute due" is how one
  // of them ends up subtly different from the other; this keeps the
  // routing DECISION here — which is indexer-specific, because of the
  // legacy bypass above — while the arithmetic lives in one place.
  return isTickDue(scheduledTimeMs, DO_PATH_CADENCE_MINUTES);
}

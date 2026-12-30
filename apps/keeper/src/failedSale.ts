/**
 * apps/keeper: how long a forced sale that would fail waits for a trading
 * venue that gave no word (#4960, design ruling 2026-12-22), and what
 * operators are told of it.
 *
 * On a close-out the contract records a sale whose every route failed, and
 * ten minutes later another failure lets the lender receive the collateral
 * itself (`LibFallbackGate`, #3538). WHETHER such a call may be sent is the
 * shared library's one rule, `judgeFailedSale` in
 * `@vaipakam/lib/routeBuilder`. This module gives that rule the one thing only
 * the keeper knows ({@link venueHold}): whether a silent venue may still hold
 * the sale.
 *
 *  - A venue that was silent, rate limited or could not be asked holds the
 *    send; the caller alerts and tries again next run. The hold ends after a
 *    stated time (`saleHold.ts`), and what is then sent is the same real call,
 *    with the routes the venues that answered gave, or one real route on a
 *    venue that needs no quote.
 *  - A venue list that could not be read whole holds the send for as long as
 *    it lasts: no honest call can be built from it. So does a sale no listed
 *    venue can be called for without a quote ({@link heldWithoutRoute}).
 *
 * The past-grace default and the health-factor liquidation (`closeOut.ts`)
 * and both steps of a basket loan (`basketSale.ts`) ask it. The interest sale
 * and the split liquidation do not: a failed one reverts whole and records
 * nothing.
 */
import type { HoldStanding, SaleHoldKind, SaleHolds } from './saleHold';
import type { ServerOrchestrationResult } from './serverQuotes';

/** Prefix of the reason a due sale is held for operators to look at, picked
 *  out of a pass's ordinary skips by `LoanSkips.note`. */
export const SALE_HELD_PREFIX = 'sale-held';

/** The reason for a sale that is held because the market was not heard from
 *  in full. `step` is what the pass was about to send. */
export function saleHeld(step: string, why: string): string {
  return `${SALE_HELD_PREFIX} (${step}: ${why})`;
}

/** How far into its hold a held sale is; each is told to operators once. */
export type HoldStage = 'started' | 'halfway' | 'last-hour';

/** What operators are told of a held sale. */
export interface HeldSale {
  /** What was not heard from, by name: `venue` is told once per network. */
  venues: readonly { venue: string; state: string }[];
  stage: HoldStage;
  /** Seconds of readable time until it is sent anyway; null when it is not. */
  endsInSec: number | null;
}

type Quotes = readonly Pick<ServerOrchestrationResult, 'failed' | 'ranked' | 'notHeard'>[];

/** Each entry once, over every quote a call was built from. */
const distinct = (entries: readonly string[]) => [...new Set(entries)];

/** A venue's name and what it gave, from an entry of `failed`. */
function venueOf(entry: string): { venue: string; state: string } {
  if (entry.startsWith('roster-')) return { venue: 'venue-list', state: 'could not be read whole' };
  const [venue, state] = entry.split(':');
  return { venue, state: venue === 'unrecognized-adapters' ? 'unknown to this keeper' : (state ?? 'none enabled') };
}

function heldSale(open: readonly string[], standing: HoldStanding | null): HeldSale {
  const left = standing === null ? null : Math.max(0, standing.limitSec - standing.heldSec);
  const stage =
    standing === null || left === null
      ? 'started'
      : standing.limitSec > 3_600 && left <= 3_600
        ? 'last-hour'
        : standing.heldSec * 2 >= standing.limitSec
          ? 'halfway'
          : 'started';
  return { venues: open.length > 0 ? open.map(venueOf) : [{ venue: 'no-callable-venue', state: 'no listed venue gave a route, and none can be called without a quote' }], stage, endsInSec: left };
}

/** A due sale with no route at all, not even a real one on a venue that needs
 *  no quote: held, and nothing ends it but a venue that can be called. */
export function heldWithoutRoute(step: string, why: string, quotes: Quotes): { reason: string; held: HeldSale } {
  return { reason: saleHeld(step, why), held: heldSale(distinct(quotes.flatMap((q) => q.failed.filter((f) => !f.endsWith(':declined')))), null) };
}

/** The word of the venues on one failing sale, as the shared rule asks it. */
export interface VenueHold {
  /** The venues not heard from, over every quote the call was built from. */
  notHeard: readonly string[];
  /** Why their silence still holds the sale, or null once its time is up. */
  silence: () => Promise<string | null>;
  /** What to tell operators, once `silence` gave a reason. */
  held: () => HeldSale | undefined;
  /** The sale was seen to fail: a hold on it is over when every venue was
   *  heard from. */
  saleFailed: () => Promise<void>;
}

export function venueHold(o: {
  loanId: bigint;
  /** Whether the loan is overdue and healthy, or under its liquidation line. */
  kind: SaleHoldKind;
  /** How long this loan's sale has been held. */
  holds: SaleHolds;
  /** The quotes the call was built from, all taken in this run. */
  quotes: Quotes;
}): VenueHold {
  const { loanId, kind, holds, quotes } = o;
  const notHeard = distinct(quotes.flatMap((q) => q.notHeard));
  // Of a sale in several legs, every leg must have been answered about.
  const someAnswered = quotes.every((q) => q.ranked.length > 0 || q.failed.some((f) => f.endsWith(':declined')));
  const silent = `not every venue answered (${notHeard.join(',')})`;
  let held: HeldSale | undefined;
  return {
    notHeard,
    held: () => held,
    async saleFailed() {
      if (notHeard.length === 0) await holds.clear(loanId, kind);
    },
    async silence() {
      held = heldSale(notHeard, null);
      if (notHeard.some((f) => f.startsWith('roster-'))) return silent;
      const standing = await holds.stand(loanId, kind, someAnswered);
      if (standing === null) return `${silent}, time held unknown`;
      const time = `held ${standing.heldSec}s of ${standing.limitSec}s`;
      if (standing.heldSec >= standing.limitSec) {
        held = undefined;
        console.warn(`[keeper] loan=${loanId} ${kind} sale-hold ended: ${silent}, ${time}; the failing sale is sent`);
        return null;
      }
      held = heldSale(notHeard, standing);
      return `${silent}, ${time}`;
    },
  };
}

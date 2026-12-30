/**
 * apps/keeper: the loans a pass should have acted on and did not, told to the
 * operators: a loan it could not act on once per loan, step and state, and a
 * held sale once per VENUE and network (#4960), at each stage of the hold.
 *
 * A skip belongs here when the loan's step was DUE and something a person can
 * look at stopped it: a basket loan this keeper may not serve or whose kind
 * it could not settle (`basketGuard.ts`), or a forced sale held because the
 * market was not heard from in full (`failedSale.ts`, #4960). A routine skip
 * (a loan not due, a wait that is running) is not one, and alerts nothing.
 */
import { BASKET_SKIP_PREFIX, BASKET_UNREAD_PREFIX } from './basketGuard';
import type { Env } from './env';
import { clearOpsAlertsByPrefix } from './db';
import type { HeldSale, HoldStage } from './failedSale';
import { sendOpsAlertDigest, type OpsAlertEntry, type OpsAlertOutcome } from './opsAlert';

/** One alert per loan, step and state: it re-sends only after this long. */
export const BASKET_ALERT_INTERVAL_SEC = 30 * 24 * 3600;
/** A held sale is a loan past its line waiting on a service we depend on, so
 *  its venue is said again each day it lasts. */
export const HELD_ALERT_INTERVAL_SEC = 24 * 3600;

const KINDS = [
  {
    kind: 'basket',
    prefix: BASKET_SKIP_PREFIX,
    digest: 'basket',
  },
  {
    kind: 'unread',
    prefix: BASKET_UNREAD_PREFIX,
    digest: 'basket',
  },
] as const;

const DIGESTS = {
  basket: {
    header: (pass: string, chainId: number, n: number) => `Keeper ${pass} chain=${chainId}: ${n} basket loan${n === 1 ? '' : 's'} not acted on:`,
    footer:
      'The step was due on each and was not taken, for the reason given with it. A loan whose collateral kind could not be settled is never treated as single collateral. Each is in the keeper journal.',
    interval: BASKET_ALERT_INTERVAL_SEC,
  },
  held: {
    header: (_: string, chainId: number, n: number) => `URGENT keeper chain=${chainId}: forced sales held, ${n} trading venue${n === 1 ? '' : 's'} not heard from:`,
    footer:
      'Each sale is due and no route would complete it. The keeper waits for the venue, because a failed sale starts the time after which the lender receives the collateral itself. It quotes again every run, and a sale that works goes out at once. Where a time is given, the failing sale is sent when it is up, counting only time in which the keeper could read the network. Check the quote keys and the venues named. Each loan is in the keeper journal.',
    interval: HELD_ALERT_INTERVAL_SEC,
  },
} as const;

/** The alert key of one silent venue on one network at one stage. */
const HELD_VENUE_PREFIX = 'held-venue';
const heldVenueKey = (chainId: number, venue: string, stage: HoldStage) => `${HELD_VENUE_PREFIX}:${chainId}:${venue}:${stage}`;
const STAGES: readonly HoldStage[] = ['started', 'halfway', 'last-hour'];

/** No sale is held on this network any more: forget what was told of its
 *  venues, so the next silence is told at once. Throws as the database does. */
export function resolveHeldVenueAlerts(env: Env, chainId: number): Promise<void> {
  return clearOpsAlertsByPrefix(env.KEEPER_DB, `${HELD_VENUE_PREFIX}:${chainId}:`);
}

const hoursMinutes = (sec: number) => `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;

/** Skips counted since the process started, per pass and kind. */
const COUNTS = new Map<string, number>();

/** The counts {@link LoanSkips.note} has taken, as `pass:kind` → count. */
export function loanSkipCounts(): ReadonlyMap<string, number> {
  return COUNTS;
}

/**
 * One pass's skips on one chain in one run. A skip is noted inside the pass's
 * loan loop, which only counts it and keeps it (no I/O, so an alert can never
 * spend the loop's read window); the alerts go out once, after the loop, as
 * at most one digest per subject, bounded by the pass's own deadline
 * ({@link flush}). Each loan keeps its own key, so each re-sends only after
 * its subject's interval (Codex #4597 r1).
 */
export class LoanSkips {
  private readonly entries = new Map<string, OpsAlertEntry & { digest: keyof typeof DIGESTS }>();
  private readonly held = new Map<bigint, HeldSale>();

  constructor(
    readonly pass: string,
    readonly chainId: number,
  ) {}

  /** After the pass logs a skip: when its reason is one to tell operators,
   *  or it is a sale held for a venue, count and keep it, and say so. Any
   *  other reason is left alone. */
  note(loanId: bigint, reason: string, held?: HeldSale): boolean {
    if (held !== undefined) {
      const counter = `${this.pass}:held`;
      COUNTS.set(counter, (COUNTS.get(counter) ?? 0) + 1);
      this.held.set(loanId, held);
      return true;
    }
    const k = KINDS.find((x) => reason.startsWith(x.prefix));
    if (k === undefined) return false;
    const counter = `${this.pass}:${k.kind}`;
    COUNTS.set(counter, (COUNTS.get(counter) ?? 0) + 1);
    const key = `${k.digest}-skip:${this.chainId}:${this.pass}:${loanId}:${k.kind}`;
    this.entries.set(key, { key, id: `loan=${loanId}`, detail: reason, group: k.kind, digest: k.digest });
    return true;
  }

  /** The skips noted so far. */
  get size(): number {
    return this.entries.size + this.held.size;
  }

  /** One entry per venue not heard from, over every sale held for it: how
   *  many, and when the first of them is sent without it. The key carries no
   *  pass, so two passes waiting on one venue tell it once. */
  private heldVenues(): OpsAlertEntry[] {
    const venues = new Map<string, { states: Set<string>; loans: bigint[]; stage: HoldStage; endsInSec: number | null }>();
    for (const [loanId, h] of this.held) {
      for (const { venue, state } of h.venues) {
        const v = venues.get(venue) ?? { states: new Set<string>(), loans: [], stage: 'started' as HoldStage, endsInSec: null };
        v.states.add(state);
        v.loans.push(loanId);
        if (STAGES.indexOf(h.stage) > STAGES.indexOf(v.stage)) v.stage = h.stage;
        if (h.endsInSec !== null) v.endsInSec = Math.min(h.endsInSec, v.endsInSec ?? h.endsInSec);
        venues.set(venue, v);
      }
    }
    return [...venues].map(([venue, v]) => ({
      key: heldVenueKey(this.chainId, venue, v.stage),
      id: `venue=${venue}`,
      detail:
        `${[...v.states].join(', ')}; ${v.loans.length} forced sale${v.loans.length === 1 ? '' : 's'} held, ` +
        (v.endsInSec === null ? 'with no end until this is put right' : `the first is sent without it in ${hoursMinutes(v.endsInSec)}`),
      group: 'held',
    }));
  }

  /** Send the noted skips, their work bounded by `deadline` (absolute ms).
   *  Nothing noted sends nothing. Never throws. */
  async flush(
    env: Env,
    deadline: number,
    send: typeof sendOpsAlertDigest = sendOpsAlertDigest,
  ): Promise<string> {
    const outcomes: OpsAlertOutcome[] = [];
    for (const [name, d] of Object.entries(DIGESTS)) {
      const entries =
        name === 'held'
          ? this.heldVenues()
          : [...this.entries.values()].filter((e) => e.digest === name).map(({ digest: _, ...e }) => e);
      if (entries.length === 0) continue;
      try {
        outcomes.push(
          // eslint-disable-next-line no-await-in-loop
          await send(
            env,
            (n) => d.header(this.pass, this.chainId, n),
            entries,
            d.footer,
            d.interval,
            undefined,
            this.chainId,
            deadline,
          ),
        );
      } catch {
        outcomes.push('failed');
      }
    }
    return outcomes.length === 0 ? 'suppressed' : [...new Set(outcomes)].join('+');
  }
}

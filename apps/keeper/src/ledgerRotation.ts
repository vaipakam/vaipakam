// apps/keeper/src/ledgerRotation.ts
//
// One rule for every pass the indexer's event ledger nominates work for
// (#2984): the buyback expiry and the prepay-sale offers of `protocolUpkeep`,
// the removed-destination releases of the close-out, the stranded returns of
// the return transport, and the tier-push retry. Each used to carry its own
// copy of the rule below, and each copy was corrected for the same two
// Codex findings separately (#2993 r4, #3002, #3010).
//
// A page a run is read from where the last run stopped, wrapping round, above
// a stored floor every row before which is finished (the Codex #2993 r2 rule:
// a read of the oldest rows only would never reach a later one). The floor
// moves only on a page read from the floor itself, and only past the leading
// rows that are finished at the head AND at the chain's finalized block
// (r4): nothing below the floor is read again, so a row it passes must stay
// finished for good, and only finality guarantees that. At the finalized
// block a row counts only when the row's own event is finalized too (#3002):
// below the event the chain shows the state before it, which can read as
// "nothing to do". A row that nominates nothing is finished at once.
//
// Every storage wait of the rotation stops at the caller's stage cutoff, each
// on its own (runWindow.ts, rule 3): the cursor and ledger reads throw
// `PastRunDeadline` there, as every bounded read does, and a cursor write not
// finished by then is left for the next run, which reads the same page again
// or leaves the floor where it is. The caller's own reads of what the page
// nominates carry the cutoff themselves and keep the batches they finished.

import { boundedCall } from './passReader';
import type { EventLedger, LateLedger, LedgerPos, LedgerRow } from './eventLedger';
import { decodePos, encodePos, LOG_END, posAfter, rowFinalized } from './eventLedger';
import { finalFloor, type FinalBlock, type ScanCursors } from './scanCursors';

/** What a pass reads its rotation with. */
export interface RotationSpec<K> {
  ledger: EventLedger;
  cursors: ScanCursors;
  chainId: number;
  kinds: readonly string[];
  /** Cursor items: the floor, and where the next page starts. */
  floorItem: string;
  nextItem: string;
  /** Rows a run. */
  limit: number;
  /** What a row nominates, or null when it names nothing usable. */
  nominee: (row: LedgerRow) => K | null;
  /** A nominee's identity, so several rows naming it are read once. */
  id: (k: K) => string;
  /** No storage wait of the rotation runs past this. */
  cutoff: number;
  /** For kinds a vault emits: their rows can arrive after the floor passed
   *  their blocks, so the floor goes back to below every range that arrived
   *  late. `item` is the cursor of the last such range taken into account. */
  late?: { ledger: LateLedger; item: string };
}

/** Late ranges taken into account a run. */
const LATE_RANGES = 50;

/** The floor, put back below each range that arrived since the last run; null
 *  when those ranges cannot be read. The floor is written before the ranges
 *  are marked as seen, so a run cut between the two does this again. */
async function floorBelowLate<K>(spec: RotationSpec<K>, floor: LedgerPos | null, seen: string | undefined): Promise<{ floor: LedgerPos | null } | null> {
  if (!spec.late) return { floor };
  const { ledger, item } = spec.late;
  const ranges = await boundedCall(spec.cutoff, 'the ranges that arrived late', () => ledger.lateRanges(spec.chainId, Number(seen ?? 0), LATE_RANGES));
  if (ranges === null) return null;
  if (ranges.length === 0) return { floor };
  const low = Math.min(...ranges.map((r) => r.from));
  const lowered = floor !== null && floor.block >= low ? { block: Math.max(0, low - 1), log: LOG_END } : floor;
  await boundedCall(spec.cutoff, 'the ledger floor', async () => {
    if (lowered !== floor) await spec.cursors.put(spec.floorItem, encodePos(lowered!));
    await spec.cursors.put(item, String(ranges[ranges.length - 1].id));
  }).catch(() => undefined);
  return { floor: lowered };
}

/** One run's page of a rotation. */
export interface LedgerRotation<K> {
  rows: readonly LedgerRow[];
  /** What each row nominates, by position (null: nothing). */
  named: readonly (K | null)[];
  /** The distinct nominees of the page, in order of first appearance. */
  nominees: K[];
  /**
   * Move the floor past the leading finished rows, when this page was read
   * from the floor. `doneAtHead` says whether a nominee is finished on the
   * reads this run made; `doneAtFinal` reads the nominees of the rows the
   * head would pass whose events are finalized, at `block`, and says which
   * are finished there. Neither is asked about a row that nominates nothing.
   */
  liftFloor(
    finalized: () => Promise<FinalBlock | null>,
    doneAtHead: (k: K) => boolean,
    doneAtFinal: (ks: readonly K[], block: FinalBlock) => Promise<(k: K) => boolean>,
  ): Promise<void>;
}

/** This run's page, with the next-page cursor already stored; null when the
 *  ledger cannot be read (the caller says so in its own words). Throws
 *  `PastRunDeadline` when its cursors or page are not read by the cutoff. */
export async function readLedgerRotation<K>(spec: RotationSpec<K>): Promise<LedgerRotation<K> | null> {
  const { cursors } = spec;
  const stored = await boundedCall(spec.cutoff, 'the ledger cursors', () => cursors.get([spec.floorItem, spec.nextItem, ...(spec.late ? [spec.late.item] : [])]));
  const base = await floorBelowLate(spec, decodePos(stored.get(spec.floorItem)), spec.late && stored.get(spec.late.item));
  if (base === null) return null;
  const floor = base.floor;
  const next = decodePos(stored.get(spec.nextItem));
  const start = next !== null && (floor === null || posAfter(next, floor)) ? next : floor;
  const page = await boundedCall(spec.cutoff, 'the event ledger', () => spec.ledger.page(spec.chainId, spec.kinds, start, spec.limit));
  if (page === null) return null;
  const last = page.rows[page.rows.length - 1];
  // Past the last page the next run starts at the floor again.
  const nextPos = page.more && last !== undefined ? encodePos(last) : '';
  // Unwritten by the cutoff, the next run reads this page again.
  if (nextPos !== (stored.get(spec.nextItem) ?? '')) {
    await boundedCall(spec.cutoff, 'the ledger rotation', () => cursors.put(spec.nextItem, nextPos)).catch(() => undefined);
  }

  const rows = page.rows;
  const named = rows.map((row) => spec.nominee(row));
  const byId = new Map<string, K>();
  for (const k of named) if (k !== null && !byId.has(spec.id(k))) byId.set(spec.id(k), k);
  const distinct = (ks: readonly K[]) => {
    const m = new Map<string, K>();
    for (const k of ks) if (!m.has(spec.id(k))) m.set(spec.id(k), k);
    return [...m.values()];
  };

  return {
    rows,
    named,
    nominees: [...byId.values()],
    async liftFloor(finalized, doneAtHead, doneAtFinal) {
      if (start !== floor) return;
      const positions = rows.map((_, i) => i);
      const n = await finalFloor(0, positions, (i) => named[i] === null || doneAtHead(named[i]!), finalized, async (passed, block) => {
        const live = passed.filter((i) => named[i] !== null && rowFinalized(rows[i], block));
        const isDone = live.length === 0 ? () => false : await doneAtFinal(distinct(live.map((i) => named[i]!)), block);
        return new Set(passed.filter((i) => named[i] === null || (rowFinalized(rows[i], block) && isDone(named[i]!))));
      });
      // Unwritten by the cutoff, the floor stays where it is.
      if (n > 0) await boundedCall(spec.cutoff, 'the ledger floor', () => cursors.put(spec.floorItem, encodePos(rows[n - 1]))).catch(() => undefined);
    },
  };
}

/** The golden ratio's fractional part, the stride of `attemptOrder`. */
const GOLDEN = (Math.sqrt(5) - 1) / 2;

/**
 * The order to try a page's `n` nominees in on run `visit`: every position
 * once, starting at a point that moves round the page from run to run.
 *
 * A page is read from where the last run stopped, but a short queue fits in
 * one page, so every run reads the same page. A loop that tried it from the
 * top each run would spend its time on the same leading rows (a send refused
 * in simulation uses no share of sends, only time) and could never reach a
 * row further down. Starting each run elsewhere shares the time out. The
 * starts follow the golden-ratio sequence, which spreads successive starts
 * evenly over the page however long it is, so a row behind k slow attempts
 * gets an early turn within about n/k runs rather than n. Deterministic per
 * run, and needs no stored state.
 */
export function attemptOrder(n: number, visit: number): number[] {
  if (n <= 0) return [];
  const v = Math.abs(Math.trunc(visit));
  const start = Math.min(n - 1, Math.floor(((v * GOLDEN) % 1) * n));
  return Array.from({ length: n }, (_, j) => (start + j) % n);
}

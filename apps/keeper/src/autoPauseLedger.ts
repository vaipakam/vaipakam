/**
 * #4190 signal 4 — which vaults the vault pass reads, and in what order.
 *
 * Every user vault keeps its own record of each ERC-20 holding (`VaultLedger`:
 * tracked, liened, held). Reading every vault every minute does not scale, so
 * each run takes two queues, one vault from each in turn, so neither holds
 * back the other:
 *
 *   - the vaults that moved since they were last read: an indexed activity row
 *     names the vault's owner or the vault itself, the earliest first, at most
 *     `MOVED_PER_RUN` a run;
 *   - a slice of the rolling sweep over every vault, sized by the time since
 *     the last run so the sweep completes within 12 hours (`sweepBudget`),
 *     well inside the 24 hours the design allows.
 *
 * A run stops when its time is spent (`autoPauseVaults.ts`). Each queue then
 * keeps its place, and the next run goes on from there: no vault is passed
 * over because a run was short. The vaults with an open signal-4 row are read
 * first of all, by the vault pass itself.
 *
 * The sweep's age is how long since its last pass completed (since it began
 * when no pass has completed yet); the run alerts past 24 hours. Marks:
 *
 *   ledger-moved-block   the block moved vaults are read through; with
 *                        `:<vault>`, also the vaults up to that one in the
 *                        block after it
 *   sweep-offset         where the sweep's next slice starts
 *   sweep-started        when the current pass began (unix s)
 *   sweep-completed      when the last pass completed (unix s)
 *
 * The indexed rows only say which vaults to look at sooner; a vault the
 * index misses is still read by the sweep.
 */
import type { Address } from 'viem';

/** A vault an activity row names, and the first block of the range that does. */
export interface MovedVault {
  vault: Address;
  block: number;
}

/** The vaults the shared database knows of, by network. */
export interface VaultSource {
  /**
   * Vaults named by activity rows in `(afterBlock, toBlock]`, each with the
   * first block there that names it, by block then vault, at most `limit`.
   * What the first block (`afterBlock + 1`) says of vaults up to `doneVault` is
   * left out; a later block that names one of them still counts.
   */
  movedVaults(chainId: number, afterBlock: number, doneVault: string, toBlock: number, limit: number): Promise<MovedVault[]>;
  /** The newest activity block indexed for the network, or null. */
  latestActivityBlock(chainId: number): Promise<number | null>;
  vaultCount(chainId: number): Promise<number>;
  /** Vaults in a fixed order, a page at a time. */
  vaultsPage(chainId: number, offset: number, limit: number): Promise<Address[]>;
  /** The ERC-20 assets the vault's own account has a loan, an offer on the book, an Auto-lend slot or a lending balance in. */
  vaultAssets(chainId: number, vault: Address): Promise<Address[]>;
}

export interface LedgerMarks {
  get(chainId: number, name: string): Promise<string | null>;
  set(chainId: number, name: string, value: string): Promise<void>;
}

/** Vaults to sweep for each minute since the last run: 5 to 200, a pass within 12 h. */
export function sweepBudget(vaultCount: number, minutes = 1): number {
  return Math.min(200, Math.max(5, Math.ceil(vaultCount / 720))) * minutes;
}

/** The most minutes one slice makes up for: a longer gap is downtime. */
const SWEEP_CATCH_UP_MIN = 10;

/** Moved vaults read in one run. */
export const MOVED_PER_RUN = 100;

export interface LedgerQueue {
  vaultCount: number;
  /** Seconds since the sweep last completed a pass (or began, before the first). */
  sweepAgeSec: number;
  /** The next vault to read, or null when this run's share is done. */
  next(): Address | null;
  /** The vault `next` gave last was read. */
  done(): void;
  /** Keep both queues' places. */
  save(nowSec: number): Promise<void>;
}

export async function openLedgerQueue(deps: { chainId: number; marks: LedgerMarks; source: VaultSource; nowSec: number; sinceLastRunSec: number }): Promise<LedgerQueue> {
  const { chainId, marks, source, nowSec } = deps;

  const latest = await source.latestActivityBlock(chainId);
  const movedMark = await marks.get(chainId, 'ledger-moved-block');
  let place = movedMark;
  let moved: MovedVault[] = [];
  let whole = true; // whether `moved` is every vault that moved
  if (latest !== null) {
    if (movedMark === null) {
      // The first run starts at the newest block; the sweep covers the rest.
      place = String(latest);
    } else {
      const [after, doneVault = ''] = movedMark.split(':');
      if (latest > Number(after)) {
        moved = await source.movedVaults(chainId, Number(after), doneVault, latest, MOVED_PER_RUN);
        whole = moved.length < MOVED_PER_RUN;
        if (moved.length === 0) place = String(latest);
      }
    }
  }

  const count = await source.vaultCount(chainId);
  let offset = Number((await marks.get(chainId, 'sweep-offset')) ?? '0');
  // The vault set can shrink only on a fresh deploy; start the pass again.
  if (offset >= count) offset = 0;
  const started = Number((await marks.get(chainId, 'sweep-started')) ?? String(nowSec));
  const completed = Number((await marks.get(chainId, 'sweep-completed')) ?? '0');
  const minutes = Math.min(SWEEP_CATCH_UP_MIN, Math.max(1, Math.ceil(deps.sinceLastRunSec / 60)));
  const slice = count === 0 ? [] : await source.vaultsPage(chainId, offset, sweepBudget(count, minutes));

  let m = 0;
  let s = 0;
  let last: 'moved' | 'sweep' = 'sweep';
  return {
    vaultCount: count,
    sweepAgeSec: nowSec - (completed > 0 ? completed : started),
    next() {
      const movedLeft = m < moved.length;
      const sweepLeft = s < slice.length;
      if (!movedLeft && !sweepLeft) return null;
      last = movedLeft && (last === 'sweep' || !sweepLeft) ? 'moved' : 'sweep';
      return (last === 'moved' ? moved[m].vault : slice[s]).toLowerCase() as Address;
    },
    done() {
      if (last === 'sweep') {
        s += 1;
        return;
      }
      const read = moved[m];
      m += 1;
      // The blocks before this vault's are read whole, and this one up to it.
      place = m === moved.length && whole ? String(latest) : `${read.block - 1}:${read.vault.toLowerCase()}`;
    },
    async save(at) {
      if (place !== null && place !== movedMark) await marks.set(chainId, 'ledger-moved-block', place);
      if (offset + s >= count) {
        await marks.set(chainId, 'sweep-completed', String(at));
        await marks.set(chainId, 'sweep-offset', '0');
        await marks.set(chainId, 'sweep-started', String(at));
      } else {
        await marks.set(chainId, 'sweep-offset', String(offset + s));
        await marks.set(chainId, 'sweep-started', String(started));
      }
    },
  };
}

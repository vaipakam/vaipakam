/**
 * #4190 signal 4 — which vaults the watcher reads each run.
 *
 * Every user vault keeps its own record of each ERC-20 holding (`VaultLedger`:
 * tracked, liened, held). Reading every vault every minute does not scale, so
 * each run reads:
 *
 *   - the vaults that moved since the last run: an indexed activity row names
 *     the vault's owner or the vault itself, from the block after the cursor;
 *   - every vault with an open signal-4 row, so a reading that held once is
 *     confirmed on the next run;
 *   - a slice of the rolling sweep over every vault, sized so the sweep
 *     completes within 12 hours at one run a minute (`sweepBudget`), well
 *     inside the 24 hours the design allows.
 *
 * The sweep's age is how long since its last pass completed (since it began
 * when no pass has completed yet); the run alerts past 24 hours. Marks:
 *
 *   ledger-moved-block   the last activity block read for moved vaults
 *   sweep-offset         where the sweep's next slice starts
 *   sweep-started        when the current pass began (unix s)
 *   sweep-completed      when the last pass completed (unix s)
 *
 * The indexed rows only say which vaults to look at sooner; a vault the
 * index misses is still read by the sweep.
 */
import type { Address } from 'viem';

/** The vaults the shared database knows of, by network. */
export interface VaultSource {
  /** Vaults named by activity rows in `(afterBlock, toBlock]`. */
  movedVaults(chainId: number, afterBlock: number, toBlock: number): Promise<Address[]>;
  /** The newest activity block indexed for the network, or null. */
  latestActivityBlock(chainId: number): Promise<number | null>;
  vaultCount(chainId: number): Promise<number>;
  /** Vaults in a fixed order, a page at a time. */
  vaultsPage(chainId: number, offset: number, limit: number): Promise<Address[]>;
}

export interface LedgerMarks {
  get(chainId: number, name: string): Promise<string | null>;
  set(chainId: number, name: string, value: string): Promise<void>;
}

/** Sweep slices of at least 5 and at most 200 vaults, a pass within 12 h. */
export function sweepBudget(vaultCount: number): number {
  return Math.min(200, Math.max(5, Math.ceil(vaultCount / 720)));
}

export interface LedgerPlan {
  vaults: Address[];
  vaultCount: number;
  /** Seconds since the sweep last completed a pass (or began, before the first). */
  sweepAgeSec: number;
  /** Move the marks on; called once this run's reads are done. */
  commit(): Promise<void>;
}

export async function planLedgerReads(deps: {
  chainId: number;
  marks: LedgerMarks;
  source: VaultSource;
  openVaults: Address[];
  nowSec: number;
}): Promise<LedgerPlan> {
  const { chainId, marks, source, nowSec } = deps;
  const pending: [string, string][] = [];

  const latest = await source.latestActivityBlock(chainId);
  const movedMark = await marks.get(chainId, 'ledger-moved-block');
  let moved: Address[] = [];
  if (latest !== null) {
    // The first run starts at the newest block; the sweep covers the rest.
    const after = movedMark === null ? latest : Number(movedMark);
    if (latest > after) moved = await source.movedVaults(chainId, after, latest);
    pending.push(['ledger-moved-block', String(latest)]);
  }

  const count = await source.vaultCount(chainId);
  let offset = Number((await marks.get(chainId, 'sweep-offset')) ?? '0');
  // The vault set can shrink only on a fresh deploy; start the pass again.
  if (offset >= count) offset = 0;
  const started = Number((await marks.get(chainId, 'sweep-started')) ?? String(nowSec));
  const completed = Number((await marks.get(chainId, 'sweep-completed')) ?? '0');
  const slice = count === 0 ? [] : await source.vaultsPage(chainId, offset, sweepBudget(count));
  const nextOffset = offset + slice.length;
  if (nextOffset >= count) {
    pending.push(['sweep-completed', String(nowSec)], ['sweep-offset', '0'], ['sweep-started', String(nowSec)]);
  } else {
    pending.push(['sweep-offset', String(nextOffset)], ['sweep-started', String(started)]);
  }

  const seen = new Set<string>();
  const vaults: Address[] = [];
  for (const v of [...deps.openVaults, ...moved, ...slice]) {
    const k = v.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    vaults.push(k as Address);
  }
  return {
    vaults,
    vaultCount: count,
    sweepAgeSec: nowSec - (completed > 0 ? completed : started),
    async commit() {
      for (const [name, value] of pending) await marks.set(chainId, name, value);
    },
  };
}

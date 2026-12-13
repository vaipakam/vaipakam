/**
 * One chain's check (#4430): pin a block, read both sides there, compare, and
 * carry the result into a status the next run reads back.
 */
import { compareActivityRow, chainBook, compareAutoLend, compareLoans, compareOffers, pairKey, type ChainLoanView } from './compare';
import { confirmed, track, type TrackedFinding } from './debounce';
import { IndexReadFailure } from './indexApi';
import { checkpointHours, OVERDUE_FLAGS, overdueFindings, pastGrace, type OverdueCounts } from './overdue';
import { choosePin } from './pin';
import { RpcFailure, stateGone } from './rpc';
import type { ChainLoan, ChainReader, ChainSlot, Finding, IndexActivityRow, IndexApi, IndexChainHealth, IndexLoan } from './types';

/** Activity rows read back from the index per run, and how many are checked. */
export const ACTIVITY_WINDOW = 400;
export const ACTIVITY_SAMPLE = 8;

export interface ChainStatus {
  chainId: number;
  name: string;
  checkedAt: string;
  block: { number: string | null; source: 'index' | 'latest' | null; indexLastBlock: number | null; indexAgeSeconds: number | null };
  /** What was compared; null when the chain was not checked this run. */
  checked: { openLoans: number; openOffers: number; autoLendPairs: number; activityRows: number } | null;
  overdue: OverdueCounts | null;
  /** Parts this run could not compare, each with why. */
  unchecked: string[];
  findings: TrackedFinding[];
  /** Keys of the findings seen in this run and the one before: these alert. */
  confirmed: string[];
  /** Activity rows that differed, checked again next run whatever the sample. */
  activityRecheck: IndexActivityRow[];
  /** The public status line. */
  line: string;
}

export interface ChainCheckInput {
  chainId: number;
  name: string;
  diamond: string;
  chain: ChainReader;
  index: IndexApi;
  health: IndexChainHealth | undefined;
  /** The keeper passes the chain's settings arm. */
  armed: ReadonlySet<string>;
  previous: ChainStatus | null;
  now: string;
  random?: () => number;
}

function sample<T>(rows: readonly T[], n: number, random: () => number): T[] {
  const remaining = [...rows];
  const out: T[] = [];
  while (out.length < n && remaining.length > 0) out.push(remaining.splice(Math.floor(random() * remaining.length), 1)[0] as T);
  return out;
}

/** A failure as one short line: never a URL (the clients keep none), never a stack. */
function describe(e: unknown): string {
  const m = e instanceof RpcFailure || e instanceof IndexReadFailure ? e.message : e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error';
  return (m.split('\n')[0] ?? '').slice(0, 300);
}

export async function checkChain(i: ChainCheckInput): Promise<ChainStatus> {
  const random = i.random ?? Math.random;
  const previousFindings = i.previous?.findings ?? [];
  const base = {
    chainId: i.chainId,
    name: i.name,
    checkedAt: i.now,
    block: { number: null, source: null, indexLastBlock: i.health?.lastBlock ?? null, indexAgeSeconds: i.health?.ageSeconds ?? null },
  } satisfies Partial<ChainStatus>;

  // A run that cannot compare keeps the last run's findings as they were: it
  // neither confirms nor clears anything it did not look at.
  const notChecked = (why: string): ChainStatus => ({
    ...base,
    checked: null,
    overdue: null,
    unchecked: [why],
    findings: previousFindings,
    confirmed: [],
    activityRecheck: i.previous?.activityRecheck ?? [],
    line: `${i.name}: not checked this run (${why})`,
  });

  let latest: bigint;
  try {
    latest = (await i.chain.latest()).number;
  } catch (e) {
    return notChecked(`the checker's node: ${describe(e)}`);
  }
  const pin = choosePin(i.chainId, i.health, latest);
  if ('unchecked' in pin) return notChecked(pin.unchecked);
  const at = pin.block;
  const block = { ...base.block, number: String(at), source: pin.source };

  const findings: Finding[] = pin.finding ? [pin.finding] : [];
  const unchecked: string[] = [];
  let now: bigint;
  let chainLoanIds: bigint[] | 'too-many';
  try {
    now = await i.chain.blockTimestamp(at);
    chainLoanIds = await i.chain.activeLoanIds(at);
  } catch (e) {
    if (stateGone(e)) return { ...notChecked(`the checker's node does not serve block ${at}`), block };
    return { ...notChecked(describe(e)), block };
  }

  let openLoans = 0;
  let openOffers = 0;
  let autoLendPairs = 0;
  let activityRows = 0;
  const counts: OverdueCounts = { grace: null, periodic: null, checkpoint: null };
  const activityRecheck: IndexActivityRow[] = [];
  const active: ChainLoanView[] = [];
  let loansRead = false;

  // Each part is read on its own: a part the chain or the index cannot answer
  // (a Diamond that predates a read, a route the indexer does not serve) is
  // recorded as a part not checked, and the other parts still run. A node that
  // no longer holds the pinned block stops the whole chain, since no part can
  // then be read at the same block.
  let blockGone = false;
  async function part(name: string, fn: () => Promise<void>): Promise<void> {
    if (blockGone) return;
    try {
      await fn();
    } catch (e) {
      if (stateGone(e)) {
        blockGone = true;
        return;
      }
      findings.push({ key: `unchecked:${i.chainId}:${name}`, kind: 'unchecked', text: `${name} not checked: ${describe(e)}` });
    }
  }

  await part('loans', async () => {
    const chainOpen: ChainLoanView[] = [];
    if (chainLoanIds === 'too-many') {
      unchecked.push('loans: more open loans than one run reads');
      return;
    }
    for (const id of chainLoanIds) {
      const loan = await i.chain.loan(at, id);
      chainOpen.push({ loan, lenderHolder: await i.chain.ownerOf(at, loan.lenderTokenId), borrowerHolder: await i.chain.ownerOf(at, loan.borrowerTokenId) });
    }
    const indexActive = await i.index.activeLoans(i.chainId);
    const indexActiveIds = new Set(indexActive.map((l) => Number(l.loanId)));
    const indexById = new Map<number, IndexLoan | null>();
    for (const v of chainOpen) {
      const id = Number(v.loan.id);
      if (!indexActiveIds.has(id)) indexById.set(id, await i.index.loan(i.chainId, id));
    }
    const chainOpenIds = new Set(chainOpen.map((v) => Number(v.loan.id)));
    const chainById = new Map<number, ChainLoan>();
    for (const id of indexActiveIds) if (!chainOpenIds.has(id)) chainById.set(id, await i.chain.loan(at, BigInt(id)));
    findings.push(...compareLoans({ chainId: i.chainId, chainOpen, indexActive, indexById, chainById }));
    openLoans = chainOpen.length;
    active.push(...chainOpen.filter((v) => v.loan.status === 0));
    loansRead = true;
  });

  // ── Overdue steps, from the chain alone ─────────────────────────────────
  await part('overdue steps', async () => {
    // Counted over the open loans the loans part read; with none read, no
    // count is given rather than a zero that was never measured.
    if (!loansRead) return;
    if (i.armed.has(OVERDUE_FLAGS.grace)) {
      let n = 0;
      for (const v of active) if (pastGrace(now, await i.chain.graceEnd(at, v.loan.id))) n++;
      counts.grace = n;
    }
    if (i.armed.has(OVERDUE_FLAGS.periodic)) {
      let n = 0;
      for (const v of active) {
        const due = await i.chain.periodicDue(at, v.loan.id);
        if (due && pastGrace(now, due.graceEndsAt)) n++;
      }
      counts.periodic = n;
    }
    if (i.armed.has(OVERDUE_FLAGS.checkpoint)) {
      const assets = new Set<string>();
      for (const v of active) {
        if (v.loan.assetType === 0 && v.loan.collateralAssetType === 0) {
          assets.add(v.loan.principalAsset.toLowerCase());
          assets.add(v.loan.collateralAsset.toLowerCase());
        }
      }
      const [h1, h2] = checkpointHours(now);
      let n = 0;
      for (const a of assets) {
        if ((await i.chain.checkpoint(at, a, h1)) === 0n && (await i.chain.checkpoint(at, a, h2)) === 0n && (await i.chain.priceReads(at, a))) n++;
      }
      counts.checkpoint = n;
    }
    findings.push(...overdueFindings(i.chainId, counts));
  });

  await part('offers', async () => {
    const chainOffers = await i.chain.activeOfferIds(at);
    if (chainOffers === 'too-many') {
      unchecked.push('offers: more open offers than one run reads');
      return;
    }
    findings.push(...compareOffers(i.chainId, chainOffers, await i.index.activeOfferIds(i.chainId)));
    openOffers = chainOffers.length;
  });

  await part('Auto-lend', async () => {
    const funded = await i.chain.fundedBalances(at);
    if (funded === 'too-many') {
      unchecked.push('Auto-lend: more funded balances than one run reads');
      return;
    }
    const slots: ChainSlot[] = [];
    for (const f of funded) slots.push(...(await i.chain.ownerAssetSlots(at, f.owner, f.lendingAsset)));
    for (const [pair, chainSide] of chainBook(slots, funded)) {
      const [lending, collateral] = pair.split('/') as [string, string];
      const answer = await i.index.lendBook(i.chainId, lending, collateral);
      if (answer === 'not-served') {
        unchecked.push('Auto-lend: the indexer does not serve its lend book route');
        return;
      }
      const r = compareAutoLend(i.chainId, pairKey(lending, collateral), chainSide, answer);
      findings.push(...r.findings);
      if (r.unchecked) unchecked.push(r.unchecked);
      else autoLendPairs++;
    }
    unchecked.push('Auto-lend: the active slot count is not compared (the chain lists only slots whose owner can fund a fill)');
  });

  await part('activity', async () => {
    const rows = (await i.index.activity(i.chainId, ACTIVITY_WINDOW)).filter((r) => BigInt(r.blockNumber) <= at);
    const again = (i.previous?.activityRecheck ?? []).filter((r) => BigInt(r.blockNumber) <= at);
    const seen = new Set(again.map((r) => `${r.txHash.toLowerCase()}:${r.logIndex}`));
    const picked = [...again, ...sample(rows.filter((r) => !seen.has(`${r.txHash.toLowerCase()}:${r.logIndex}`)), ACTIVITY_SAMPLE, random)];
    for (const row of picked) {
      const v = compareActivityRow(i.chainId, row, await i.chain.receiptLog(row.txHash, row.logIndex), i.diamond);
      if ('finding' in v) {
        findings.push(v.finding);
        activityRecheck.push(row);
      } else if ('unchecked' in v) {
        unchecked.push(v.unchecked);
      }
      activityRows++;
    }
  });

  if (blockGone) return { ...notChecked(`the checker's node does not serve block ${at}`), block };

  const tracked = track(previousFindings, findings, i.now);
  const sure = confirmed(tracked);
  const line =
    tracked.length === 0
      ? `${i.name}: the index matches the chain at block ${at}`
      : `${i.name}: ${tracked.length} difference${tracked.length === 1 ? '' : 's'} at block ${at}, ${sure.length} seen twice running`;
  return {
    ...base,
    block,
    checked: { openLoans, openOffers, autoLendPairs, activityRows },
    overdue: counts,
    unchecked,
    findings: tracked,
    confirmed: sure.map((f) => f.key),
    activityRecheck,
    line,
  };
}

/**
 * One chain's check (#4430): pin a block, read both sides there, compare, and
 * carry the result into a status the next run reads back.
 */
import { activityKey, compareActivityRow, chainBook, compareAutoLend, compareLoans, compareOffers, isPair, pairKey, type ChainLoanView } from './compare';
import { confirmed, track, type TrackedFinding } from './debounce';
import { checkpointHours, OVERDUE_FLAGS, overdueFindings, pastGrace, type OverdueCounts, type OverdueKind } from './overdue';
import { BASKET_SLOT_COLLATERAL } from '@vaipakam/lib/lendBookAnswer';
import { IndexReadFailure } from './indexApi';
import { choosePin, type BlockTime, type Pin } from './pin';
import { stateGone, statedText } from '@vaipakam/lib/nodeRpc';
import type { ChainLoan, ChainReader, ChainSlot, Finding, IndexActivityRow, IndexApi, IndexChainHealth, IndexLendBook, IndexLoan } from './types';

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
  /** Where the activity rows that differed are, checked again next run (as the
   *  index then holds them) whatever the sample. */
  activityRecheck: ActivityRef[];
  /** The Auto-lend pairs compared, carried so a pair whose chain capital is
   *  gone is still compared (against none) next run. */
  autoLendPairs: string[];
  /** The public status line. */
  line: string;
}

/** One activity row to read again: where it is, and the difference it carries. */
export interface ActivityRef {
  key: string;
  blockNumber: number;
  logIndex: number;
}

export interface ChainCheckInput {
  chainId: number;
  name: string;
  diamond: string;
  /** The chain's position token: its events are platform activity too. */
  positionNft: string;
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

/**
 * The status of a chain this run compared nothing on, whatever the reason: no
 * node configured, a node that does not answer, a block it does not hold.
 * Nothing was compared, so nothing recovered: every difference stands as it
 * was, carried, the confirmed ones stay open, and what the next run must read
 * again is kept.
 */
export function notChecked(
  chain: Pick<ChainStatus, 'chainId' | 'name' | 'checkedAt'> & { block?: ChainStatus['block'] },
  previous: ChainStatus | null,
  why: string,
): ChainStatus {
  const differences = (previous?.findings ?? []).filter((f) => f.kind !== 'unchecked');
  return {
    chainId: chain.chainId,
    name: chain.name,
    checkedAt: chain.checkedAt,
    block: chain.block ?? { number: null, source: null, indexLastBlock: null, indexAgeSeconds: null },
    checked: null,
    overdue: null,
    unchecked: [why],
    findings: differences.map((f) => ({ ...f, carried: true as const })),
    confirmed: confirmed(differences).map((f) => f.key),
    activityRecheck: previous?.activityRecheck ?? [],
    autoLendPairs: previous?.autoLendPairs ?? [],
    line: `${chain.name}: not checked this run (${why})`,
  };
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

  const blind = (why: string, block: ChainStatus['block'] = base.block): ChainStatus => notChecked({ ...base, block }, i.previous, why);

  let latest: BlockTime;
  try {
    latest = await i.chain.latest();
  } catch (e) {
    return blind(`the checker's node: ${statedText(e)}`);
  }
  let pin: Pin;
  try {
    pin = await choosePin(i.chainId, i.health, latest, (b) => i.chain.blockTimestamp(b));
  } catch (e) {
    const asked = { ...base.block, number: String(i.health?.lastBlock ?? ''), source: 'index' as const };
    return blind(stateGone(e) ? `the checker's node does not serve block ${asked.number}` : statedText(e), asked);
  }
  if ('unchecked' in pin) return blind(pin.unchecked);
  const at = pin.block;
  const now = pin.timestamp;
  const block = { ...base.block, number: String(at), source: pin.source };

  const findings: Finding[] = pin.finding ? [pin.finding] : [];
  const unchecked: string[] = [];
  // Facts about what a part does not compare by design: stated, never counted as a gap.
  const notes: string[] = [];

  let openLoans = 0;
  let openOffers = 0;
  let autoLendPairCount = 0;
  let activityRows = 0;
  const counts: OverdueCounts = { grace: null, periodic: null, checkpoint: null };
  const activityRecheck: ActivityRef[] = [];
  // The previous run's pairs stand until this run's Auto-lend part completes.
  let autoLendPairs: string[] = [...(i.previous?.autoLendPairs ?? [])];
  const active: ChainLoanView[] = [];
  let loansRead = false;
  // Each open loan's collateral legs as the index gives them, for the baskets.
  const indexLegs = new Map<number, IndexLoan['collateralLegs']>();

  // Each part is read on its own: a part the chain or the index cannot answer
  // (a Diamond that predates a read, a route the indexer does not serve) is
  // recorded as a part not checked, and the other parts still run. A node that
  // no longer holds the pinned block stops the whole chain, since no part can
  // then be read at the same block.
  let blockGone = false;
  // Key prefixes of the differences this run did not compare again: the last
  // run's differences under them are carried, not cleared (debounce.track).
  const notCompared: string[] = [];
  async function part(name: string, prefix: string, fn: () => Promise<void>): Promise<void> {
    if (blockGone) return;
    try {
      await fn();
    } catch (e) {
      if (stateGone(e)) {
        blockGone = true;
        return;
      }
      notCompared.push(prefix);
      findings.push({ key: `unchecked:${i.chainId}:${name}`, kind: 'unchecked', text: `${name} not checked: ${statedText(e)}` });
    }
  }

  await part('loans', `loan:${i.chainId}:`, async () => {
    const chainOpen: ChainLoanView[] = [];
    const chainLoanIds = await i.chain.activeLoanIds(at);
    if (chainLoanIds === 'too-many') {
      unchecked.push('loans: more open loans than one run reads');
      notCompared.push(`loan:${i.chainId}:`);
      return;
    }
    const chainListedNoRecord: number[] = [];
    for (const id of chainLoanIds) {
      const loan = await i.chain.loan(at, id);
      if (loan === null) {
        chainListedNoRecord.push(Number(id));
        continue;
      }
      chainOpen.push({ loan, lenderHolder: await i.chain.ownerOf(at, loan.lenderTokenId), borrowerHolder: await i.chain.ownerOf(at, loan.borrowerTokenId) });
    }
    const indexActive = await i.index.activeLoans(i.chainId);
    const indexActiveIds = new Set(indexActive.map((l) => Number(l.loanId)));
    for (const l of indexActive) indexLegs.set(Number(l.loanId), l.collateralLegs);
    const indexById = new Map<number, IndexLoan | null>();
    for (const v of chainOpen) {
      const id = Number(v.loan.id);
      if (!indexActiveIds.has(id)) indexById.set(id, await i.index.loan(i.chainId, id));
    }
    const chainOpenIds = new Set(chainOpen.map((v) => Number(v.loan.id)));
    const chainById = new Map<number, ChainLoan | null>();
    for (const id of indexActiveIds) if (!chainOpenIds.has(id)) chainById.set(id, await i.chain.loan(at, BigInt(id)));
    findings.push(...compareLoans({ chainId: i.chainId, chainOpen, indexActive, indexById, chainById, chainListedNoRecord }));
    openLoans = chainOpen.length;
    active.push(...chainOpen.filter((v) => v.loan.status === 0));
    loansRead = true;
  });

  // ── Overdue steps, from the chain alone ─────────────────────────────────
  // Each kind is its own part, with its own key and its own carry-forward:
  // one read that fails leaves what the others counted in full.
  async function overduePart(kind: OverdueKind, name: string, fn: () => Promise<number | null>): Promise<void> {
    const key = `overdue:${i.chainId}:${kind}`;
    // Counted over the open loans the loans part read; with none read, no
    // count is given rather than a zero that was never measured.
    if (!loansRead) {
      notCompared.push(key);
      return;
    }
    if (!i.armed.has(OVERDUE_FLAGS[kind])) return;
    await part(name, key, async () => {
      counts[kind] = await fn();
      findings.push(...overdueFindings(i.chainId, { grace: null, periodic: null, checkpoint: null, [kind]: counts[kind] }));
    });
  }

  await overduePart('grace', 'overdue grace steps', async () => {
    let n = 0;
    for (const v of active) if (pastGrace(now, await i.chain.graceEnd(at, v.loan.id))) n++;
    return n;
  });
  await overduePart('periodic', 'overdue interest steps', async () => {
    let n = 0;
    for (const v of active) {
      const due = await i.chain.periodicDue(at, v.loan.id);
      if (due && pastGrace(now, due.graceEndsAt)) n++;
    }
    return n;
  });
  await overduePart('checkpoint', 'missing price records', async () => {
    const assets = new Set<string>();
    let basketsUnread = 0;
    for (const v of active) {
      if (v.loan.assetType !== 0 || v.loan.collateralAssetType !== 0) continue;
      assets.add(v.loan.principalAsset.toLowerCase());
      if (v.loan.collateralAsset.toLowerCase() !== BASKET_SLOT_COLLATERAL.toLowerCase()) {
        assets.add(v.loan.collateralAsset.toLowerCase());
        continue;
      }
      // A basket loan records no single collateral: its legs are the index's.
      const legs = indexLegs.get(Number(v.loan.id));
      if (legs?.state === 'read' && legs.found === 'basket' && legs.legs.length > 0) {
        for (const l of legs.legs) assets.add(l.asset.toLowerCase());
      } else basketsUnread++;
    }
    const [h1, h2] = checkpointHours(now);
    let n = 0;
    for (const a of assets) {
      if ((await i.chain.checkpoint(at, a, h1)) === 0n && (await i.chain.checkpoint(at, a, h2)) === 0n && (await i.chain.priceReads(at, a))) n++;
    }
    if (basketsUnread === 0) return n;
    // Short of the legs, a count of none says nothing: what was found is
    // still reported, and the last run's finding stands otherwise.
    unchecked.push(`missing price records: the basket collateral of ${basketsUnread} loan${basketsUnread === 1 ? '' : 's'} (the index does not give it)`);
    if (n > 0) return n;
    notCompared.push(`overdue:${i.chainId}:checkpoint`);
    return null;
  });

  await part('offers', `offer:${i.chainId}:`, async () => {
    const chainOffers = await i.chain.activeOfferIds(at);
    if (chainOffers === 'too-many') {
      unchecked.push('offers: more open offers than one run reads');
      notCompared.push(`offer:${i.chainId}:`);
      return;
    }
    findings.push(...compareOffers(i.chainId, chainOffers, await i.index.activeOfferIds(i.chainId)));
    openOffers = chainOffers.length;
  });

  await part('Auto-lend', `autolend:${i.chainId}:`, async () => {
    const funded = await i.chain.fundedBalances(at);
    if (funded === 'too-many') {
      unchecked.push('Auto-lend: more funded balances than one run reads');
      notCompared.push(`autolend:${i.chainId}:`);
      return;
    }
    const slots: ChainSlot[] = [];
    for (const f of funded) slots.push(...(await i.chain.ownerAssetSlots(at, f.owner, f.lendingAsset)));
    const pairSlots = slots.filter((s) => isPair(pairKey(s.lendingAsset, s.collateralAsset)));
    const basketSlots = slots.length - pairSlots.length;
    // The lend book answers pairs only, so the index's record of these has no
    // public answer to compare.
    if (basketSlots > 0) unchecked.push(`Auto-lend: ${basketSlots} basket slot${basketSlots === 1 ? '' : 's'} (the lend book answers pairs only)`);
    const book = chainBook(pairSlots, funded);
    // Pairs compared last run stay in: when a pair's last funded slot leaves
    // the chain's list, the index must show none for it either.
    const pairs = new Set([...book.keys(), ...(i.previous?.autoLendPairs ?? []).filter(isPair)]);
    const carry: string[] = [];
    for (const pair of pairs) {
      const chainSide = book.get(pair) ?? { slots: [], balances: new Map<string, bigint>() };
      const [lending, collateral] = pair.split('/') as [string, string];
      let answer: IndexLendBook | 'not-served';
      try {
        answer = await i.index.lendBook(i.chainId, lending, collateral);
      } catch (e) {
        // One pair's answer says nothing about the others. An indexer that
        // gives no answer at all would be asked once per pair, so it ends the
        // part instead.
        if (!(e instanceof IndexReadFailure) || !e.answered) throw e;
        findings.push({ key: `unchecked:${i.chainId}:Auto-lend:${pair}`, kind: 'unchecked', text: `Auto-lend ${pair} not checked: ${statedText(e)}` });
        notCompared.push(`autolend:${i.chainId}:${pair}:`);
        carry.push(pair);
        continue;
      }
      if (answer === 'not-served') {
        unchecked.push('Auto-lend: the indexer does not serve its lend book route');
        notCompared.push(`autolend:${i.chainId}:`);
        autoLendPairs = [...pairs];
        return;
      }
      const r = compareAutoLend(i.chainId, pairKey(lending, collateral), chainSide, answer);
      findings.push(...r.findings);
      // Carried while either side still has capital there, or it is unchecked.
      if (book.has(pair) || r.findings.length > 0 || r.unchecked) carry.push(pair);
      if (r.unchecked) {
        unchecked.push(r.unchecked);
        notCompared.push(`autolend:${i.chainId}:${pairKey(lending, collateral)}:`);
      }
      else autoLendPairCount++;
    }
    autoLendPairs = carry;
    notes.push('Auto-lend: the active slot count is not compared (the chain lists only slots whose owner can fund a fill)');
  });

  await part('activity', `activity:${i.chainId}:`, async () => {
    const rows = (await i.index.activity(i.chainId, ACTIVITY_WINDOW)).filter((r) => BigInt(r.blockNumber) <= at);
    // Rows that differed last run are read again from the index as it holds
    // them now: a row it has since corrected is compared as corrected, and a
    // row it has since removed is no longer a difference.
    const posKey = (r: Pick<ActivityRef, 'blockNumber' | 'logIndex'>): string => `${r.blockNumber}:${r.logIndex}`;
    const again: IndexActivityRow[] = [];
    for (const ref of i.previous?.activityRecheck ?? []) {
      // Past this run's block (the index went back): not compared, so it stands
      // and is read again once the index has caught up.
      if (BigInt(ref.blockNumber) > at) {
        notCompared.push(ref.key);
        activityRecheck.push(ref);
        continue;
      }
      const now = await i.index.activityAt(i.chainId, ref.blockNumber, ref.logIndex);
      if (now) again.push(now);
    }
    const seen = new Set(again.map(posKey));
    const rechecked = seen;
    const picked = [...again, ...sample(rows.filter((r) => !seen.has(posKey(r))), ACTIVITY_SAMPLE, random)];
    for (const row of picked) {
      const log = await i.chain.receiptLog(row.txHash, row.logIndex);
      // A log from neither platform contract may still be the account's own
      // vault's: read the vault the factory records for the account the
      // log names (its first indexed topic), and let the comparison judge.
      let accountVault: string | null = null;
      if (typeof log === 'object' && log !== null) {
        const e = log.address.toLowerCase();
        const account = log.topics[1];
        if (e !== i.diamond.toLowerCase() && e !== i.positionNft.toLowerCase() && account && account.length === 66) {
          accountVault = await i.chain.userVault(at, `0x${account.slice(26)}`);
        }
      }
      const v = compareActivityRow(i.chainId, row, log, { diamond: i.diamond, positionNft: i.positionNft, accountVault });
      const ref: ActivityRef = { key: activityKey(i.chainId, row), blockNumber: row.blockNumber, logIndex: row.logIndex };
      if ('finding' in v) {
        findings.push(v.finding);
        activityRecheck.push(ref);
      } else if ('unchecked' in v) {
        unchecked.push(v.unchecked);
        notCompared.push(ref.key);
        // A row that differed before and cannot be judged now is read again
        // next run, so its difference is neither lost nor left uncompared.
        if (rechecked.has(posKey(row))) activityRecheck.push(ref);
      }
      if (!('unchecked' in v)) activityRows++;
    }
  });

  if (blockGone) return blind(`the checker's node does not serve block ${at}`, block);
  // The activity part not compared at all: last run's rows to read again stand.
  if (notCompared.includes(`activity:${i.chainId}:`)) activityRecheck.splice(0, activityRecheck.length, ...(i.previous?.activityRecheck ?? []));

  // A prefix ends in ':' (a whole part or pair); anything else is one key.
  const tracked = track(previousFindings, findings, i.now, (k) => notCompared.some((p) => (p.endsWith(':') ? k.startsWith(p) : k === p)));
  const sure = confirmed(tracked);
  // The line never claims agreement on what was not compared: a part not
  // checked (a finding of kind 'unchecked', or a gap in `unchecked`) is named.
  const gaps = [...new Set([...findings.filter((f) => f.kind === 'unchecked').map((f) => f.text), ...unchecked])];
  const differences = tracked.filter((f) => f.kind !== 'unchecked');
  const carriedCount = differences.filter((f) => f.carried).length;
  const confirmedDifferences = sure.filter((f) => f.kind !== 'unchecked');
  const head =
    differences.length === 0
      ? gaps.length === 0
        ? `the index matches the chain at block ${at}`
        : `no difference at block ${at} in what was compared`
      : `${differences.length} difference${differences.length === 1 ? '' : 's'} at block ${at}, ${confirmedDifferences.length} seen twice running` +
        (carriedCount === 0 ? '' : `, ${carriedCount} carried from the last run (not compared again)`);
  const line = `${i.name}: ${head}${gaps.length === 0 ? '' : `; not compared: ${gaps.join('; ')}`}`.slice(0, 1000);
  return {
    ...base,
    block,
    checked: { openLoans, openOffers, autoLendPairs: autoLendPairCount, activityRows },
    overdue: counts,
    unchecked: [...unchecked, ...notes],
    findings: tracked,
    confirmed: sure.map((f) => f.key),
    activityRecheck,
    autoLendPairs,
    line,
  };
}

/**
 * #4102 — the review of "Set up lending": what the whole setup stands on,
 * read through the wallet's connection at one block, the protocol's own
 * verdict on every row and on the one transaction as dry runs from this
 * wallet, and the receipt: the balance as a difference, what the rows can
 * lend from it together, and each collateral's own terms and consequences.
 *
 * Each row is judged and stated by the same rules as a single Auto-lend's
 * review (`autoLendReview.ts`), so the two screens cannot differ.
 */
import { readWaitingRises, type WaitingRises } from '../fees/waitingRises';
import type { Hex, Log } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import {
  BALANCE,
  INTENT_VIEW,
  fillPosture,
  ltvCapBlock,
  readAssetFacts,
  readLtvCap,
  readSlotFacts,
  replacedRecord,
  resolvedMinFill,
  setupBlocks,
  setupLogs,
  type AssetFacts,
  type AutoLendDraft,
} from '../autolend/autoLend';
import {
  slotConsequences,
  calmConsequences,
  openEndedSections,
  presetLegs,
  renewalRows,
  reviewBlockers,
  reviewKey,
  rollAfter,
  serviceConsequences,
  slotTermRows,
  type AutoLendReview,
} from '../autolend/autoLendReview';
import { calmLogs, readCalmStatus, type CalmStatus } from '../autolend/calmCheck';
import { effectivePreset, presetLogs, readInstantSlotForChange, readPairAvailability, readRelendState, readRollRunner } from '../autolend/preset';
import { pricingFor, readTermRates, TERM_AVERAGE } from '../autolend/pricing';
import { NO_RENEWAL, type RenewalTerms } from '../autolend/renewal';
import { takeoverRouted } from '../capability/routes';
import type { Posture } from '../capability/types';
import type { CopyAccess } from '../copy/useCopy';
import type { IntentSummary } from '../offers/intents';
import { tokenAcceptsApproval } from '../offers/reads';
import { judgeDryRun, type CreateVerdict } from '../post/postReview';
import { assumedProof, assumeSignedOverride } from '../post/vaultCommit';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { IndexerClient } from '../reads/world/indexerClient';
import { readText, type Receipt, type ReceiptGroup, type ReceiptRow, type ReceiptSection, type ReceiptText } from '../receipt/types';
import { readRiskNeed } from '../risk/riskNeed';
import { allowanceSteps } from '../tx/approval';
import { batchCall, type BatchStep } from '../tx/batch';
import { chainValidUntil } from '../tx/deadline';
import { missing, recordedOther, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { addSplit } from '../vault/spendable';
import { exposureSum, firstRowOver, firstRowPastLimits, rowSteps, setupBatch, shareLine, type BalanceChange, type RowPlan, type SlotLimits } from './plan';

type Copy = Pick<CopyAccess, 'text' | 'format'>;

/** The confirmed form. The money stays as the lender stated it (an amount to
 *  add, or a balance to reach), so the review works out the addition from
 *  the balance it reads. */
export interface SetupDraft {
  lending: Hex;
  basis: 'add' | 'reach';
  /** null when no money was typed: the rows lend from what is there. */
  money: bigint | null;
  /** null when no renewal limit was typed, because nothing was to be added. */
  renewal: RenewalTerms | null;
  rows: readonly { draft: AutoLendDraft; calm: boolean }[];
}

export interface SetupRowReview {
  review: AutoLendReview;
  calm: boolean;
  /** As the batch sends it; null when its smallest loan cannot be sized. */
  plan: RowPlan | null;
}

export interface SetupReview {
  draft: SetupDraft;
  identity: string;
  readAt: number;
  asset: AssetFacts;
  change: BalanceChange;
  /** What the Auto-lends running on the asset have lent now. */
  lentNow: bigint;
  /** Running Auto-lends on the asset that this setup leaves as they are. */
  others: number;
  /** null when the network's limits could not be read. */
  limits: SlotLimits | null;
  /** Money is to be added and no renewal limit was typed for it. */
  renewalMissing: boolean;
  pastLimit: { row: number; limit: 'slots' | 'closing-days' } | null;
  tooManySteps: number | null;
  approvalSteps: number;
  rows: readonly SetupRowReview[];
  verdict: CreateVerdict;
}

/** What the stated money adds to the balance as read. */
export function draftChange(d: Pick<SetupDraft, 'basis' | 'money'>, now: bigint): BalanceChange {
  const money = d.money ?? 0n;
  const added = d.basis === 'add' ? money : money > now ? money - now : 0n;
  return { now, added, after: now + added };
}

const calmNow = (s: CalmStatus | null): boolean | null => (s === null ? null : s !== 'off');

/** One row, read and judged as a single Auto-lend's review reads its own. */
async function readRow(own: OwnStateClient, diamond: Hex, row: SetupDraft['rows'][number], identity: string, asset: AssetFacts, change: BalanceChange, handover: boolean, rises: WaitingRises | null, roll: AutoLendReview['preset']['roll']): Promise<SetupRowReview> {
  const account = own.account;
  const { draft } = row;
  const { lending, collateral, slot, parsed } = draft;
  const block = asset.blockNumber;
  const at = <T>(fn: Parameters<typeof own.read<T>>[0]) => own.read(fn).then((x) => x.value);
  const slotFacts = await at((c) => readSlotFacts(c, diamond, account, lending, collateral, slot, block));
  // Every row lends from the balance as the transaction leaves it.
  const facts = { ...asset, ...slotFacts, unlent: change.after };
  const base = replacedRecord(draft, facts);
  const minFill = resolvedMinFill(parsed, facts.floor, base, facts.unlent);
  const [risk, relend, instant, instantRecord, ltvCap, calm, rates] = await Promise.all([
    readRiskNeed(own, diamond, lending, collateral),
    at((c) => readRelendState(c, diamond, account, lending, collateral, slot)),
    at((c) => readPairAvailability(c, diamond, lending, collateral, block)),
    draft.change ? at((c) => readInstantSlotForChange(c, diamond, account, lending, collateral, slot, block)).catch(() => null) : Promise.resolve(null),
    minFill === null || minFill === 0n ? Promise.resolve(null) : at((c) => readLtvCap(c, diamond, lending, collateral, minFill, parsed.maxInitLtvBps, block)).catch(() => null),
    at((c) => readCalmStatus(c, diamond, account, lending, collateral, slot, block)).catch(() => null),
    pricingFor(parsed, base).linkKind === TERM_AVERAGE ? at((c) => readTermRates(c, diamond, lending, parsed.maxDurationDays, block)).catch(() => []) : Promise.resolve([]),
  ]);
  const cap = ltvCapBlock(ltvCap);
  const blocks = [...setupBlocks(draft, facts), ...(cap === null ? [] : [cap])];
  // The choices of a running Auto-lend are shown as recorded; unread, the
  // form showed none, so new terms would replace them unseen.
  if (draft.change && instantRecord === null) blocks.push({ kind: 'instantUnread' });
  const effective = effectivePreset({ ...draft.preset!, proRata: parsed.acceptsProRata }, relend, instant, base?.requiresKeeperAuth === true);
  const plan: RowPlan | null = minFill === null ? null : { draft, base, effective, minFill, calm: row.calm, calmNow: calmNow(calm) };
  const verdict = plan === null ? ({ kind: 'unreadable', reason: 'minimum loan unread' } as const) : await dryRun(own, diamond, (until) => rowSteps(plan, until));
  return {
    calm: row.calm,
    plan,
    review: {
      draft,
      identity,
      readAt: Date.now(),
      handover,
      facts,
      rates,
      base,
      minFill,
      blocks,
      approvalSteps: 0,
      posture: fillPosture(asset.gates),
      risk,
      roll: rollAfter(effective),
      ltvCap,
      calm,
      rises,
      preset: { relend, instant, roll },
      effective,
      instantRecord,
      instantCleared: false,
      verdict,
    },
  };
}

/** The steps asked as the one transaction they are sent in, with the
 *  owner's commitment assumed signed. */
async function dryRun(own: OwnStateClient, diamond: Hex, steps: (validUntil: bigint) => BatchStep[]): Promise<CreateVerdict> {
  const account = own.account;
  return judgeDryRun(
    await askThrough(own, async (c) =>
      c.simulateContract({ address: diamond, ...batchCall(steps(await chainValidUntil(c, 'autoLendSetup'))), account, stateOverride: assumeSignedOverride(account) }),
    ),
    true,
  );
}

export async function readSetupReview(own: OwnStateClient, diamond: Hex, draft: SetupDraft, identity: string, indexer: IndexerClient): Promise<SetupReview> {
  const account = own.account;
  const roll = await readRollRunner(indexer, own.chainId, diamond);
  const asset = (await own.read((c) => readAssetFacts(c, diamond, account, draft.lending))).value;
  const blockNumber = asset.blockNumber;
  const change = draftChange(draft, asset.unlent);
  const walletPart = addSplit(change.added, asset.vaultSpendable).fromWallet;
  const [running, limits, handover, rises, steps] = await Promise.all([
    own
      .read((c) => c.readContract({ address: diamond, abi: INTENT_VIEW, functionName: 'getOwnerAssetSlots', args: [account, draft.lending], blockNumber }) as Promise<readonly IntentSummary[]>)
      .then((x) => x.value),
    own
      .read((c) => c.readContract({ address: diamond, abi: BALANCE, functionName: 'getLendingSlotLimits', blockNumber }) as Promise<readonly [number | bigint, number | bigint]>)
      .then(({ value: [maxSlots, maxClosingDays] }): SlotLimits => ({ maxSlots: Number(maxSlots), maxClosingDays: Number(maxClosingDays) }))
      .catch(() => null),
    own
      .read((c) => takeoverRouted(c, diamond))
      .then((x) => x.value)
      .catch(() => false),
    own
      .read((c) => readWaitingRises(c, diamond, blockNumber))
      .then((x) => x.value)
      .catch(() => null),
    asset.allowance >= walletPart
      ? Promise.resolve([])
      : allowanceSteps({ accepts: (amount) => own.read((c) => tokenAcceptsApproval(c, draft.lending, account, diamond, amount)).then((x) => x.value) }, asset.allowance, walletPart),
  ]);
  const rows = await Promise.all(draft.rows.map((r) => readRow(own, diamond, r, identity, asset, change, handover, rises, roll)));
  const plans = rows.flatMap((r) => (r.plan === null ? [] : [r.plan]));
  const renewalMissing = change.added > 0n && draft.renewal === null;
  const covers = steps.length === 0 && !renewalMissing;
  let verdict: CreateVerdict;
  if (plans.length < rows.length) verdict = { kind: 'unreadable', reason: 'minimum loan unread' };
  else if (rows.length === 1 && (change.added === 0n || !covers)) verdict = rows[0]!.review.verdict;
  else {
    const money = { lending: draft.lending, added: change.added, renewal: draft.renewal ?? NO_RENEWAL };
    verdict = await dryRun(own, diamond, (until) => setupBatch(money, plans, until, covers ? assumedProof(until) : null));
  }
  // The rows alone were asked: the addition is asked again, with the
  // approval in place, before anything is sent.
  if (verdict.kind === 'ok' && !covers) verdict = { kind: 'needs-approval' };
  const mine = (s: IntentSummary) => draft.rows.some(({ draft: d }) => d.collateral.toLowerCase() === s.collateralAsset.toLowerCase() && d.slot === Number(s.slot));
  return {
    draft,
    identity,
    readAt: Date.now(),
    asset,
    change,
    lentNow: running.reduce((sum, s) => sum + s.livePrincipal, 0n),
    others: running.filter((s) => !mine(s)).length,
    limits,
    renewalMissing,
    pastLimit:
      limits === null
        ? null
        : firstRowPastLimits(
            draft.rows.map(({ draft: d }) => ({ collateral: d.collateral, slot: d.slot, lendUntil: d.lendUntil })),
            running.map((s) => ({ collateral: s.collateralAsset, slot: Number(s.slot), lendUntil: s.lendUntil })),
            limits,
            asset.chainNow,
          ),
    tooManySteps: firstRowOver(change.added, plans),
    approvalSteps: steps.length,
    rows,
    verdict,
  };
}

/** What moved between a review and a re-read, as a key over every figure the
 *  receipt states or the verdict stands on. */
export function setupReviewKey(r: SetupReview): string {
  return [
    r.change.now,
    r.change.added,
    r.asset.balance < addSplit(r.change.added, r.asset.vaultSpendable).fromWallet,
    addSplit(r.change.added, r.asset.vaultSpendable).fromWallet,
    r.lentNow,
    r.others,
    r.limits === null ? 'x' : `${r.limits.maxSlots}:${r.limits.maxClosingDays}`,
    r.pastLimit === null ? '' : `${r.pastLimit.row}:${r.pastLimit.limit}`,
    r.tooManySteps ?? '',
    r.approvalSteps,
    r.renewalMissing,
    r.verdict.kind,
    r.verdict.kind === 'refused' ? r.verdict.code : '',
    ...r.rows.map((x) => reviewKey(x.review)),
  ].join('||');
}

export const pairLabel = (d: Pick<AutoLendDraft, 'lending' | 'collateral'>, meta: TokenMetaMap | null, copy: Copy) =>
  copy.format('autoLend.cardTitle', { lend: assetName(d.lending, meta), coll: assetName(d.collateral, meta) });

/** Every reason the setup cannot be signed now; a row's own reasons name its
 *  collateral. Empty when the verdict allows it. */
export function setupBlockers(r: SetupReview, meta: TokenMetaMap | null, copy: Copy): string[] {
  const { text, format } = copy;
  const amt = (v: bigint) => tokenAmount(v, r.draft.lending, meta, format);
  const out: string[] = [];
  const posture = fillPosture(r.asset.gates);
  if (posture === 'halted' || posture === 'off') out.push(format('autoLend.blockOff', { why: text(posture === 'halted' ? 'autoLend.whyHalted' : 'autoLend.whyOff') }));
  if (r.renewalMissing) out.push(format('setupLend.renewalNeeded', { amount: amt(r.change.added) }));
  const need = addSplit(r.change.added, r.asset.vaultSpendable).fromWallet;
  if (r.asset.balance < need) out.push(format('autoLend.blockBalance', { have: amt(r.asset.balance), need: amt(need) }));
  const coll = (i: number) => assetName(r.draft.rows[i]!.draft.collateral, meta);
  if (r.pastLimit !== null)
    out.push(
      r.pastLimit.limit === 'slots'
        ? format('setupLend.pastSlots', { coll: coll(r.pastLimit.row), max: String(r.limits?.maxSlots ?? '') })
        : format('setupLend.pastDays', { coll: coll(r.pastLimit.row), max: String(r.limits?.maxClosingDays ?? '') }),
    );
  if (r.tooManySteps !== null) out.push(format('setupLend.tooManySteps', { coll: coll(r.tooManySteps) }));
  if (out.length === 0 || posture === 'on' || posture === 'service-paused' || posture === 'unknown') {
    for (const row of r.rows) {
      // The network's own switches are named once, above.
      const own = reviewBlockers({ ...row.review, posture: 'on' }, meta, copy);
      out.push(...own.map((why) => format('setupLend.rowBlock', { pair: pairLabel(row.review.draft, meta, copy), why })));
    }
  }
  if (out.length === 0 && r.verdict.kind === 'refused') out.push(format('autoLend.blockRefused', { reason: r.verdict.reason }));
  if (out.length === 0 && r.verdict.kind === 'unreadable') out.push(format('flow.unreadable', { reason: r.verdict.reason }));
  return out;
}

/** The lines every row states, once, and what is left to each row. */
export function splitCommon(lists: readonly (readonly ReceiptText[])[]): { common: ReceiptText[]; own: ReceiptText[][] } {
  const key = (t: ReceiptText) => readText(t, true);
  const [first = [], ...rest] = lists;
  const others = rest.map((l) => new Set(l.map(key)));
  const shared = new Set(first.map(key).filter((k) => others.every((s) => s.has(k))));
  return { common: first.filter((t) => shared.has(key(t))), own: lists.map((l) => l.filter((t) => !shared.has(key(t)))) };
}

/** The pause for a moving price as this setup leaves it, and why fills would
 *  wait now. */
function rowCalm(row: SetupRowReview, copy: Copy): { row: ReceiptRow; lines: ReceiptText[] } {
  const { text } = copy;
  const lines = !row.calm ? [text('autoLend.calmLoseOff')] : row.review.calm === 'off' ? [text('setupLend.calmTurnedOn')] : calmConsequences(row.review.calm, copy);
  return { row: { label: text('autoLend.calmTitle'), value: { kind: 'text', text: text(row.calm ? 'autoLend.calmRowOn' : 'autoLend.calmRowOff') }, binding: true }, lines };
}

/** How the first two rows share the balance, from the lender's own figures. */
function shareText(r: SetupReview, meta: TokenMetaMap | null, copy: Copy): string[] {
  const { text, format } = copy;
  const [a, b] = r.rows;
  const out: string[] = [];
  if (a?.plan && b?.plan) {
    const s = shareLine({ exposure: exposureSum([a.plan]), lent: a.review.facts.lent }, r.change.after);
    const coll = (x: SetupRowReview) => assetName(x.review.draft.collateral, meta);
    if (s.first > 0n) {
      const amount = tokenAmount(s.first, r.draft.lending, meta, format);
      out.push(
        s.left > 0n
          ? format('setupLend.share', { amount, first: coll(a), left: tokenAmount(s.left, r.draft.lending, meta, format), second: coll(b) })
          : format('setupLend.shareNone', { amount, first: coll(a), second: coll(b) }),
      );
    }
    out.push(text('setupLend.noReserve'));
  }
  if (r.others > 0) out.push(format('setupLend.others', { asset: assetName(r.draft.lending, meta), n: String(r.others) }));
  return out;
}

export function setupReceipt(r: SetupReview, meta: TokenMetaMap | null, copy: Copy, matcher: Posture): Receipt {
  const { text, format } = copy;
  const asset = r.draft.lending;
  const lend = assetName(asset, meta);
  const amount = (v: bigint): ReceiptRow['value'] => ({ kind: 'amount', asset, amount: v });
  const { change } = r;
  const split = addSplit(change.added, r.asset.vaultSpendable);
  const plans = r.rows.flatMap((x) => (x.plan === null ? [] : [x.plan]));
  const rows: ReceiptRow[] = [
    { label: text('setupLend.rowNow'), value: amount(change.now), binding: false },
    change.added > 0n
      ? { label: text('setupLend.rowAdded'), value: amount(change.added), binding: true, movesOut: split.fromWallet > 0n }
      : { label: text('setupLend.rowAdded'), value: { kind: 'text', text: text('autoLend.addNone') }, binding: true },
  ];
  if (split.fromVault > 0n) {
    rows.push({ label: text('autoLend.rowFromVault'), value: amount(split.fromVault), binding: false });
    if (split.fromWallet > 0n) rows.push({ label: text('autoLend.rowFromWallet'), value: amount(split.fromWallet), binding: false, movesOut: true });
  }
  rows.push(
    { label: text('autoLend.rowSetAside'), value: amount(change.after), binding: false },
    { label: text('setupLend.rowLent'), value: amount(r.lentNow), binding: false },
  );
  if (plans.length > 1) rows.push({ label: text('setupLend.rowTogether'), value: amount(exposureSum(plans)), binding: false });
  rows.push({ label: text('autoLend.rowFirstFill'), value: { kind: 'time', unixSeconds: Number(r.asset.chainNow + r.asset.minTermsAgeSec) }, binding: false });
  if (change.added > 0n && r.draft.renewal !== null) rows.push(...renewalRows(r.draft.renewal, asset, copy));
  if (r.approvalSteps > 0) rows.push({ label: text('autoLend.rowApproval'), value: amount(split.fromWallet), binding: true, movesOut: true });

  const calms = r.rows.map((x) => rowCalm(x, copy));
  const { common, own } = splitCommon(r.rows.map((x, i) => slotConsequences(x.review, meta, copy, calms[i]!.lines)));
  const groups: ReceiptGroup[] = r.rows.map((x, i) => {
    const { review } = x;
    const does = review.base === null ? 'setupLend.rowNew' : review.base.active ? 'setupLend.rowChange' : 'setupLend.rowRestart';
    return {
      title: pairLabel(review.draft, meta, copy),
      rows: [{ label: text('setupLend.rowDoes'), value: { kind: 'text', text: text(does) }, binding: true }, ...slotTermRows(review, copy, calms[i]!.row)],
      consequences: own[i]!,
    };
  });
  const sections: ReceiptSection[] = [];
  for (const s of r.rows.flatMap((x) => openEndedSections(x.review.draft, x.review.handover, copy))) if (!sections.some((t) => t.title === s.title)) sections.push(s);
  // Getting funds back holds for every row, so it reads last.
  const back = text('autoLend.fundsBackTitle');
  sections.sort((a, b) => Number(a.title === back) - Number(b.title === back));
  return {
    title: format('setupLend.receiptTitle', { asset: lend }),
    rows,
    groups,
    sections,
    consequences: [
      ...shareText(r, meta, copy),
      text('autoLend.loseNoDirect'),
      text('autoLend.loseSizing'),
      text('autoLend.loseVault'),
      ...(change.added > 0n ? [format('autoLend.loseRenewalTerms', { asset: lend })] : []),
      ...common,
      ...serviceConsequences(fillPosture(r.asset.gates), matcher, copy),
    ],
    prompts: r.approvalSteps + (change.added > 0n ? 2 : 1),
    readAt: r.readAt,
  };
}

/** Each row's outcome, measured from the transaction's own logs. */
export function rowLegs(r: SetupReview, logs: readonly Log[], diamond: Hex, account: Hex, meta: TokenMetaMap | null, copy: Copy): { set: number; legs: LegOutcome[] } {
  const { text, format } = copy;
  let set = 0;
  const legs = r.rows.flatMap((x): LegOutcome[] => {
    const { lending, collateral, slot, change } = x.review.draft;
    const out: LegOutcome[] = [];
    if (setupLogs(logs, diamond, account, lending, collateral, slot).set) {
      set += 1;
      out.push({ status: 'done', label: text(change ? 'autoLend.legChanged' : 'autoLend.legSet') });
    } else out.push(missing(text(change ? 'autoLend.legChanged' : 'autoLend.legNotSet'), text('autoLend.notSet')));
    out.push(...presetLegs(presetLogs(logs, diamond, account, lending, collateral, slot), x.review.effective, copy));
    if (x.plan !== null && x.plan.calmNow !== x.calm) {
      const label = text(x.calm ? 'autoLend.legCalmOn' : 'autoLend.legCalmOff');
      out.push(calmLogs(logs, diamond, account, lending, collateral, slot) === x.calm ? { status: 'done', label } : recordedOther(calmLogs(logs, diamond, account, lending, collateral, slot), label, text('autoLend.legCalmMissing')));
    }
    const pair = pairLabel(x.review.draft, meta, copy);
    return out.map((l) => ({ ...l, label: format('setupLend.legRow', { pair, what: l.label }) }));
  });
  return { set, legs };
}

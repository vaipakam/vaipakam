import { pricingFor, readTermRates, TERM_AVERAGE, linkedFloor } from './pricing';
import { readWaitingRises, risesKey, shareRiseLines, type WaitingRises } from '../fees/waitingRises';
import { formatBps } from '../ui/format';
/**
 * #3624 — the Auto-lend setup's review: what it stands on, read at one block
 * through the wallet's connection, the protocol's own verdict on the setup
 * as a dry run from this wallet, and the receipt that states every figure
 * the signature binds and every consequence, including what is not known.
 */
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess, CopyKey } from '../copy/useCopy';
import { judgeDryRun, type CreateVerdict } from '../post/postReview';
import { tokenAcceptsApproval } from '../offers/reads';
import { bpsPercent } from '../offers/priceGuard';
import { assetName, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { RiskNeed } from '../risk/riskAccess';
import { readRiskNeed } from '../risk/riskNeed';
import type { Receipt, ReceiptRow, ReceiptText, ReceiptValue } from '../receipt/types';
import { allowanceSteps } from '../tx/approval';
import { addSplit } from '../vault/spendable';
import { chainValidUntil } from '../tx/deadline';
import { askThrough } from '../tx/simulate';
import { assumedProof, assumeSignedOverride } from '../post/vaultCommit';
import type { RenewalTerms } from './renewal';
import { readCalmStatus, type CalmStatus } from './calmCheck';
import type { Posture } from '../capability/types';
import {
  exposureOf,
  fillPosture,
  ltvCapBlock,
  readLtvCap,
  readSetupFacts,
  resolvedMinFill,
  replacedRecord,
  setAsideAfter,
  setupBlocks,
  setupCall,
  wholeDays,
  type AutoLendDraft,
  type FillPosture,
  type IntentRecord,
  type LtvCap,
  type SetupBlock,
  type SetupFacts,
} from './autoLend';
import {
  anyInstant,
  changeEffective,
  effectivePreset,
  instantOff,
  presetFactsKey,
  readInstantSlotForChange,
  readPresetFacts,
  type EffectivePreset,
  type InstantSlotRecord,
  type PresetFacts,
  type PresetLogs,
  RENEWAL_BUILT,
  readRollRunner,
} from './preset';
import { recordedOther, type LegOutcome } from '../tx/outcome';
import type { IndexerClient } from '../reads/world/indexerClient';
import { takeoverRouted } from '../capability/routes';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface AutoLendReview {
  draft: AutoLendDraft;
  /** The wallet and network the review was read under (`reviewIdentity`). */
  identity: string;
  readAt: number;
  /** #3763: whether the takeover at face value is deployed here, so the
   *  review names a handover as a way to get funds back. */
  handover: boolean;
  facts: SetupFacts;
  rates: Awaited<ReturnType<typeof readTermRates>>;
  /** For a change, the record it replaces, as read with the facts: the most
   *  at once and smallest loan kept when none is typed, and the fill
   *  restriction kept as it is. null for a new setup. */
  base: IntentRecord | null;
  /** The smallest loan the setup records; null when it cannot be sized. */
  minFill: bigint | null;
  blocks: SetupBlock[];
  /** Wallet prompts the approval needs (0 when the allowance covers it). */
  approvalSteps: number;
  posture: FillPosture;
  /** The risk-access step a fill would refuse without, if any: the protocol
   *  checks it when each loan is made, not when the setup is sent, so the
   *  review reads it now rather than let every fill fail. */
  risk: RiskNeed | null;
  /** Whether repaid money may be put back behind the setup: the slot's
   *  "lend again what comes back" setting (#3934 K3). Off, the protocol
   *  refuses the roll from anyone but the owner, and the money stays free in
   *  the owner's lending balance instead of being lent again. */
  roll: RollPermission;
  /** The highest loan-to-value the network takes for the pair at the
   *  review's prices; null when it could not be read. Checked at each fill,
   *  not when the setup is sent, so the dry run cannot show it. */
  ltvCap: LtvCap | null;
  /** Where a fill from the slot stands against the pause for a moving price,
   *  read at the facts' block: 'off' only for an active slot whose owner
   *  switched it off (a new or restarted Auto-lend starts with it on). null
   *  when it could not be read. */
  calm: CalmStatus | null;
  /** Announced fee rises that may count before a loan opens from the setup;
   *  null when they could not be read. */
  rises: WaitingRises | null;
  /** #3761 — what the lender's choices stand on (the slot's re-lend
   *  setting, the instant market's reach for the pair), and what the batch
   *  carries. */
  preset: PresetFacts;
  effective: EffectivePreset;
  /** For a change, the slot's instant-market consents as recorded (setting
   *  the terms clears them, so the batch sends them again); null for a new
   *  setup, or when they could not be read (`instantUnread` then blocks). */
  instantRecord: InstantSlotRecord | null;
  /** A change whose recorded consents cannot be sent again (interest by time
   *  switched off, or the market no longer takes the pair): they are cleared. */
  instantCleared: boolean;
  verdict: CreateVerdict;
}

/** `vpfi`: the protocol never rolls a VPFI loan
 *  (`LenderIntentVpfiRollUnsupported`), whatever the slot's setting. */
export type RollPermission = 'allowed' | 'not-allowed' | 'vpfi' | 'unknown';

/** The re-lend setting the setup leaves. */
export function rollAfter(e: EffectivePreset): RollPermission {
  switch (e.relend) {
    case 'on':
      return 'allowed';
    case 'off':
      return 'not-allowed';
    default:
      return e.relend;
  }
}


export async function readAutoLendReview(own: OwnStateClient, diamond: Hex, draft: AutoLendDraft, identity: string, indexer: IndexerClient): Promise<AutoLendReview> {
  const account = own.account;
  const rollRunner = await readRollRunner(indexer, own.chainId, diamond);
  const facts = (await own.read((c) => readSetupFacts(c, diamond, account, draft.lending, draft.collateral, draft.slot))).value;
  // Only the wallet's part of the funding is pulled from the wallet, so only
  // it is approved; the vault's spendable money pays first (#3811).
  const walletPart = addSplit(draft.parsed.fund, facts.vaultSpendable).fromWallet;
  const approvalSteps =
    facts.allowance >= walletPart
      ? 0
      : (
          await allowanceSteps(
            { accepts: (amount) => own.read((c) => tokenAcceptsApproval(c, draft.lending, account, diamond, amount)).then((x) => x.value) },
            facts.allowance,
            walletPart,
          )
        ).length;
  const base = replacedRecord(draft, facts);
  const minFill = resolvedMinFill(draft.parsed, facts.floor, base, facts.unlent);
  const pricing = pricingFor(draft.parsed, base);
  const [risk, preset, instantRecord, ltvCap, handover, calm, rates, rises] = await Promise.all([
    readRiskNeed(own, diamond, draft.lending, draft.collateral),
    own.read((c) => readPresetFacts(c, diamond, account, draft.lending, draft.collateral, draft.slot, rollRunner)).then((x) => x.value),
    draft.change
      ? own
          .read((c) => readInstantSlotForChange(c, diamond, account, draft.lending, draft.collateral, draft.slot, facts.blockNumber))
          .then((x) => x.value)
          .catch(() => null)
      : Promise.resolve(null),
    minFill === null || minFill === 0n
      ? Promise.resolve(null)
      : own
          .read((c) => readLtvCap(c, diamond, draft.lending, draft.collateral, minFill, draft.parsed.maxInitLtvBps, facts.blockNumber))
          .then((x) => x.value)
          .catch(() => null),
    own
      .read((c) => takeoverRouted(c, diamond))
      .then((x) => x.value)
      .catch(() => false),
    own
      .read((c) => readCalmStatus(c, diamond, account, draft.lending, draft.collateral, draft.slot, facts.blockNumber))
      .then((x) => x.value)
      .catch(() => null),
    pricing.linkKind === TERM_AVERAGE
      ? own.read(c => readTermRates(c, diamond, draft.lending, draft.parsed.maxDurationDays, facts.blockNumber))
          .then(r => r.value).catch(() => [])
      : [],
    own
      .read((c) => readWaitingRises(c, diamond, facts.blockNumber))
      .then((x) => x.value)
      .catch(() => null),
  ]);
  const capBlock = ltvCapBlock(ltvCap);
  const blocks = capBlock === null ? setupBlocks(draft, facts) : [...setupBlocks(draft, facts), capBlock];
  // A new setup carries the lender's choices; a change sends again the
  // consents the slot had, where they can still be sent.
  let effective: EffectivePreset;
  let instantCleared = false;
  if (draft.preset !== null) {
    effective = effectivePreset({ ...draft.preset, proRata: draft.parsed.acceptsProRata }, preset.relend, preset.instant, base?.requiresKeeperAuth === true);
  } else {
    const c = changeEffective(instantRecord, draft.parsed.acceptsProRata, preset.instant, preset.relend, draft.lendUntil === 0n);
    effective = c.effective;
    instantCleared = c.cleared;
    if (draft.change && instantRecord === null) blocks.push({ kind: 'instantUnread' });
  }
  if (draft.parsed.pricing?.linkKind === TERM_AVERAGE && !rates.some(r => r.bps !== null)) blocks.push({ kind: 'noReference' });
  const roll = rollAfter(effective);
  let verdict: CreateVerdict;
  if (minFill === null) {
    verdict = { kind: 'unreadable', reason: 'minimum loan unread' };
  } else {
    // While the approval does not cover the funding, the terms are dry-run
    // alone: their verdict is known before any prompt, and the whole batch
    // is dry-run again with the approval in place before it is sent.
    const covers = approvalSteps === 0;
    // #3379 B3 part 2c-3a — the money added carries the owner's
    // `LendingBalance` commitment, which is signed only at the send: the dry
    // run assumes it (the wallet's address answers the vault's signature
    // check in this one simulation), so every other check runs as it will.
    const dry = await askThrough(own, async (c) => {
      const validUntil = await chainValidUntil(c, 'autoLendSetup');
      return c.simulateContract({
        address: diamond,
        ...setupCall(draft, minFill, validUntil, base, !covers, effective, assumedProof(validUntil)),
        account,
        stateOverride: assumeSignedOverride(account),
      });
    });
    const v = judgeDryRun(dry, true);
    verdict = v.kind === 'ok' && !covers ? { kind: 'needs-approval' } : v;
  }
  return {
    draft,
    identity,
    readAt: Date.now(),
    handover,
    facts,
    rates,
    base,
    minFill,
    blocks,
    approvalSteps,
    posture: fillPosture(facts.gates),
    risk,
    roll,
    ltvCap,
    calm,
    rises,
    preset,
    effective,
    instantRecord,
    instantCleared,
    verdict,
  };
}

/** What moved between a review and a re-read of it, as a key: a change in
 *  any figure the receipt states or the verdict stands on. */
export function reviewKey(r: AutoLendReview): string {
  return [
    r.rates.map(v => String(v.term) + '=' + String(v.bps)).join(','),
    r.verdict.kind,
    r.verdict.kind === 'refused' ? r.verdict.code : '',
    r.minFill ?? 'x',
    r.approvalSteps,
    r.posture,
    r.risk ?? '',
    r.roll,
    r.handover,
    r.calm ?? 'x',
    risesKey(r.rises),
    r.ltvCap === null ? 'x' : r.ltvCap.kind === 'cap' ? `${r.ltvCap.fits}:${r.ltvCap.approxBps}` : r.ltvCap.kind,
    r.blocks.map((b) => b.kind).join(','),
    r.facts.minTermsAgeSec,
    r.facts.floor ?? 'x',
    // A change stands on the record it replaces and the money around it.
    r.base === null
      ? ''
      : Object.entries(r.base)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, v]) => `${k}=${String(v)}`)
          .join(','),
    r.facts.unlent,
    r.facts.lent,
    String(r.facts.priority),
    presetFactsKey(r.preset),
    JSON.stringify(r.effective),
    r.instantRecord === null ? 'x' : `${r.instantRecord.fills}${r.instantRecord.renewal}${r.instantRecord.takeover}`,
    String(r.instantCleared),
  ].join('|');
}

/** The tier-A sentence for each block the review found. */
export function blockText(b: SetupBlock, r: Pick<AutoLendReview, 'draft' | 'facts'>, meta: TokenMetaMap | null, copy: Copy): string {
  const { text, format } = copy;
  const amt = (v: bigint) => tokenAmount(v, r.draft.lending, meta, format);
  switch (b.kind) {
    case 'noReference':
      return text('autoLend.pickFixed');
    case 'exists':
      return text('autoLend.blockExists');
    case 'missing':
      return text('autoLend.blockMissing');
    case 'minAboveExposure':
      return format('autoLend.blockMinAboveExposure', { min: amt(b.minFill) });
    case 'lendUntil':
      return format('autoLend.blockUntil', { date: new Date(Number(b.earliest) * 1000).toLocaleString() });
    case 'floorUnread':
      return text('autoLend.blockFloorUnread');
    case 'belowFloor':
      return format('autoLend.blockFloor', { floor: amt(b.floor) });
    case 'minAboveFund':
      return format('autoLend.blockMinAboveWaiting', { min: amt(b.minFill), fund: amt(setAsideAfter(r.draft, r.facts)) });
    case 'balance':
      return format('autoLend.blockBalance', { have: amt(b.balance), need: amt(r.draft.parsed.fund) });
    case 'ltvCap':
      return format('autoLend.blockLtvCap', { ltv: bpsPercent(r.draft.parsed.maxInitLtvBps), cap: bpsPercent(b.capBps) });
    case 'ltvClosed':
      return text('autoLend.blockLtvClosed');
    case 'instantUnread':
      return text('autoLend.blockInstantUnread');
  }
}

/** Every reason the setup cannot be signed now, in the order a reader acts
 *  on them; empty when the review's verdict allows it. A risk-access step is
 *  named by the page's own gate, which offers it. */
export function reviewBlockers(r: AutoLendReview, meta: TokenMetaMap | null, copy: Copy): string[] {
  const { text, format } = copy;
  const out = r.blocks.map((b) => blockText(b, r, meta, copy));
  if (r.posture === 'halted' || r.posture === 'off') out.push(format('autoLend.blockOff', { why: text(r.posture === 'halted' ? 'autoLend.whyHalted' : 'autoLend.whyOff') }));
  // A refusal the blocks above already explain is not repeated.
  if (out.length === 0 && r.verdict.kind === 'refused') out.push(format('autoLend.blockRefused', { reason: r.verdict.reason }));
  if (out.length === 0 && r.verdict.kind === 'unreadable') out.push(format('flow.unreadable', { reason: r.verdict.reason }));
  return out;
}

/** #3379 B3 part 2c-3a — the renewal terms the money added is signed under,
 *  each a binding row: the limit (or none), and when there is one, whether
 *  interest is put back too and until when. Shared with the management
 *  panel's addition. */
export function renewalRows(t: RenewalTerms, asset: Hex, copy: Copy): ReceiptRow[] {
  const { text } = copy;
  if (t.ceiling === 0n) return [{ label: text('autoLend.rowRenewCeiling'), value: { kind: 'text', text: text('autoLend.renewNone') }, binding: true }];
  return [
    { label: text('autoLend.rowRenewCeiling'), value: { kind: 'amount', asset, amount: t.ceiling }, binding: true },
    { label: text('autoLend.rowRenewInterest'), value: { kind: 'text', text: text(t.interest ? 'autoLend.renewInterestYes' : 'autoLend.renewInterestNo') }, binding: true },
    { label: text('autoLend.rowRenewUntil'), value: { kind: 'time', unixSeconds: Number(t.until) }, binding: true },
  ];
}

/** The rows one slot's own terms and choices are stated in, whichever setup
 *  sends them. `calm` is the pause for a moving price as that setup leaves
 *  it. */
export function slotTermRows(r: AutoLendReview, copy: Copy, calm: ReceiptRow): ReceiptRow[] {
  const { text, format } = copy;
  const { draft: d, base } = r;
  const p = d.parsed;
  const amount = (v: bigint): ReceiptRow['value'] => ({ kind: 'amount', asset: d.lending, amount: v });
  const pricing = pricingFor(p, base);
  const strategy = pricing.linkKind === 0 ? text('autoLend.fixedPricing') :
    format(pricing.linkKind === TERM_AVERAGE ? 'autoLend.reviewTerm' : 'autoLend.reviewReference',
      { margin: formatBps(BigInt(pricing.linkMarginBps)) });
  return [
    { label: text('autoLend.rowExposure'), value: amount(exposureOf(p, base)), binding: true },
    {
      label: text('autoLend.pricing'),
      value: { kind: 'text', text: strategy },
      binding: true,
    },
    ...r.rates.map(({ term, bps }): ReceiptRow => ({
      label: format('autoLend.quoteLabel', { days: String(term) }),
      value: { kind: 'text', text: bps === null ? text('autoLend.noRate') : formatBps(linkedFloor(bps, pricing.linkMarginBps, p.minRateBps)) + '%' },
      binding: false,
    })),
    {
      label: text('autoLend.rowRate'),
      value: { kind: 'text', text: p.minRateBps === 0n && pricing.linkKind === 0 ? text('autoLend.rateAny') : format('autoLend.rateValue', { rate: bpsPercent(Number(p.minRateBps)) }) },
      binding: true,
    },
    { label: text('autoLend.rowLtv'), value: { kind: 'text', text: format('autoLend.ltvValue', { ltv: bpsPercent(p.maxInitLtvBps) }) }, binding: true },
    { label: text('autoLend.rowDays'), value: { kind: 'text', text: format('autoLend.daysValue', { days: String(p.maxDurationDays) }) }, binding: true },
    {
      label: text('autoLend.rowMinFill'),
      value: r.minFill === null ? { kind: 'unknown', why: text('autoLend.minFillUnread') } : amount(r.minFill),
      binding: true,
    },
    {
      label: text('autoLend.rowUntil'),
      value: d.lendUntil === 0n ? { kind: 'text', text: text('autoLend.untilNone') } : { kind: 'time', unixSeconds: Number(d.lendUntil) },
      binding: true,
    },
    { label: text('autoLend.rowInterest'), value: { kind: 'text', text: text(p.acceptsProRata ? 'autoLend.interestBoth' : 'autoLend.interestFull') }, binding: true },
    ...presetRows(r, copy),
    calm,
    { label: text('autoLend.rowFiller'), value: { kind: 'text', text: text(base?.requiresKeeperAuth === true ? 'autoLend.fillerAllowed' : 'autoLend.fillerAny') }, binding: true },
  ];
}

/** What follows from one slot's own terms and choices. */
export function slotConsequences(r: AutoLendReview, meta: TokenMetaMap | null, copy: Copy, calm: readonly ReceiptText[]): ReceiptText[] {
  const { text, format } = copy;
  const { draft: d, base } = r;
  const roll: CopyKey =
    r.roll === 'allowed' ? 'autoLend.loseRelend' : r.roll === 'not-allowed' ? 'autoLend.loseRelendOff' : r.roll === 'vpfi' ? 'autoLend.loseRelendVpfi' : 'autoLend.loseRelendUnknown';
  const out: ReceiptText[] = [text(roll), ...presetConsequences(r, copy), ...calm];
  if (r.ltvCap === null) out.push(text('autoLend.loseLtvCapUnread'));
  else if (r.ltvCap.kind === 'cap' && r.ltvCap.fits) out.push(text('autoLend.loseLtvCap'));
  if (d.lendUntil !== 0n) out.push(format('autoLend.loseUntil', { date: new Date(Number(d.lendUntil) * 1000).toLocaleString() }));
  if (d.parsed.acceptsProRata) out.push(text('autoLend.loseProRata'));
  out.push(...shareRiseLines(r.rises, d.lendUntil, copy));
  const ageDays = wholeDays(r.facts.minTermsAgeSec);
  const wait =
    ageDays >= 1 ? format('autoLend.daysValue', { days: String(ageDays) }) : format('autoLend.minutesValue', { n: String(Math.ceil(Number(r.facts.minTermsAgeSec) / 60)) });
  if (r.facts.minTermsAgeSec > 0n) out.push(format(d.change ? 'autoLend.loseTermsAgeRestart' : 'autoLend.loseTermsAge', { wait }));
  if (base !== null) {
    out.push(text('autoLend.loseChangeOpen'));
    if (!base.active) out.push(text('autoLend.loseStartAgain'));
    if (r.facts.lent > 0n && r.facts.lent >= exposureOf(d.parsed, base)) out.push(format('autoLend.loseBelowLent', { lent: tokenAmount(r.facts.lent, d.lending, meta, format) }));
    if (base.requiresKeeperAuth) out.push(text('autoLend.loseKeeperOnly'));
    if (r.facts.priority === true) out.push(text('autoLend.losePriority'));
    else if (r.facts.priority === null) out.push(text('autoLend.losePriorityUnknown'));
  }
  return out;
}

/** Whether anything fills on this network now, as far as it is known. */
export function serviceConsequences(posture: FillPosture, matcher: Posture, copy: Copy): ReceiptText[] {
  const { text } = copy;
  const out: ReceiptText[] = posture === 'unknown' ? [text('autoLend.losePostureUnknown')] : [];
  if (posture === 'service-paused') out.push(text('autoLend.loseServicePaused'));
  else if (matcher === 'absent') out.push(text('autoLend.loseServiceOff'));
  else if (matcher === 'unknown') out.push(text('autoLend.loseServiceUnknown'));
  return out;
}

/** The receipt: every figure the setup records, and what it means. */
export function autoLendReceipt(r: AutoLendReview, meta: TokenMetaMap | null, copy: Copy, matcher: Posture): Receipt {
  const { text, format } = copy;
  const d = r.draft;
  const p = d.parsed;
  const lend = assetName(d.lending, meta);
  const coll = assetName(d.collateral, meta);
  const amount = (v: bigint): ReceiptRow['value'] => ({ kind: 'amount', asset: d.lending, amount: v });
  const base = r.base;
  const fundRows: ReceiptRow[] = base === null && p.fund > 0n && r.facts.unlent === 0n
    ? [{ label: text('autoLend.rowFund'), value: amount(p.fund), binding: true, movesOut: true }]
    : [
        p.fund > 0n
          ? { label: text('autoLend.rowAdd'), value: amount(p.fund), binding: true, movesOut: true }
          : { label: text('autoLend.rowAdd'), value: { kind: 'text', text: text('autoLend.addNone') }, binding: true },
        { label: text('autoLend.rowSetAside'), value: amount(setAsideAfter(d, r.facts)), binding: false },
      ];
  const rows: ReceiptRow[] = [
    { label: text('autoLend.rowWhat'), value: { kind: 'text', text: format('autoLend.whatValue', { lend, coll }) }, binding: true },
    ...fundRows,
    ...slotTermRows(r, copy, { label: text('autoLend.calmTitle'), value: calmRowValue(r.calm, base !== null, copy), binding: false }),
    { label: text('autoLend.rowFirstFill'), value: { kind: 'time', unixSeconds: Number(r.facts.chainNow + r.facts.minTermsAgeSec) }, binding: false },
  ];
  const split = addSplit(p.fund, r.facts.vaultSpendable);
  if (p.fund > 0n) {
    rows.push({ label: text('autoLend.rowFromVault'), value: amount(split.fromVault), binding: false });
    rows.push({ label: text('autoLend.rowFromWallet'), value: amount(split.fromWallet), binding: false });
  }
  if (p.fund > 0n) rows.push(...renewalRows(p.renewal, d.lending, copy));
  if (r.approvalSteps > 0) rows.push({ label: text('autoLend.rowApproval'), value: amount(split.fromWallet), binding: true, movesOut: true });

  const consequences: ReceiptText[] = [text('autoLend.loseNoDirect'), text('autoLend.loseSizing'), text('autoLend.loseVault')];
  if (base === null && p.fund === 0n) consequences.push(text('autoLend.sharedBalanceNote'));
  if (p.fund > 0n) consequences.push(format('autoLend.loseRenewalTerms', { asset: lend }));
  consequences.push(...slotConsequences(r, meta, copy, calmConsequences(r.calm, copy)));
  consequences.push(...serviceConsequences(r.posture, matcher, copy));
  const title = base === null ? 'autoLend.receiptTitle' : base.active ? 'autoLend.changeTitle' : 'autoLend.startTitle';
  // #3763: what open-ended means here, for a new Auto-lend and a change alike.
  const sections = openEndedSections(d, r.handover, copy);
  // Money added asks one more prompt: the signature on its commitment.
  return { title: text(title), rows, consequences, sections, prompts: r.approvalSteps + (p.fund > 0n ? 2 : 1), readAt: r.readAt };
}

/** #3761 — the receipt rows for the lender's choices: each stated as the
 *  batch carries it, with the reason where it is off whatever was chosen. */
export function presetRows(r: AutoLendReview, copy: Copy): ReceiptRow[] {
  const { text } = copy;
  const e = r.effective;
  const chosen = r.draft.preset;
  const row = (labelKey: CopyKey, value: string, binding: boolean): ReceiptRow => ({ label: text(labelKey), value: { kind: 'text', text: value }, binding });
  const rows: ReceiptRow[] = [];
  const relend = (): string => {
    const kept = chosen === null;
    switch (e.relend) {
      case 'on':
        return text(kept ? 'autoLend.relendKeptOn' : 'autoLend.relendOn');
      case 'off':
        return text(kept ? 'autoLend.relendKeptOff' : 'autoLend.relendOff');
      case 'vpfi':
        return text('autoLend.relendVpfi');
      case 'unknown':
        return text('autoLend.relendUnknown');
    }
  };
  rows.push(row('autoLend.rowRelend', relend(), e.relendStep));
  if (chosen !== null) {
    const off = instantOff(e.proRata, r.preset.instant, r.base?.requiresKeeperAuth === true);
    const instant = (on: boolean, picked: boolean): string => {
      if (on) return text('autoLend.instantOn');
      switch (off) {
        case 'market-off':
          return text('autoLend.instantOffMarket');
        case 'pair-not-eligible':
          return text('autoLend.instantOffPair');
        case 'unknown':
          return text('autoLend.instantOffUnknown');
        case 'needs-pro-rata':
          return text('autoLend.instantOffProRata');
        case 'solver-only':
          return text('autoLend.instantOffSolverOnly');
        default:
          return text(picked ? 'autoLend.instantOffUnknown' : 'autoLend.instantSwitchedOff');
      }
    };
    rows.push(row('autoLend.rowFills', instant(e.fills, chosen.fills), true));
    rows.push(row('autoLend.rowRenewal', RENEWAL_BUILT ? instant(e.renewal, chosen.renewal) : text('autoLend.renewalNotYetRow'), true));
    rows.push(row('autoLend.rowTakeover', instant(e.takeover, chosen.takeover), true));
  } else if (r.instantRecord !== null) {
    rows.push(row('autoLend.rowInstantChange', text(anyInstant(e) ? 'autoLend.instantResent' : r.instantCleared ? 'autoLend.instantCleared' : 'autoLend.instantNone'), true));
  }
  return rows;
}

/** #3761 — what the lender's choices mean, stated before signing. */
export function presetConsequences(r: AutoLendReview, copy: Copy): ReceiptText[] {
  const { text } = copy;
  const e = r.effective;
  const out: ReceiptText[] = [];
  // #3763 rule 7: a setting that allows the roll is not a runner.
  if (e.relend === 'on' && r.preset.roll !== 'running') {
    out.push(text(r.preset.roll === 'unknown' ? 'autoLend.loseRelendRunUnknown' : 'autoLend.loseRelendNoRun'));
  }
  if (anyInstant(e)) {
    out.push(text('autoLend.loseInstantWhat'));
    if (e.takeover) out.push(text('autoLend.loseTakeover'));
    if (RENEWAL_BUILT && !e.renewal) out.push(text('autoLend.loseRenewalOff'));
    out.push(text('autoLend.loseInstantReady'));
  }
  if (r.instantCleared) out.push(text('autoLend.loseInstantCleared'));
  return out;
}

/** #3763 — what open-ended means here, under its two headings (§3.6),
 *  stated on the review before signing. `handover` where the takeover at
 *  face value is deployed on this network. */
export function openEndedSections(draft: AutoLendDraft, handover: boolean, copy: Copy): { title: string; body: string[] }[] {
  const { text, format } = copy;
  const length =
    draft.parsed.lendUntilDate === null
      ? { title: text('autoLend.openEndedTitle'), body: [text('autoLend.openEndedBody')] }
      : { title: format('autoLend.setPeriodTitle', { date: draft.parsed.lendUntilDate }), body: [format('autoLend.setPeriodBody', { date: draft.parsed.lendUntilDate })] };
  return [
    length,
    {
      title: text('autoLend.fundsBackTitle'),
      body: [text('autoLend.fundsBackBody'), text(handover ? 'autoLend.fundsBackSooner' : 'autoLend.fundsBackSoonerSale'), text('autoLend.fundsBackNoPromise')],
    },
  ];
}

/** #3761 — the outcome of each choice the batch carried, measured from its
 *  own logs: the instant-market consents and the re-lend setting as
 *  recorded. */
export function presetLegs(logs: PresetLogs, e: EffectivePreset, copy: Copy): LegOutcome[] {
  const { text } = copy;
  const legs: LegOutcome[] = [];
  if (anyInstant(e)) {
    const label = text('autoLend.legInstant');
    const got = logs.instant;
    if (got !== null && got.fills === e.fills && got.renewal === e.renewal && got.takeover === e.takeover) legs.push({ status: 'done', label });
    else legs.push(recordedOther(got, label, text('autoLend.legInstantMissing')));
  }
  if (e.relendStep && (e.relend === 'on' || e.relend === 'off')) {
    const label = text(e.relend === 'on' ? 'autoLend.legRelend' : 'autoLend.legRelendOff');
    if (logs.relend === (e.relend === 'on')) legs.push({ status: 'done', label });
    else legs.push(recordedOther(logs.relend, label, text('autoLend.legRelendMissing')));
  }
  return legs;
}

/** What the pause for a moving price means for this setup: on for a new or
 *  restarted Auto-lend, kept as it is for a change, and why fills would wait
 *  now when the pair's price checks or price say so. */
/** The pause row of the receipt. A change keeps whatever the slot already
 *  has, so an unread setting there is unknown, never "On"; a new Auto-lend
 *  starts with it on. */
export function calmRowValue(calm: CalmStatus | null, change: boolean, copy: Copy): ReceiptValue {
  const { text } = copy;
  if (calm === null && change) return { kind: 'unknown', why: text('autoLend.calmRowUnread') };
  return { kind: 'text', text: text(calm === 'off' ? 'autoLend.calmRowOff' : 'autoLend.calmRowOn') };
}

export function calmConsequences(calm: CalmStatus | null, copy: Copy): ReceiptText[] {
  const { text, format } = copy;
  if (calm === null) return [text('autoLend.calmSetupUnread')];
  if (calm === 'off') return [format('autoLend.calmSetupKept', { state: text('autoLend.calmRowOff') }), text('autoLend.calmLoseOff')];
  const out: ReceiptText[] = [text('autoLend.calmSetupOn')];
  if (calm === 'no-checkpoint') out.push(text('autoLend.calmSetupNoCheckpoint'));
  else if (calm === 'moving') out.push(text('autoLend.calmSetupMoving'));
  else if (calm === 'unpriced') out.push(text('autoLend.calmSetupUnpriced'));
  return out;
}

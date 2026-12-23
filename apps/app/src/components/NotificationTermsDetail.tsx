/**
 * #3719 — the true terms under an inbox row, from the chain event's own
 * figures (`lib/termsNotification`). Shown on a loan opening, an offer
 * created or edited, a lending slot's rate terms, each step that lowered the
 * account's protection, and each change to who controls a protected account
 * (the vault's own record), whichever website took the step.
 *
 * Amounts are exact (every digit the token carries), assets are named by
 * the token's own symbol, and a fact the event does not carry is said to be
 * not stated. Nothing here is fetched from the indexer's other records.
 */
import type { ReactNode } from 'react';
import { copy } from '../content/copy';
import { useTokenMeta } from '../contracts/erc20';
import { formatDate, formatDateTime, formatExactSpan, formatTokenAmountExact } from '../lib/format';
import {
  ASSET_ERC20,
  collateralLegOf,
  lendLegOf,
  marginOfBps,
  pctOfBps,
  PROTECTION_ROLE_NAMES,
  shortAddr,
  statesIntegrator,
  termsBagOf,
  warningsOf,
  amountStatementOf,
  type AmountText,
  type BasketLegTerms,
  type NftLeg,
  type TermsBag,
} from '../lib/termsNotification';
import type { IndexedNotification } from '../data/indexer';
import {
  protectionStepOf,
  stepAddressesOf,
  stepValueOf,
  type ProtectionStepRow,
} from '../lib/protectionStepNotification';

/** An asset's display name: the token symbol, an NFT label, or its short address. */
function useAssetName(asset: string | undefined, assetType: number | undefined): string | null {
  const isErc20 = assetType === undefined || assetType === ASSET_ERC20;
  const meta = useTokenMeta(isErc20 ? asset : undefined);
  if (asset === undefined) return null;
  if (!isErc20) return copy.notifications.terms.nft(shortAddr(asset));
  return meta.data?.symbol ?? shortAddr(asset);
}

/**
 * An amount of an ERC-20 as the row can state it (see {@link AmountText}).
 * Only ever called with a TOKEN: an NFT leg has no amount (its figure is its
 * id and quantity, {@link nftText}), and an NFT rental's daily fee is an
 * amount of its payment token, never of the NFT.
 */
function useTokenAmountText(raw: string | undefined, asset: string | undefined): AmountText {
  const meta = useTokenMeta(asset);
  // No token named (an offer edit, or a rental offer's fee): base units of an
  // unnamed token would read as a figure it is not, so no amount is shown.
  if (raw === undefined || asset === undefined) return null;
  // Decimals not known (still loading, or the read failed): never base units.
  if (!meta.data) return { kind: 'unread', asset: shortAddr(asset) };
  return { kind: 'shown', text: `${formatTokenAmountExact(raw, meta.data.decimals)} ${meta.data.symbol}` };
}

type AmountField = 'amount' | 'dailyFee' | 'collateral';

/** The line for one amount field, by the one rule in {@link amountStatementOf}. */
function amountLines(field: AmountField, min: AmountText, max: AmountText, isRange: boolean): string[] {
  const t = copy.notifications.terms;
  const st = amountStatementOf(min, max, isRange);
  if (st === null) return [];
  if (st.kind === 'unread') {
    return [{ amount: t.amountUnread, dailyFee: t.dailyFeeUnread, collateral: t.collateralUnread }[field](st.asset)];
  }
  if (st.kind === 'range') {
    return [{ amount: t.amountRange, dailyFee: t.dailyFeeRange, collateral: t.collateralRange }[field](st.min, st.max)];
  }
  return [{ amount: t.amount, dailyFee: t.dailyFee, collateral: t.collateral }[field](st.text)];
}

/** An NFT leg: the collection, its id when stated, and an ERC-1155's quantity. */
function nftText(nft: NftLeg): string {
  const t = copy.notifications.terms;
  const name = nft.tokenId !== undefined ? t.nftToken(shortAddr(nft.asset), nft.tokenId) : t.nft(shortAddr(nft.asset));
  if (nft.quantity === undefined) return name;
  return nft.quantity === null ? t.nftQuantityNotStated(name) : t.nftQuantity(name, nft.quantity);
}

/** One asset of a basket: what is pledged (or that it is accepted), then the
 *  caps and line that govern it, each only when the event sets one. */
function BasketLegText({ leg }: { leg: BasketLegTerms }) {
  const t = copy.notifications.terms;
  const amount = useTokenAmountText(leg.amount, leg.asset);
  const name = useAssetName(leg.asset, ASSET_ERC20) ?? shortAddr(leg.asset);
  const parts = leg.amount === undefined ? [t.legAccepted(name)] : amountLines('collateral', amount, null, false);
  if (leg.capBps !== undefined) parts.push(t.legCounts(pctOfBps(leg.capBps)));
  if (leg.lenderCapBps !== undefined) parts.push(t.legLenderCap(pctOfBps(leg.lenderCapBps)));
  if (leg.minLineBps !== undefined) parts.push(t.legMinLine(pctOfBps(leg.minLineBps)));
  return <>{parts.join(' · ')}</>;
}

/** A basket's lines, one per asset; or that its assets are not stated here. */
function basketLines(bag: TermsBag): ReactNode[] {
  if (bag.collateralLegs) return bag.collateralLegs.map((leg) => <BasketLegText leg={leg} />);
  return bag.collateralNotStated ? [copy.notifications.terms.collateralNotStated] : [];
}

function rateLines(bag: TermsBag): string[] {
  const t = copy.notifications.terms;
  const out: string[] = [];
  if (bag.rateBps !== undefined) {
    if (bag.rateFromLink) out.push(t.rateFromLink(pctOfBps(bag.rateBps)));
    else if (bag.rateBpsMax !== undefined && bag.rateBpsMax !== bag.rateBps)
      out.push(t.rateRange(pctOfBps(bag.rateBps), pctOfBps(bag.rateBpsMax)));
    else out.push(t.rate(pctOfBps(bag.rateBps)));
  }
  if (bag.linkKind !== undefined && bag.linkKind !== 0) {
    const margin = marginOfBps(bag.linkMarginBps ?? 0);
    if (bag.linkKind === 1) out.push(t.linkReference(margin));
    else if (bag.linkKind === 2) out.push(t.linkTermAverage(margin));
    else out.push(t.linkUnknown(bag.linkKind));
  }
  return out;
}

function marksLines(bag: TermsBag): string[] {
  const t = copy.notifications.terms;
  const out: string[] = [];
  if (bag.integrator !== undefined) out.push(t.integrator(shortAddr(bag.integrator)));
  else if (statesIntegrator(bag)) out.push(t.noIntegrator);
  if (bag.warnings !== undefined) {
    const w = warningsOf(bag.warnings);
    if (w.pairConsent) out.push(t.warnPairConsent);
    if (w.farAbove) out.push(t.warnFarAbove);
    if (w.farBelow) out.push(t.warnFarBelow);
    if (w.concentration) out.push(t.warnConcentration);
    for (const bit of w.other) out.push(t.warnOther(bit));
  }
  return out;
}

function protectionLine(bag: TermsBag, lend: string | null, coll: string | null): string {
  const p = copy.notifications.protection;
  const when = (s: number | undefined) => (s === undefined ? '?' : formatDateTime(s));
  const who = (a: string | undefined) => (a === undefined ? '?' : shortAddr(a));
  switch (bag.step) {
    case 'illiquid_pair_consent':
      return p.illiquid_pair_consent(lend ?? '?', coll ?? '?', when(bag.usableFrom));
    case 'asset_access_raised':
      return p.asset_access_raised(bag.previousLevel ?? '?', bag.level ?? '?', when(bag.usableFrom));
    case 'nft_protection_off':
      return p.nft_protection_off;
    case 'protected_mode_off':
      return p.protected_mode_off;
    case 'keeper_access_on':
      return p.keeper_access_on;
    case 'keeper_actions_added':
      return p.keeper_actions_added(who(bag.keeper));
    case 'loan_keeper_on':
      return p.loan_keeper_on(who(bag.keeper), bag.loanId ?? '?');
    case 'offer_keeper_on':
      return p.offer_keeper_on(who(bag.keeper), bag.offerId ?? '?');
    case 'position_approval':
      return p.position_approval(who(bag.approved), bag.tokenId ?? '?');
    case 'position_approval_all':
      return p.position_approval_all(who(bag.operator));
    default:
      return p.unknown;
  }
}

/** A protected account's role change: added, replaced or removed. A missing
 *  address is the zero the event uses for "none"; with neither present the
 *  event said nothing usable and the line says the step is not recognised. */
function roleLine(bag: TermsBag): string {
  const p = copy.notifications.protection;
  const name =
    bag.role !== undefined && bag.role >= 0 && bag.role < PROTECTION_ROLE_NAMES.length
      ? p.roleNames[PROTECTION_ROLE_NAMES[bag.role]]
      : p.roleNames.unknown(bag.role ?? '?');
  if (bag.oldAddr !== undefined && bag.newAddr !== undefined) {
    return p.roleReplaced(name, shortAddr(bag.oldAddr), shortAddr(bag.newAddr));
  }
  if (bag.newAddr !== undefined) return p.roleAdded(name, shortAddr(bag.newAddr));
  if (bag.oldAddr !== undefined) return p.roleRemoved(name, shortAddr(bag.oldAddr));
  return p.unknown;
}

/** The headline line of a protection step: what changes, and where it is. */
function stepLine(s: ProtectionStepRow): string {
  const p = copy.notifications.protectionStep;
  const what = p.what[s.step] ?? p.what.unknown;
  switch (s.phase) {
    case 'requested':
      return s.effectiveAt !== undefined ? p.requested(what, formatDateTime(s.effectiveAt)) : p.requestedWaiting(what);
    case 'replaced':
      return p.replaced(what);
    case 'cancelled':
      return p.cancelled(what);
    case 'removed':
      return p.removed(what);
    default:
      return p.completed(what);
  }
}

/** The settings an exit instruction loosening sets (#4890): the form, the
 *  level it runs below, the tolerance and the fast-market switch. A queued or
 *  applied loosening whose record carries none says so; a cancel names none. */
/** A later time the step names, by what it is (#4890). */
function untilLine(u: NonNullable<ProtectionStepRow['until']>): string {
  const p = copy.notifications.protectionStep;
  const when = formatDateTime(u.at);
  return u.label === 'claimLapses'
    ? p.untilClaimLapses(when)
    : u.label === 'newClaimFrom'
      ? p.untilNewClaimFrom(when)
      : p.untilCooldownEnds(when);
}

function exitLines(step: ProtectionStepRow): string[] {
  const p = copy.notifications.protectionStep;
  if (step.step !== 'exitLoosen' || step.phase === 'cancelled') return [];
  const e = step.exit;
  if (e === undefined) return [p.exitNotStated];
  const out: string[] = [];
  if (e.form === 'close') out.push(p.exitClose);
  else if (e.form === 'reduce') out.push(e.targetHf === null ? p.exitReduceNoTarget : p.exitReduce(e.targetHf));
  else if (e.formCode !== null) out.push(p.exitFormUnknown(String(e.formCode)));
  if (e.levelHf !== null) out.push(p.exitLevel(e.levelHf));
  if (e.tolerancePercent !== null) out.push(p.exitTolerance(e.tolerancePercent));
  if (e.fastMarket !== null) out.push(e.fastMarket ? p.exitFastOn : p.exitFastOff);
  return out.length > 0 ? out : [p.exitNotStated];
}

/** An ERC-20 payout figure as a line, or none when the event lacks it. */
function payoutFigure(line: (value: string) => string, text: AmountText): string | null {
  const p = copy.notifications.protectionStep;
  if (text === null) return null;
  return line(text.kind === 'shown' ? text.text : p.payoutUnread(text.asset));
}

/**
 * #4890 — what a payout moves, as its event states it. A queued payout names
 * its asset kind; a release names the asset and the figures but not the
 * kind, so an asset of unknown kind is read as a token, and an asset that is
 * not one stays "not shown" rather than read in base units.
 */
function usePayoutLines(step: ProtectionStepRow): string[] {
  const p = copy.notifications.protectionStep;
  const pay = step.payout;
  const nft = pay?.assetKind === 1 || pay?.assetKind === 2;
  const token = nft ? undefined : pay?.asset;
  const recorded = useTokenAmountText(pay?.amount, token);
  const received = useTokenAmountText(pay?.delivered, token);
  const remaining = useTokenAmountText(pay?.remaining, token);
  if (step.step !== 'payout' && step.step !== 'payoutPart') return [];
  if (pay === undefined) return [step.phase === 'cancelled' ? p.payoutCancelled : p.payoutNotStated];
  const lines: string[] = [];
  if (nft) {
    if (pay.asset !== undefined && pay.tokenId !== undefined) lines.push(p.payoutNft(shortAddr(pay.asset), pay.tokenId));
    if (pay.assetKind === 2 && pay.amount !== undefined) lines.push(p.payoutQuantity(pay.amount));
    return lines;
  }
  const out = [
    payoutFigure(p.payoutRecorded, recorded),
    payoutFigure(p.payoutReceived, received),
    payoutFigure(p.payoutRemaining, remaining),
  ].filter((l): l is string => l !== null);
  return out.length > 0 ? out : [p.payoutNotStated];
}

/** #4890 — one step of a change on a protected account. */
function ProtectionStepDetail({ step }: { step: ProtectionStepRow }) {
  const p = copy.notifications.protectionStep;
  const value = stepValueOf(step);
  const amount = useTokenAmountText(value?.kind === 'amount' ? value.raw : undefined, value?.kind === 'amount' ? value.asset : undefined);
  const payoutLines = usePayoutLines(step);
  const lines = [stepLine(step)];
  for (const { role, address } of stepAddressesOf(step)) lines.push(p[role](shortAddr(address)));
  if (value?.kind === 'span') {
    const span = formatExactSpan(value.seconds);
    lines.push(value.label === 'idle' ? p.idlePeriod(span) : value.label === 'claimWait' ? p.claimWait(span) : p.delay(span));
  } else if (value?.kind === 'noExpiry') lines.push(p.idleNoExpiry);
  else if (value?.kind === 'payoutDelayApplies') lines.push(p.payoutDelayApplies);
  else if (value?.kind === 'borrowing') lines.push(p.borrowing(value.id));
  else if (value?.kind === 'payout') lines.push(p.payoutRef(value.id));
  else if (value?.kind === 'gather') {
    lines.push(p.borrowing(value.borrowing));
    if (value.loan !== null) lines.push(p.loan(value.loan));
  } else if (value?.kind === 'riskLevel') lines.push(p.riskLevel(String(value.level)));
  else if (value?.kind === 'role') lines.push(value.role === null ? p.roleUnknown(String(value.code)) : p.roleName[value.role]);
  else if (value?.kind === 'amount') {
    if (amount?.kind === 'shown') lines.push(p.amount(amount.text));
    else if (amount?.kind === 'unread') lines.push(p.amountUnread(amount.asset));
  }
  lines.push(...exitLines(step));
  if (step.until !== undefined) lines.push(untilLine(step.until));
  lines.push(...payoutLines);
  if (step.by !== undefined) lines.push(p.by(shortAddr(step.by)));
  lines.push(copy.notifications.terms.notYou);
  return (
    <ul className="notif-row-terms" data-testid="notif-terms">
      {lines.map((l, i) => (
        <li key={i} className="notif-row-sub">
          {l}
        </li>
      ))}
    </ul>
  );
}

export function NotificationTermsDetail({ row }: { row: IndexedNotification }) {
  const step = protectionStepOf(row);
  if (step !== null) return <ProtectionStepDetail step={step} />;
  return <TermsDetail row={row} />;
}

function TermsDetail({ row }: { row: IndexedNotification }) {
  const bag = termsBagOf(row);
  const t = copy.notifications.terms;
  const lendAsset = bag?.principalAsset ?? bag?.lendingAsset;
  const lendName = useAssetName(lendAsset, bag?.assetType);
  const collName = useAssetName(bag?.collateralAsset, bag?.collateralAssetType);
  // One reading of each leg (lib/termsNotification): an ERC-20 amount, an
  // NFT rental's daily fee in its payment token, or an NFT by id and quantity.
  const lend = bag ? lendLegOf(bag) : null;
  const collLeg = bag ? collateralLegOf(bag) : null;
  const lendToken = lend?.kind === 'erc20' ? lend.asset : lend?.feeAsset;
  const amount = useTokenAmountText(lend?.kind === 'erc20' ? lend.amount : lend?.dailyFee, lendToken);
  const amountMax = useTokenAmountText(lend?.kind === 'erc20' ? lend.amountMax : lend?.dailyFeeMax, lendToken);
  const collToken = collLeg?.kind === 'erc20' ? collLeg.asset : undefined;
  const coll = useTokenAmountText(collLeg?.kind === 'erc20' ? collLeg.amount : undefined, collToken);
  const collMax = useTokenAmountText(collLeg?.kind === 'erc20' ? collLeg.amountMax : undefined, collToken);
  if (!bag || !lend || !collLeg) return null;

  const basket = basketLines(bag);
  const lines: ReactNode[] = [];
  if (row.kind === 'protection_lowered') {
    lines.push(protectionLine(bag, lendName, collName));
    lines.push(t.notYou);
  } else if (row.kind === 'protection_changed') {
    lines.push(roleLine(bag));
    lines.push(t.notYou);
  } else if (row.kind === 'slot_terms') {
    if (basket.length > 0) lines.push(t.slotBasket(bag.slot ?? '?', lendName ?? '?'), ...basket);
    else lines.push(t.slot(bag.slot ?? '?', lendName ?? '?', collName ?? '?'));
    if (bag.minRateBps !== undefined) lines.push(t.slotMinRate(pctOfBps(bag.minRateBps)));
    lines.push(...rateLines(bag));
    if (bag.maxDurationDays !== undefined) lines.push(t.slotTerm(bag.maxDurationDays));
    lines.push(...marksLines(bag));
  } else {
    if (bag.offerId !== undefined) lines.push(t.offerRef(bag.offerId));
    if (lend.kind === 'rental') {
      if (lend.nft) lines.push(t.rented(nftText(lend.nft)));
      // The fee is stated but its token is not (an offer): never a bare figure.
      if (lend.dailyFee !== undefined && lend.feeAsset === undefined) lines.push(t.dailyFeeNotStated);
      else lines.push(...amountLines('dailyFee', amount, amountMax, lend.dailyFeeMax !== lend.dailyFee));
    } else {
      // A range on an offer reads as its bounds; a loan has one amount.
      lines.push(...amountLines('amount', amount, amountMax, lend.amountMax !== lend.amount));
    }
    if (basket.length > 0) {
      lines.push(...basket);
    } else if (collLeg.kind === 'nft') {
      if (collLeg.nft) lines.push(t.collateral(nftText(collLeg.nft)));
    } else {
      lines.push(...amountLines('collateral', coll, collMax, collLeg.amountMax !== collLeg.amount));
    }
    lines.push(...rateLines(bag));
    if (bag.durationDays !== undefined) lines.push(t.term(bag.durationDays));
    if (bag.dueAt !== undefined) lines.push(t.due(formatDate(bag.dueAt)));
    // An edit from a build whose event did not name its assets and term.
    if (bag.step === 'edited' && (bag.lendingAsset === undefined || bag.durationDays === undefined)) {
      lines.push(t.editNotStated);
    }
    lines.push(...marksLines(bag));
    if (row.kind === 'offer_terms') lines.push(t.notYou);
  }

  return (
    <ul className="notif-row-terms" data-testid="notif-terms">
      {lines.map((l, i) => (
        <li key={i} className="notif-row-sub">
          {l}
        </li>
      ))}
    </ul>
  );
}

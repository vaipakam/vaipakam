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
import { copy } from '../content/copy';
import { useTokenMeta } from '../contracts/erc20';
import { formatDate, formatDateTime, formatTokenAmountExact } from '../lib/format';
import {
  ASSET_ERC20,
  marginOfBps,
  pctOfBps,
  PROTECTION_ROLE_NAMES,
  shortAddr,
  statesIntegrator,
  termsBagOf,
  warningsOf,
  type TermsBag,
} from '../lib/termsNotification';
import type { IndexedNotification } from '../data/indexer';

/** An asset's display name: the token symbol, an NFT label, or its short address. */
function useAssetName(asset: string | undefined, assetType: number | undefined): string | null {
  const isErc20 = assetType === undefined || assetType === ASSET_ERC20;
  const meta = useTokenMeta(isErc20 ? asset : undefined);
  if (asset === undefined) return null;
  if (!isErc20) return copy.notifications.terms.nft(shortAddr(asset));
  return meta.data?.symbol ?? shortAddr(asset);
}

/** An amount in an asset, exact when the token's decimals are known. */
function useAmountText(raw: string | undefined, asset: string | undefined, assetType: number | undefined): string | null {
  const isErc20 = assetType === undefined || assetType === ASSET_ERC20;
  const meta = useTokenMeta(isErc20 ? asset : undefined);
  const name = useAssetName(asset, assetType);
  // No asset named (an offer edit): base units of an unnamed token would
  // read as a figure it is not, so the amount is left to the edit line.
  if (raw === undefined || asset === undefined) return null;
  // An NFT leg's "amount" is a quantity or token count; a token whose
  // decimals are not known yet shows its base units rather than a guess.
  const figure = isErc20 && meta.data ? formatTokenAmountExact(raw, meta.data.decimals) : raw;
  return name ? `${figure} ${name}` : figure;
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

export function NotificationTermsDetail({ row }: { row: IndexedNotification }) {
  const bag = termsBagOf(row);
  const t = copy.notifications.terms;
  const lendAsset = bag?.principalAsset ?? bag?.lendingAsset;
  const lendName = useAssetName(lendAsset, bag?.assetType);
  const collName = useAssetName(bag?.collateralAsset, bag?.collateralAssetType);
  const amount = useAmountText(bag?.principal ?? bag?.amount, lendAsset, bag?.assetType);
  const amountMax = useAmountText(bag?.amountMax, lendAsset, bag?.assetType);
  const coll = useAmountText(bag?.collateralAmount, bag?.collateralAsset, bag?.collateralAssetType);
  const collMax = useAmountText(bag?.collateralAmountMax, bag?.collateralAsset, bag?.collateralAssetType);
  if (!bag) return null;

  const lines: string[] = [];
  if (row.kind === 'protection_lowered') {
    lines.push(protectionLine(bag, lendName, collName));
    lines.push(t.notYou);
  } else if (row.kind === 'protection_changed') {
    lines.push(roleLine(bag));
    lines.push(t.notYou);
  } else if (row.kind === 'slot_terms') {
    lines.push(t.slot(bag.slot ?? '?', lendName ?? '?', collName ?? '?'));
    lines.push(...rateLines(bag), ...marksLines(bag));
  } else {
    if (bag.offerId !== undefined) lines.push(t.offerRef(bag.offerId));
    // A range on an offer reads as its bounds; a loan has one amount.
    if (amount !== null && amountMax !== null && bag.amountMax !== bag.amount) lines.push(t.amountRange(amount, amountMax));
    else if (amount !== null) lines.push(t.amount(amount));
    else if (amountMax !== null) lines.push(t.amount(amountMax));
    if (coll !== null && collMax !== null && bag.collateralAmountMax !== bag.collateralAmount)
      lines.push(t.collateralRange(coll, collMax));
    else if (coll !== null) lines.push(t.collateral(coll));
    lines.push(...rateLines(bag));
    if (bag.durationDays !== undefined) lines.push(t.term(bag.durationDays));
    if (bag.dueAt !== undefined) lines.push(t.due(formatDate(bag.dueAt)));
    if (bag.step === 'edited') lines.push(t.editNotStated);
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

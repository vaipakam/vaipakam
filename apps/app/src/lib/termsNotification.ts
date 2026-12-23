/**
 * #3719 — reading the terms bag the indexer writes on a `loan_matched`,
 * `offer_terms`, `slot_terms`, `protection_lowered` or `protection_changed`
 * inbox row
 * (`@vaipakam/lib/termsAlertNotifications`).
 *
 * Pure helpers, so the bell's rendering rules are testable without React:
 * which figures a row states, how a rate or margin reads, and which warnings
 * it carries. Every value is the chain event's own; a key the bag does not
 * hold is a fact the event did not carry, and the reader says so rather than
 * filling it in.
 */
import type { IndexedNotification } from '../data/indexer';

/** The kinds whose `data` is a terms or protection bag. */
export const TERMS_ROW_KINDS: ReadonlySet<string> = new Set([
  'offer_terms',
  'slot_terms',
  'protection_lowered',
  'protection_changed',
  'protection_step',
]);

/** The kinds that report a change to the account's protection: always worth
 *  a channel, whatever their value. */
export const PROTECTION_ROW_KINDS: ReadonlySet<string> = new Set([
  'protection_lowered',
  'protection_changed',
  'protection_step',
]);

/**
 * The warnings-mask bits, by the #3719 table (design ruling 2026-11-22): the
 * table is the layout. RateLinkFacet's comment calling bit 0 "reserved for
 * concentration" is wrong and is corrected in the second wave. Any other set
 * bit is shown as a warning this build does not know, never dropped.
 */
export const WARN_PAIR_CONSENT = 1 << 0;
export const WARN_FAR_ABOVE = 1 << 1;
export const WARN_FAR_BELOW = 1 << 2;
export const WARN_CONCENTRATION = 1 << 3;
const NAMED_WARNINGS = WARN_PAIR_CONSENT | WARN_FAR_ABOVE | WARN_FAR_BELOW | WARN_CONCENTRATION;

/** `ProtectionRoleChanged` roles (VaultProtectionBase `ROLE_*`). */
export const PROTECTION_ROLE_NAMES = ['owner', 'signer', 'recovery_nominee', 'recovery_address'] as const;

/** The `assetType`s the contracts use: an ERC-20, an ERC-721, an ERC-1155. */
export const ASSET_ERC20 = 0;
export const ASSET_ERC1155 = 2;

const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const DEC_RE = /^[0-9]+$/;

/** A terms bag, as the bell reads it. Unknown keys are dropped. */
export interface TermsBag {
  step?: string;
  offerId?: string;
  loanId?: string;
  slot?: number;
  principal?: string;
  amount?: string;
  amountMax?: string;
  collateralAmount?: string;
  collateralAmountMax?: string;
  principalAsset?: string;
  lendingAsset?: string;
  collateralAsset?: string;
  assetType?: number;
  collateralAssetType?: number;
  rateBps?: number;
  rateBpsMax?: number;
  durationDays?: number;
  /** A lending slot's longest term (`slot_terms`). */
  maxDurationDays?: number;
  dueAt?: number;
  rateFromLink?: boolean;
  integrator?: string;
  linkKind?: number;
  linkMarginBps?: number;
  warnings?: number;
  keeper?: string;
  approved?: string;
  operator?: string;
  tokenId?: string;
  /** NFT leg: the lent NFT's quantity (ERC-1155). */
  quantity?: string;
  /** NFT rental: the token its daily fee (`principal`) is paid in. */
  prepayAsset?: string;
  /** NFT collateral: its token id and quantity (ERC-1155). */
  collateralTokenId?: string;
  collateralQuantity?: string;
  level?: number;
  previousLevel?: number;
  usableFrom?: number;
  role?: number;
  oldAddr?: string;
  newAddr?: string;
  /** A basket slot's lowest rate (`slot_terms`, #4537). */
  minRateBps?: number;
  /** A basket's assets (#4537). */
  collateralLegs?: BasketLegTerms[];
  /** The row is about a basket whose assets its events did not give. */
  collateralNotStated?: true;
}

/** One asset of a basket, as the row states it: what is pledged, the share of
 *  its value it counts at, the lender's own cap and the borrower's lowest
 *  liquidation line. An absent key is one the event says is not set. */
export type BasketLegTerms = import('@vaipakam/lib/termsAlertNotifications').BasketLegTerms;

/** The bag's basket assets, or undefined when they cannot all be read: a list
 *  one asset short would read as the whole basket. */
function legsOf(v: unknown): BasketLegTerms[] | undefined {
  if (!Array.isArray(v) || v.length === 0) return undefined;
  const out: BasketLegTerms[] = [];
  for (const raw of v as unknown[]) {
    const l = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    if (typeof l.asset !== 'string' || !ADDR_RE.test(l.asset)) return undefined;
    const leg: BasketLegTerms = { asset: l.asset.toLowerCase() };
    if (typeof l.amount === 'string' && DEC_RE.test(l.amount)) leg.amount = l.amount;
    for (const k of ['capBps', 'lenderCapBps', 'minLineBps'] as const) {
      const n = l[k];
      if (typeof n === 'number' && Number.isSafeInteger(n)) leg[k] = n;
    }
    out.push(leg);
  }
  return out;
}

const ADDR_KEYS = [
  'principalAsset',
  'lendingAsset',
  'prepayAsset',
  'collateralAsset',
  'integrator',
  'keeper',
  'approved',
  'operator',
  'oldAddr',
  'newAddr',
] as const;
const DEC_KEYS = [
  'offerId',
  'loanId',
  'principal',
  'amount',
  'amountMax',
  'collateralAmount',
  'collateralAmountMax',
  'tokenId',
  'quantity',
  'collateralTokenId',
  'collateralQuantity',
] as const;
const INT_KEYS = [
  'slot',
  'assetType',
  'collateralAssetType',
  'rateBps',
  'rateBpsMax',
  'durationDays',
  'maxDurationDays',
  'dueAt',
  'linkKind',
  'linkMarginBps',
  'warnings',
  'level',
  'previousLevel',
  'usableFrom',
  'role',
  'minRateBps',
] as const;

/**
 * #3744 — the side a `loan_matched` row tells its wallet about as the loan
 * record's party, not as the side's holder: an offer token changed hands
 * before the fill, so this wallet's vault funded the principal (lender) or
 * holds the collateral (borrower) while another wallet holds the side. Null
 * on a row for the side's holder.
 */
export function recordPartyOf(row: Pick<IndexedNotification, 'kind' | 'data'>): 'lender' | 'borrower' | null {
  if (row.kind !== 'loan_matched') return null;
  const v = row.data && typeof row.data === 'object' ? row.data.recordParty : undefined;
  return v === 'lender' || v === 'borrower' ? v : null;
}

/** The row's bag, keeping only well-formed values; null when it has none. */
export function termsBagOf(row: Pick<IndexedNotification, 'data'>): TermsBag | null {
  const d = row.data;
  if (!d || typeof d !== 'object') return null;
  const out: TermsBag = {};
  if (typeof d.step === 'string') out.step = d.step;
  if (typeof d.rateFromLink === 'boolean') out.rateFromLink = d.rateFromLink;
  for (const k of ADDR_KEYS) {
    const v = d[k];
    if (typeof v === 'string' && ADDR_RE.test(v)) out[k] = v.toLowerCase();
  }
  for (const k of DEC_KEYS) {
    const v = d[k];
    if (typeof v === 'string' && DEC_RE.test(v)) out[k] = v;
  }
  for (const k of INT_KEYS) {
    const v = d[k];
    if (typeof v === 'number' && Number.isSafeInteger(v)) out[k] = v;
  }
  const legs = legsOf(d.collateralLegs);
  if (legs) out.collateralLegs = legs;
  else if (d.collateralNotStated === true || d.collateralLegs !== undefined) out.collateralNotStated = true;
  return Object.keys(out).length === 0 ? null : out;
}

/**
 * An NFT leg as the row states it: the collection, the token id when the
 * event carries it, and the quantity of an ERC-1155. `quantity` is
 * `undefined` for an ERC-721 (always one) and `null` for an ERC-1155 whose
 * event does not carry it, so the reader can say it is not stated.
 */
export interface NftLeg {
  asset: string;
  tokenId?: string;
  quantity?: string | null;
}

/**
 * What the row lends. An ERC-20 loan or offer lends an amount of a token.
 * An NFT rental lends the NFT and charges a DAILY FEE: the event's
 * `principal` (a loan) or `amount` (an offer) is that fee, in the payment
 * token `prepayAsset`, never a figure of the NFT. An offer's event does not
 * name the payment token, so `feeAsset` is then undefined.
 */
export type LendLeg =
  | { kind: 'erc20'; asset?: string; amount?: string; amountMax?: string }
  | { kind: 'rental'; nft?: NftLeg; feeAsset?: string; dailyFee?: string; dailyFeeMax?: string };

/** What the row takes as collateral: an amount of a token, or an NFT. */
export type CollateralLeg =
  | { kind: 'erc20'; asset?: string; amount?: string; amountMax?: string }
  | { kind: 'nft'; nft?: NftLeg };

function isNft(assetType: number | undefined): boolean {
  return assetType !== undefined && assetType !== ASSET_ERC20;
}

function nftLeg(asset: string | undefined, assetType: number, tokenId?: string, quantity?: string): NftLeg | undefined {
  if (asset === undefined) return undefined;
  return { asset, tokenId, quantity: assetType === ASSET_ERC1155 ? (quantity ?? null) : undefined };
}

/** The lent leg of a loan or offer row (see {@link LendLeg}). */
export function lendLegOf(bag: TermsBag): LendLeg {
  const asset = bag.principalAsset ?? bag.lendingAsset;
  const amount = bag.principal ?? bag.amount;
  if (isNft(bag.assetType)) {
    return {
      kind: 'rental',
      nft: nftLeg(asset, bag.assetType!, bag.tokenId, bag.quantity),
      feeAsset: bag.prepayAsset,
      dailyFee: amount,
      dailyFeeMax: bag.principal === undefined ? bag.amountMax : undefined,
    };
  }
  return { kind: 'erc20', asset, amount, amountMax: bag.principal === undefined ? bag.amountMax : undefined };
}

/** The collateral leg of a loan or offer row (see {@link CollateralLeg}).
 *  An NFT's figure is its id and quantity, never the `collateralAmount`. */
export function collateralLegOf(bag: TermsBag): CollateralLeg {
  if (isNft(bag.collateralAssetType)) {
    return {
      kind: 'nft',
      nft: nftLeg(bag.collateralAsset, bag.collateralAssetType!, bag.collateralTokenId, bag.collateralQuantity),
    };
  }
  return { kind: 'erc20', asset: bag.collateralAsset, amount: bag.collateralAmount, amountMax: bag.collateralAmountMax };
}

/**
 * An amount of an ERC-20 as the row can state it. `shown` is exact, in the
 * token's own decimals and symbol. `unread` means the token is named but its
 * decimals are not known (still loading, or the read failed): base units
 * under the normal label would misstate the amount by the token's whole scale
 * (1 USDC would read as 1000000), so none is shown. Null when the row states
 * nothing for it.
 */
export type AmountText = { kind: 'shown'; text: string } | { kind: 'unread'; asset: string } | null;

/** What one amount field says. */
export type AmountStatement =
  | { kind: 'one'; text: string }
  | { kind: 'range'; min: string; max: string }
  | { kind: 'unread'; asset: string }
  | null;

/**
 * The one rule for an amount field: if either bound's token decimals are not
 * known, the field says the amount is not shown (a range is never half
 * shown); otherwise an offer's range reads as its bounds and anything else
 * as its one figure.
 */
export function amountStatementOf(min: AmountText, max: AmountText, isRange: boolean): AmountStatement {
  if (min?.kind === 'unread') return { kind: 'unread', asset: min.asset };
  if (max?.kind === 'unread') return { kind: 'unread', asset: max.asset };
  if (min?.kind === 'shown' && max?.kind === 'shown' && isRange) return { kind: 'range', min: min.text, max: max.text };
  if (min?.kind === 'shown') return { kind: 'one', text: min.text };
  if (max?.kind === 'shown') return { kind: 'one', text: max.text };
  return null;
}

/** Basis points as a percent with two decimals: 1250 → "12.50". */
export function pctOfBps(bps: number): string {
  const sign = bps < 0 ? '-' : '';
  const abs = Math.abs(bps);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** A rate-link margin as a signed percent: 50 → "+0.50%", -25 → "-0.25%". */
export function marginOfBps(bps: number): string {
  return `${bps < 0 ? '' : '+'}${pctOfBps(bps)}%`;
}

/** The warnings in a mask: the four named ones, then every other set bit
 *  (the mask is a uint8 on chain; bits past it are read too, never dropped). */
export function warningsOf(mask: number): {
  pairConsent: boolean;
  farAbove: boolean;
  farBelow: boolean;
  concentration: boolean;
  other: number[];
} {
  const other: number[] = [];
  for (let bit = 0; bit < 31; bit++) {
    const v = 1 << bit;
    if ((mask & v) !== 0 && (v & NAMED_WARNINGS) === 0) other.push(bit);
  }
  return {
    pairConsent: (mask & WARN_PAIR_CONSENT) !== 0,
    farAbove: (mask & WARN_FAR_ABOVE) !== 0,
    farBelow: (mask & WARN_FAR_BELOW) !== 0,
    concentration: (mask & WARN_CONCENTRATION) !== 0,
    other,
  };
}

/**
 * Whether the row's event carries the integrator field at all. The loan,
 * offer and slot events that name an integrator carry the warnings mask
 * beside it, so a bag with a mask and no integrator means "none named";
 * a bag without either says nothing about one. A basket slot's event is the
 * exception: it carries the mask and has no integrator field.
 */
export function statesIntegrator(bag: TermsBag): boolean {
  return bag.warnings !== undefined && bag.step !== 'basket_slot';
}

/** The amount the triggering step states, for the small-value check. */
export type StatedAmount =
  /** An ERC-20 amount, valued by the Diamond's numeraire rule. */
  | { kind: 'erc20'; asset: `0x${string}`; amount: bigint }
  /** An NFT leg: the Diamond prices no NFT, and an asset with no price counts
   *  as above the small value (design ruling 2026-11-22). */
  | { kind: 'unpriced' };

/**
 * The amount the newest value-bearing row states: a loan's principal, or an
 * offer's largest amount. Null when no row states one (a slot's rate terms
 * carry no amount, and an offer edit names no asset).
 */
export function newestStatedAmount(rows: readonly IndexedNotification[]): StatedAmount | null {
  for (const row of rows) {
    if (row.kind !== 'loan_matched' && row.kind !== 'offer_terms') continue;
    const bag = termsBagOf(row);
    if (!bag) continue;
    const asset = bag.principalAsset ?? bag.lendingAsset;
    const amount = bag.principal ?? bag.amountMax ?? bag.amount;
    if (asset === undefined || amount === undefined) continue;
    if (bag.assetType !== undefined && bag.assetType !== ASSET_ERC20) return { kind: 'unpriced' };
    return { kind: 'erc20', asset: asset as `0x${string}`, amount: BigInt(amount) };
  }
  return null;
}

/** Whether the inbox holds a protection row (always worth a channel). */
export function hasProtectionRow(rows: readonly IndexedNotification[]): boolean {
  return rows.some((r) => PROTECTION_ROW_KINDS.has(r.kind));
}

/** A short address for a line: 0x1234…abcd. */
export function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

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
]);

/** The kinds that report a change to the account's protection: always worth
 *  a channel, whatever their value. */
export const PROTECTION_ROW_KINDS: ReadonlySet<string> = new Set(['protection_lowered', 'protection_changed']);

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

/** The `assetType` the contracts use for an ERC-20. */
export const ASSET_ERC20 = 0;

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
  level?: number;
  previousLevel?: number;
  usableFrom?: number;
  role?: number;
  oldAddr?: string;
  newAddr?: string;
}

const ADDR_KEYS = [
  'principalAsset',
  'lendingAsset',
  'collateralAsset',
  'integrator',
  'keeper',
  'approved',
  'operator',
  'oldAddr',
  'newAddr',
] as const;
const DEC_KEYS = ['offerId', 'loanId', 'principal', 'amount', 'amountMax', 'collateralAmount', 'collateralAmountMax', 'tokenId'] as const;
const INT_KEYS = [
  'slot',
  'assetType',
  'collateralAssetType',
  'rateBps',
  'rateBpsMax',
  'durationDays',
  'dueAt',
  'linkKind',
  'linkMarginBps',
  'warnings',
  'level',
  'previousLevel',
  'usableFrom',
  'role',
] as const;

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
  return Object.keys(out).length === 0 ? null : out;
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
 * a bag without either says nothing about one.
 */
export function statesIntegrator(bag: TermsBag): boolean {
  return bag.warnings !== undefined;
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

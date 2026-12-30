/**
 * What an offer's collateral is. `getOffer` states one collateral only; an
 * offer can also name a basket of two or three assets, or, for a lender, any
 * one token of a set for several loans. Those are held beside the offer's
 * record, and this module asks for them.
 *
 * The fields of a single collateral exist only on an offer read as `single`,
 * so a screen that shows or signs one collateral has to ask first which kind
 * it has. A failed read is `unread`: it is never taken for a single
 * collateral.
 */
import type { Abi, PublicClient } from 'viem';
import { BasketFacetABI, CollectionOfferFacetABI } from '@vaipakam/contracts/abis';
import { ASSET_ERC20, OFFER_TYPE_LENDER } from '../positions/model';
import { isContractAnswer } from '../reads/answer';
import { refusalFromError } from '../eligibility/refusal';

type Hex = `0x${string}`;

const BASKET = BasketFacetABI as Abi;
const COLLECTION = CollectionOfferFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** The one collateral an offer names, as `getOffer` returns it. */
export interface SingleCollateral {
  collateralKind: 'single';
  collateralAssetType: number;
  collateralAsset: Hex;
  collateralAmount: bigint;
  /** A borrower request's collateral range: `collateralAmount` is its
   *  floor and this its ceiling (equal for a single amount; lender offers
   *  always carry the two equal). */
  collateralAmountMax: bigint;
  /** Collateral of a ranged request already committed to loans. */
  collateralAmountFilled: bigint;
  collateralTokenId: bigint;
  collateralQuantity: bigint;
}

/** One asset of a basket offer. */
export interface OfferLeg {
  asset: Hex;
  /** What a borrower pledges of it; 0 on a lender's offer and on a loan
   *  sale's listing, which name the asset only. */
  amount: bigint;
  /** The most a lender lends against it, in basis points; 0 for no limit of
   *  the lender's own. */
  lenderCapBps: number;
}

export interface BasketCollateral {
  collateralKind: 'basket';
  legs: readonly OfferLeg[];
}

/** The tokens a collection offer takes. */
export type CollectionSet =
  | { kind: 'whole'; exclusions: readonly bigint[] }
  | { kind: 'range'; low: bigint; high: bigint; exclusions: readonly bigint[] }
  | { kind: 'listed'; count: number };

export interface CollectionCollateral {
  collateralKind: 'collection';
  collateralAsset: Hex;
  collateralAssetType: number;
  /** Units each loan takes (1 for an ERC-721). */
  collateralQuantity: bigint;
  set: CollectionSet;
  /** The principal of each loan. */
  perLoan: bigint;
  /** How many loans the offer funds, and how many it has opened. */
  loans: number;
  filled: number;
}

export type OfferCollateral = SingleCollateral | BasketCollateral | CollectionCollateral | { collateralKind: 'unread' };

export const isSingle = <T extends { collateralKind: string }>(o: T): o is Extract<T, { collateralKind: 'single' }> => o.collateralKind === 'single';

/** The offer as one with a single collateral, for a step that signs or sizes
 *  that one collateral: any other shape stops it, by name. */
export function requireSingle<T extends { collateralKind: OfferCollateral['collateralKind'] }>(o: T): Extract<T, { collateralKind: 'single' }> {
  if (o.collateralKind === 'single') return o as Extract<T, { collateralKind: 'single' }>;
  throw new Error(o.collateralKind === 'unread' ? 'what this offer takes as collateral could not be read' : 'this offer’s collateral is not taken here');
}

type Raw = Record<string, unknown>;

/** The single collateral a record of `getOffer` states. */
export function singleCollateralFrom(raw: Raw): SingleCollateral {
  const amount = raw.collateralAmount as bigint;
  const max = raw.collateralAmountMax as bigint;
  return {
    collateralKind: 'single',
    collateralAssetType: Number(raw.collateralAssetType),
    collateralAsset: raw.collateralAsset as Hex,
    collateralAmount: amount,
    // A zero ceiling is the protocol's single-amount form (it collapses to
    // the floor), so it is stored as the floor.
    collateralAmountMax: max === 0n ? amount : max,
    collateralAmountFilled: raw.collateralAmountFilled as bigint,
    collateralTokenId: raw.collateralTokenId as bigint,
    collateralQuantity: raw.collateralQuantity as bigint,
  };
}

/** The answer, or `absent` where this network's protocol has no such read,
 *  or `unread` when it refused for any other reason. A source that failed is
 *  thrown (`answerOrNull`'s rule), so the next source is asked. */
async function ask<T>(read: Promise<unknown>): Promise<{ kind: 'answered'; value: T } | { kind: 'absent' } | { kind: 'unread' }> {
  try {
    return { kind: 'answered', value: (await read) as T };
  } catch (e) {
    if (!isContractAnswer(e)) throw e;
    return { kind: refusalFromError(e).code === 'FunctionDoesNotExist' ? 'absent' : 'unread' };
  }
}

interface SetRow {
  kind: number;
  listCount: number;
  low: bigint;
  high: bigint;
  exclusions: readonly bigint[];
}

function setFrom(s: SetRow): CollectionSet | null {
  const kind = Number(s.kind);
  if (kind === 1) return { kind: 'whole', exclusions: s.exclusions };
  if (kind === 2) return { kind: 'range', low: s.low, high: s.high, exclusions: s.exclusions };
  if (kind === 3) return { kind: 'listed', count: Number(s.listCount) };
  return null;
}

/**
 * The collateral of the offer whose `getOffer` record is `raw`, read at `at`.
 * The record itself says when there can be nothing more: a basket is a loan
 * of a token that names no single asset, and a collection offer is a
 * lender's offer of a token against an NFT. Any other offer costs no extra
 * read.
 */
export async function readOfferCollateral(c: PublicClient, diamond: Hex, raw: Raw, at: { blockNumber?: bigint } = {}): Promise<OfferCollateral> {
  const single = singleCollateralFrom(raw);
  // No record (id 0), or a rental: neither has a basket or a set.
  if (raw.id === 0n || Number(raw.assetType) !== ASSET_ERC20) return single;
  if (single.collateralAsset.toLowerCase() === ZERO) {
    const r = await ask<readonly [number, readonly OfferLeg[]]>(c.readContract({ address: diamond, abi: BASKET, functionName: 'getOfferCollateral', args: [raw.id as bigint], ...at }));
    if (r.kind === 'absent') return single;
    if (r.kind === 'unread') return { collateralKind: 'unread' };
    const legs = r.value[1].map((l) => ({ asset: l.asset, amount: l.amount, lenderCapBps: Number(l.lenderCapBps) }));
    if (Number(r.value[0]) === 0) return single;
    return legs.length === 0 ? { collateralKind: 'unread' } : { collateralKind: 'basket', legs };
  }
  if (single.collateralAssetType !== ASSET_ERC20 && Number(raw.offerType) === OFFER_TYPE_LENDER) {
    const r = await ask<readonly [SetRow, bigint, number, number]>(c.readContract({ address: diamond, abi: COLLECTION, functionName: 'getCollectionOffer', args: [raw.id as bigint], ...at }));
    if (r.kind === 'absent') return single;
    if (r.kind === 'unread') return { collateralKind: 'unread' };
    const [row, perLoan, loans, filled] = r.value;
    if (Number(row.kind) === 0) return single;
    const set = setFrom(row);
    if (set === null) return { collateralKind: 'unread' };
    return {
      collateralKind: 'collection',
      collateralAsset: single.collateralAsset,
      collateralAssetType: single.collateralAssetType,
      collateralQuantity: single.collateralQuantity,
      set,
      perLoan,
      loans: Number(loans),
      filled: Number(filled),
    };
  }
  return single;
}

/** What `getOffer` holds for a basket: every field of a single collateral is
 *  zero. The buyer of a basket loan signs them so, beside the legs. */
export const NO_SINGLE_COLLATERAL: SingleCollateral = {
  collateralKind: 'single',
  collateralAssetType: ASSET_ERC20,
  collateralAsset: ZERO,
  collateralAmount: 0n,
  collateralAmountMax: 0n,
  collateralAmountFilled: 0n,
  collateralTokenId: 0n,
  collateralQuantity: 0n,
};

/** A collateral as an offer list knows it: from the chain, or from the
 *  index, which may not have read a request's ceiling or a basket's assets
 *  yet, and does not say whether a lender's offer against an NFT takes one
 *  token or any of a set (`nft`). */
export type ListedCollateral =
  | (Omit<SingleCollateral, 'collateralAmountMax' | 'collateralAmountFilled'> & { collateralAmountMax: bigint | null })
  | { collateralKind: 'basket'; legs: readonly OfferLeg[] | null }
  | CollectionCollateral
  | { collateralKind: 'nft'; collateralAsset: Hex; collateralAssetType: number }
  | { collateralKind: 'unread' };

/** Every asset the collateral names, for a token read. */
export function collateralAssets(o: ListedCollateral): Hex[] {
  if (o.collateralKind === 'basket') return (o.legs ?? []).map((l) => l.asset);
  return o.collateralKind === 'unread' ? [] : [o.collateralAsset];
}

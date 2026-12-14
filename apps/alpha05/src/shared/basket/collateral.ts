/**
 * Basket loans (#4537, part F): how a loan's or an offer's collateral is held,
 * read from the chain's one collateral view (`BasketFacet.getLoanCollateral`
 * / `getOfferCollateral`), and the switch that admits new baskets
 * (`basketsEnabled`).
 *
 * A basket loan keeps its four single collateral fields empty; its two or
 * three legs live in their own record. So a page that read only those fields
 * would show a basket as "no collateral". Every surface that shows a loan's
 * collateral asks {@link collateralShape} first, and a shape it cannot
 * establish is said to be unknown rather than guessed.
 */
import { type Abi, type PublicClient } from 'viem';
import { BasketFacetABI } from '@vaipakam/contracts/abis';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

const BASKET = BasketFacetABI as Abi;

/** `LibVaipakam.CollateralKind`: the order the contract declares. */
export const COLLATERAL_KIND_SINGLE = 0;
export const COLLATERAL_KIND_BASKET = 1;

/** One leg as the chain records it. `openingCapBps` is stamped when the loan
 *  opens (zero on an offer and on a single collateral); `lenderCapBps` is the
 *  lender's own cap for that asset (zero = the tier's cap alone). */
export interface CollateralLeg {
  asset: Hex;
  amount: bigint;
  openingCapBps: number;
  lenderCapBps: number;
}

/** The chain's answer: the kind and the legs (one for a single ERC-20
 *  collateral, none for an NFT collateral or an unknown id). */
export interface CollateralRead {
  kind: number;
  legs: readonly CollateralLeg[];
}

/** What a page may say about a loan's collateral.
 *  - `single`: the loan's own collateral fields describe it.
 *  - `basket`: the legs describe it; the single fields are empty.
 *  - `unknown`: the kind could not be read and the single fields are empty,
 *    so the loan may be a basket; nothing about its collateral is stated. */
export type CollateralShape = { kind: 'single' } | { kind: 'basket'; legs: readonly CollateralLeg[] } | { kind: 'unknown' };

/** The fields of a loan or offer record the rule reads. */
export interface SingleCollateralFields {
  /** `0` = ERC-20, the only kind a basket leg may be. */
  assetType: number;
  collateralAsset: Hex;
}

const ZERO = '0x0000000000000000000000000000000000000000';

/**
 * The one rule for a loan's (or offer's) collateral shape.
 *
 * The chain's kind decides when it was read. When it was not (the read
 * reverted: a network whose platform predates baskets answers every unknown
 * view that way), the single fields decide only where they can: a record that
 * names a collateral asset is single, because a basket leaves that field
 * empty. An ERC-20 record with no collateral asset named could be a basket,
 * so its shape is unknown. A rental (an NFT lent) is never a basket.
 */
export function collateralShape(record: SingleCollateralFields, read: CollateralRead | null): CollateralShape {
  if (read !== null) {
    if (read.kind === COLLATERAL_KIND_BASKET) return { kind: 'basket', legs: read.legs };
    if (read.kind === COLLATERAL_KIND_SINGLE) return { kind: 'single' };
    // A kind this build does not know is never read as single.
    return { kind: 'unknown' };
  }
  if (record.assetType !== 0) return { kind: 'single' };
  return record.collateralAsset.toLowerCase() === ZERO ? { kind: 'unknown' } : { kind: 'single' };
}

type RawLeg = { asset: Hex; amount: bigint; openingCapBps: number | bigint; lenderCapBps: number | bigint };

function toRead(raw: readonly [number | bigint, readonly RawLeg[]]): CollateralRead {
  const [kind, legs] = raw;
  return {
    kind: Number(kind),
    legs: legs.map((l) => ({ asset: l.asset, amount: l.amount, openingCapBps: Number(l.openingCapBps), lenderCapBps: Number(l.lenderCapBps) })),
  };
}

type At = { blockNumber?: bigint };

/** A loan's collateral as the chain holds it; `null` when the view reverted
 *  (a platform without it). A failed source throws, as every own-rail read. */
export async function readLoanCollateral(client: PublicClient, diamond: Hex, loanId: bigint, at: At = {}): Promise<CollateralRead | null> {
  const raw = await answerOrNull(
    client.readContract({ address: diamond, abi: BASKET, functionName: 'getLoanCollateral', args: [loanId], ...at }) as Promise<readonly [number, readonly RawLeg[]]>,
  );
  return raw === null ? null : toRead(raw);
}

/** An offer's collateral as the chain holds it; `null` when the view reverted. */
export async function readOfferCollateral(client: PublicClient, diamond: Hex, offerId: bigint, at: At = {}): Promise<CollateralRead | null> {
  const raw = await answerOrNull(
    client.readContract({ address: diamond, abi: BASKET, functionName: 'getOfferCollateral', args: [offerId], ...at }) as Promise<readonly [number, readonly RawLeg[]]>,
  );
  return raw === null ? null : toRead(raw);
}

/** Whether new basket offers and loans are admitted here; `null` when the
 *  view reverted (a platform without baskets), which a page says as unread. */
export async function readBasketsEnabled(client: PublicClient, diamond: Hex, at: At = {}): Promise<boolean | null> {
  return answerOrNull(client.readContract({ address: diamond, abi: BASKET, functionName: 'basketsEnabled', args: [], ...at }) as Promise<boolean>);
}

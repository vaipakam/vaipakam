/**
 * apps/keeper — #4537 part D1: no single-collateral pass acts on a basket loan.
 *
 * A basket loan holds two or three ERC-20 legs in its own record
 * (`BasketFacet.getLoanCollateral`), and its single collateral fields stay
 * empty: `collateralAsset` is the zero address. Every pass that sells a loan's
 * collateral (the health-factor liquidation and its discounted and in-kind
 * branches, the past-grace default, the periodic interest sale, the exit
 * instruction) quotes `collateralAsset`, so on a basket loan it would quote a
 * sale of the zero address, or retry a revert every run. Until the basket
 * close-out entries land (part C2 / C3) and the passes route to them (part D2 /
 * D3), each of those passes asks this module first, at the point where it has
 * decided the loan's step is due, and passes over a basket loan with a stated
 * reason.
 *
 * The rule fails closed (design thread, 2026-12-15):
 *  - The loan's kind is read from the contract (`getLoanCollateral`), not
 *    inferred from an empty field. An ERC-20 loan whose kind cannot be read,
 *    or whose signals disagree (an empty collateral field on a loan the
 *    contract calls Single, or a named one on a loan it calls Basket), is
 *    skipped as `unread` and never treated as single collateral.
 *  - One exception, and it is the Diamond's own answer: a Diamond that does
 *    not route `getLoanCollateral` (`FunctionDoesNotExist`) predates baskets
 *    and holds none, so a loan there that names its collateral is single.
 *  - An NFT collateral is never a basket (a basket's legs are ERC-20s), so it
 *    needs no read; an NFT-typed loan with no collateral named is `unread`.
 *
 * Every basket or unread skip is an ACTIONABLE skip (the pass only asks once
 * the loan's step is due), so it is counted and alerted to the operators once
 * per loan, step and state: "this keeper has no basket route". A routine skip
 * (a loan not due) never reaches this module and alerts nothing.
 *
 * Two passes cannot reach that point on a basket loan, because a contract
 * read they make first refuses a basket (`BasketNotSupported`): the
 * health-factor scan and the exit preview. They note the refusal itself
 * ({@link isBasketRefusal}, {@link basketRefusedReason}): the liquidator
 * because a basket loan's health is then unwatched, the exit runner because
 * the preview refuses only a loan whose holder has an exit instruction set.
 */
import { type Abi, type Address, type PublicClient, zeroAddress } from 'viem';
import { BasketFacetABI } from '@vaipakam/contracts/abis';
import { summarizeFailure } from '@vaipakam/lib/errorDescription';
import type { Env } from './env';
import { sendOpsAlertDigest, type OpsAlertEntry, type OpsAlertOutcome } from './opsAlert';
import { extractRevertName, extractRevertSelector } from '@vaipakam/lib/revertData';
import { isUnroutedRead } from './remitDayStatus';

const BASKET_ABI = BasketFacetABI as Abi;

/** `LibVaipakam.AssetType.ERC20`. */
const ASSET_TYPE_ERC20 = 0;
/** `LibVaipakam.CollateralKind`, in declaration order. */
const KIND_SINGLE = 0;
const KIND_BASKET = 1;

/** The single collateral fields every pass already reads from `getLoanDetails`. */
export interface SingleCollateralFields {
  collateralAsset: string;
  collateralAssetType: number | bigint;
}

/** What the contract said about the loan's collateral kind. */
export type CollateralKindRead =
  | { kind: 'read'; collateralKind: number; legs: readonly Address[] }
  /** The Diamond routes no `getLoanCollateral`: it predates baskets. */
  | { kind: 'unrouted' }
  | { kind: 'failed'; error: string };

/** How a pass may treat the loan's collateral. */
export type CollateralClass =
  | { kind: 'single' }
  | { kind: 'basket'; legs: readonly Address[] }
  | { kind: 'unread'; why: string };

function isZero(a: string): boolean {
  return a.toLowerCase() === zeroAddress;
}

/** Whether classifying this loan needs the contract's kind read. Only an
 *  ERC-20 collateral can be a basket. */
export function needsKindRead(fields: SingleCollateralFields): boolean {
  return Number(fields.collateralAssetType) === ASSET_TYPE_ERC20;
}

/** The loan's class from its single fields and, for an ERC-20 collateral, the
 *  contract's kind read. Pure; the rule is in the module header. */
export function classifyCollateral(fields: SingleCollateralFields, read: CollateralKindRead | null): CollateralClass {
  const empty = isZero(fields.collateralAsset);
  if (!needsKindRead(fields)) {
    return empty ? { kind: 'unread', why: 'an NFT collateral with no asset named' } : { kind: 'single' };
  }
  if (read === null) return { kind: 'unread', why: 'collateral kind not read' };
  if (read.kind === 'unrouted') {
    // A Diamond with no basket views holds no baskets.
    return empty
      ? { kind: 'unread', why: 'no collateral named, and this Diamond has no collateral-kind view' }
      : { kind: 'single' };
  }
  if (read.kind === 'failed') return { kind: 'unread', why: `collateral kind unread (${read.error})` };
  if (read.collateralKind === KIND_BASKET) {
    return empty
      ? { kind: 'basket', legs: read.legs }
      : { kind: 'unread', why: 'the contract calls it a basket but its single collateral field names an asset' };
  }
  if (read.collateralKind === KIND_SINGLE) {
    return empty
      ? { kind: 'unread', why: 'the contract calls it single collateral but no collateral asset is named' }
      : { kind: 'single' };
  }
  return { kind: 'unread', why: `unknown collateral kind ${read.collateralKind}` };
}

/** `getLoanCollateral(loanId)`, as a {@link CollateralKindRead}. Never throws. */
export async function readCollateralKind(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  blockNumber?: bigint,
): Promise<CollateralKindRead> {
  try {
    const res = (await client.readContract({
      address: diamond,
      abi: BASKET_ABI,
      functionName: 'getLoanCollateral',
      args: [loanId],
      ...(blockNumber !== undefined ? { blockNumber } : {}),
    })) as readonly [number | bigint, readonly { asset: Address }[]];
    return { kind: 'read', collateralKind: Number(res[0]), legs: res[1].map((l) => l.asset) };
  } catch (err) {
    return isUnroutedRead(err) ? { kind: 'unrouted' } : { kind: 'failed', error: summarizeFailure(err) };
  }
}

/** Prefixes of the skip reasons this module gives, so a pass's runner can
 *  pick them out of its ordinary skips ({@link BasketSkips.note}). */
export const BASKET_SKIP_PREFIX = 'basket-no-route';
export const BASKET_UNREAD_PREFIX = 'basket-check-unread';

/** The skip reason for a loan whose class is not single, or null. `step` is
 *  what the pass was about to do, in a few words. */
export function basketSkipReason(cls: CollateralClass, step: string): string | null {
  if (cls.kind === 'single') return null;
  if (cls.kind === 'basket') {
    return `${BASKET_SKIP_PREFIX} (${step}: a basket loan of ${cls.legs.length} legs; this keeper has no basket route yet)`;
  }
  return `${BASKET_UNREAD_PREFIX} (${step}: ${cls.why}; not treated as single collateral)`;
}

/** The whole check one pass makes before it quotes or sends: read the kind
 *  where it is needed, classify, and give the skip reason (null when the loan
 *  is single collateral and the pass may go on). */
export async function basketVerdict(
  client: PublicClient,
  diamond: Address,
  loanId: bigint,
  fields: SingleCollateralFields,
  step: string,
  blockNumber?: bigint,
): Promise<string | null> {
  const read = needsKindRead(fields) ? await readCollateralKind(client, diamond, loanId, blockNumber) : null;
  return basketSkipReason(classifyCollateral(fields, read), step);
}

/** Basket skips counted since the process started, per pass and kind. */
const COUNTS = new Map<string, number>();

/** The counts {@link BasketSkips.note} has taken, as `pass:kind` → count. */
export function basketSkipCounts(): ReadonlyMap<string, number> {
  return COUNTS;
}

/** One alert per loan, step and state: it re-sends only after this long. */
export const BASKET_ALERT_INTERVAL_SEC = 30 * 24 * 3600;

/** Whether a failed read is the contract refusing a basket loan on a
 *  single-collateral path (`BasketNotSupported`, from `LibLoanCollateral`). */
export function isBasketRefusal(err: unknown): boolean {
  if (err === undefined || err === null) return false;
  return (
    extractRevertName(err) === 'BasketNotSupported' ||
    extractRevertSelector(err) === BASKET_NOT_SUPPORTED_SELECTOR ||
    /BasketNotSupported|0x4ca3ee87/.test(String(err))
  );
}

/** `BasketNotSupported(bytes4)`, named by selector where a read's ABI does not
 *  carry the error. */
const BASKET_NOT_SUPPORTED_SELECTOR = '0x4ca3ee87';

/** The skip reason for a loan whose single-collateral read the contract
 *  refused as a basket, so its kind is known but its step is not readable. */
export function basketRefusedReason(step: string): string {
  return `${BASKET_SKIP_PREFIX} (${step}: the contract refuses this read for a basket loan; this keeper has no basket route yet)`;
}

/**
 * One pass's basket skips on one chain in one run. A skip is noted inside the
 * pass's loan loop, which only counts it and keeps it (no I/O, so an alert
 * can never spend the loop's read window); the alerts go out once, after the
 * loop, as one digest bounded by the pass's own deadline ({@link flush}).
 * Each loan keeps its own key, so each re-sends only after
 * {@link BASKET_ALERT_INTERVAL_SEC} (Codex #4597 r1).
 */
export class BasketSkips {
  private readonly entries = new Map<string, OpsAlertEntry>();

  constructor(
    readonly pass: string,
    readonly chainId: number,
  ) {}

  /** After the pass logs a skip: when the reason is one of this module's,
   *  count and keep it, and say so. Any other reason is left alone. */
  note(loanId: bigint, reason: string): boolean {
    const kind = reason.startsWith(BASKET_SKIP_PREFIX)
      ? 'basket'
      : reason.startsWith(BASKET_UNREAD_PREFIX)
        ? 'unread'
        : null;
    if (kind === null) return false;
    const counter = `${this.pass}:${kind}`;
    COUNTS.set(counter, (COUNTS.get(counter) ?? 0) + 1);
    const key = `basket-skip:${this.chainId}:${this.pass}:${loanId}:${kind}`;
    this.entries.set(key, { key, id: `loan=${loanId}`, detail: reason, group: kind });
    return true;
  }

  /** The skips noted so far. */
  get size(): number {
    return this.entries.size;
  }

  /** Send the noted skips as one digest, its work bounded by `deadline`
   *  (absolute ms). Nothing noted sends nothing. Never throws. */
  async flush(
    env: Env,
    deadline: number,
    send: typeof sendOpsAlertDigest = sendOpsAlertDigest,
  ): Promise<OpsAlertOutcome> {
    if (this.entries.size === 0) return 'suppressed';
    try {
      return await send(
        env,
        (n) => `Keeper ${this.pass} chain=${this.chainId}: ${n} basket loan${n === 1 ? '' : 's'} not acted on:`,
        [...this.entries.values()],
        'A basket loan holds its collateral in two or three legs, and this keeper has no basket route yet, so the step was not taken. A loan whose collateral kind could not be settled is never treated as single collateral. Each is in the keeper journal.',
        BASKET_ALERT_INTERVAL_SEC,
        undefined,
        this.chainId,
        deadline,
      );
    } catch {
      return 'failed';
    }
  }
}

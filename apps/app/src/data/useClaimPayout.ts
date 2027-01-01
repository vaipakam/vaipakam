/**
 * What a claim pays out, in words — the one composition every claim
 * surface reads (UX3-004, 2026-10-03 live review).
 *
 * Moved verbatim out of the Claims page's `ClaimRow`, which was the only
 * surface stating the amount: the Claim-everything checklist on the same
 * page said "your proceeds", the loan page's button said "Claim my funds",
 * and the Positions list carried a bare "Claim waiting" chip. A user being
 * asked to act on money sees the figure wherever they are asked.
 *
 * `what` is the payout (an exact amount whenever `getClaimable` named one,
 * otherwise a plain description that never overstates — see the branch
 * comments); `why` is the one-clause reason the claim exists.
 *
 * #2662 — every amount it writes, in the payout and in the note beside it,
 * is EXACT by default: the loan page's claim confirmation and the
 * Claim-everything checklist are what the user consents to, and a rounded
 * figure there can stand for a different on-chain amount. A row that only
 * links to the loan page (the Claims list, the Positions list) asks for
 * `'rounded'`; the exact figure is on the page it opens.
 */
import { copy } from '../content/copy';
import { useTokenMeta } from '../contracts/erc20';
import { AssetType } from '../lib/types';
import { formatTokenAmount, formatTokenAmountExact, shortAddress } from '../lib/format';
import type { ClaimableLoan, OwedAtDefaultRead, OwedAtInternalMatchRead } from './claimables';

export interface ClaimPayoutText {
  /** The payout itself. */
  what: string;
  /** Why the claim exists, in one clause. */
  why: string;
  /** A comparison worth stating beside the payout, when there is one. */
  note?: string;
  /** #2373 r3 — the payout is what is RECORDED now and the claim itself can
   *  change it (a fallback claim retries settlement first). Surfaces label it
   *  "recorded", never "you will receive". `what` already carries the
   *  qualifier, so a surface that ignores this flag still never promises. */
  provisional?: boolean;
  /** What the claim can cost for good: a recorded amount whose token may
   *  deliver less than the record gives up. It says nothing about whether the
   *  payout can change, so it is separate from `note` and `provisional`, and
   *  every surface states it ({@link payoutNotes}, or the confirmation's own
   *  "what you can lose" row). */
  canLose?: string;
}

/**
 * The words a claim surface puts beside the payout: the one rule for all of
 * them. `'context'` (the loan page and the claims list) also carries the
 * comparison a final payout comes with; `'consent'` (a line the user acts on
 * or that has no room for context) carries only what can still change and
 * what can be lost. Null when there is nothing to say.
 */
export function payoutNotes(
  text: Pick<ClaimPayoutText, 'note' | 'provisional' | 'canLose'>,
  where: 'context' | 'consent',
): string | null {
  const note = where === 'context' || text.provisional ? text.note : undefined;
  return [note, text.canLose].filter(Boolean).join(' ') || null;
}

/** How the amounts are written (#2662): `'exact'` — every digit the token
 *  carries — for any surface that asks the user to claim or confirms what
 *  the claim pays; `'rounded'` only for a list that points elsewhere. */
export type PayoutPrecision = 'exact' | 'rounded';

/** Writes a raw token amount at the token's decimals (a decimal string is
 *  accepted, as the indexer carries some amounts that way). */
export type AmountFormatter = (raw: bigint | string, decimals: number) => string;

export function amountFormatter(precision: PayoutPrecision): AmountFormatter {
  return precision === 'exact'
    ? formatTokenAmountExact
    : (raw, decimals) => formatTokenAmount(raw, decimals);
}

export function useClaimPayoutText(
  loan: ClaimableLoan,
  precision?: PayoutPrecision,
): ClaimPayoutText;
export function useClaimPayoutText(
  loan: ClaimableLoan | undefined,
  precision?: PayoutPrecision,
): ClaimPayoutText | null;
/** Accepts `undefined` so a page can call it ABOVE its early returns (the
 *  hooks-order rule; #1511) before it knows whether a claim exists — the
 *  token-metadata reads it makes are disabled for an absent leg. */
export function useClaimPayoutText(
  loan: ClaimableLoan | undefined,
  precision: PayoutPrecision = 'exact',
): ClaimPayoutText | null {
  // Rentals have an NFT principal leg and often no collateral — never
  // format them through the ERC-20 loan template.
  const isRental = loan !== undefined && loan.assetType !== AssetType.ERC20;
  const principalMeta = useTokenMeta(!loan || isRental ? undefined : loan.lendingAsset);
  const collateralMeta = useTokenMeta(loan?.collateralAsset);
  // Every lane the claim transaction pays, each with its own token. Held
  // proceeds are paid in ONE
  // asset — the loan asset for an ERC-20 loan, the prepay asset for a
  // rental (ClaimFacet withdraws the whole accumulator in `principalAsset` /
  // `prepayAsset`) — so they are stated as an amount too (#2373 r5; an
  // earlier comment here assumed mixed assets and showed no number).
  const claimAssetMeta = useTokenMeta(loan?.claim.asset ?? undefined);
  const surplusMeta = useTokenMeta(loan?.claim.surplus?.asset);
  const extraMeta = useTokenMeta(loan?.claim.extraCollateral?.asset);
  // #4537 C4 — a basket has at most three legs, so the held rest's token
  // details are read through three fixed calls (the hooks order never moves).
  const restMeta = [
    useTokenMeta(loan?.claim.heldRest?.[0]?.asset),
    useTokenMeta(loan?.claim.heldRest?.[1]?.asset),
    useTokenMeta(loan?.claim.heldRest?.[2]?.asset),
  ];
  // #4537 C4 (Codex #4824 r6) — the lender's recorded basket slices, read
  // the same way (at most three legs).
  const sliceList = loan?.claim.lenderSlices ?? [];
  const sliceMeta = [
    useTokenMeta(sliceList[0]?.asset),
    useTokenMeta(sliceList[1]?.asset),
    useTokenMeta(sliceList[2]?.asset),
  ];
  const hasHeld = loan !== undefined && loan.role === 'lender' && loan.claim.heldForLender > 0n;
  const heldMeta = useTokenMeta(hasHeld ? (loan?.claim.heldAsset ?? undefined) : undefined);
  if (!loan) return null;
  const labels = copy.claims.row;
  const fmt = amountFormatter(precision);
  const base = laneAmount(loan.claim.amount, claimAssetMeta, fmt);
  // A held asset the probe could not resolve is stated as unreadable, not
  // as loading: no read is in flight that could ever name it.
  const held = hasHeld
    ? laneAmount(loan.claim.heldForLender, loan.claim.heldAsset ? heldMeta : { isError: true }, fmt)
    : null;
  const defaulted = loan.status === 'defaulted' || loan.status === 'liquidated';
  // Claimable proper-close group: repaid or internal_matched. NOT
  // `settled` — ClaimFacet rejects Settled on both claim paths (claims
  // already consumed), and the claimables hook filters those out.
  const properClose = loan.status === 'repaid' || loan.status === 'internal_matched';
  const collateralStr = collateralMeta.data
    ? `${fmt(loan.collateralAmount, collateralMeta.data.decimals)} ${collateralMeta.data.symbol}`
    : 'collateral';

  // #2374 — writes an amount of the principal asset; null while its details
  // load or once they failed (`formatUnreadable` tells the two apart).
  const format = principalMeta.data
    ? (amount: bigint) =>
        `${fmt(amount, principalMeta.data!.decimals)} ${principalMeta.data!.symbol}`
    : null;
  const formatUnreadable = !principalMeta.data && principalMeta.isError;

  let what: string;
  let why: string;
  /** Optional one-line comparison or caveat beside the payout. */
  let note: string | undefined;
  let provisional = false;
  let canLose: string | undefined;
  if (isRental) {
    const again = loan.claim.claimAgain || loan.claim.waitingOnly;
    what = rentalPayoutWhat({
      role: loan.role,
      base,
      held,
      nft: `NFT ${shortAddress(loan.lendingAsset)} #${loan.tokenId}`,
      nftOwed: loan.claim.hasRentalNftReturn,
      again,
      labels,
    });
    why = loan.role === 'lender' ? labels.whyRentalEnded : labels.whyRentalClosed;
  } else if (loan.role === 'lender' && loan.claim.slicesOnly) {
    // #4537 C4 (Codex #4824 r7) — the claim already ran; only basket
    // collateral a token refused is still recorded for this side.
    const slices = sliceList
      .map((sl, i) => laneAmount(sl.amount, sliceMeta[i] ?? { isError: true }, fmt))
      .filter((l): l is LaneAmount => l !== null);
    what = basketSlicesWhat(slices, labels);
    why = labels.whyBasketSlicesKept;
    canLose = labels.basketSliceMayArriveShort;
  } else if (loan.role === 'lender' && loan.claim.claimAgain) {
    // The claim ran and a token refused a part of it: only what is left is
    // named, never the loan's whole payout again.
    what = joinLanes([
      held ? labels.heldFor(amountPhrase(held, labels)) : null,
      ...sliceList.map((sl, i) =>
        labels.basketSlice(
          amountPhrase(laneAmount(sl.amount, sliceMeta[i] ?? { isError: true }, fmt) ?? { kind: 'unreadable' }, labels),
        ),
      ),
    ]);
    why = labels.whyClaimAgain;
    if (sliceList.length > 0) canLose = labels.basketSliceMayArriveShort;
  } else if (loan.role === 'lender') {
    const kind = properClose ? 'proper' : loan.status === 'fallback_pending' ? 'fallback' : 'default';
    // #2440 — a fungible claim a close-out recorded at ZERO (the token
    // delivered nothing): an amount, not "the collateral itself".
    const recordedZero =
      loan.claim.asset !== null && loan.claim.amount === 0n && loan.claim.assetType === AssetType.ERC20;
    const slices = sliceList
      .map((sl, i) => laneAmount(sl.amount, sliceMeta[i] ?? { isError: true }, fmt))
      .filter((l): l is LaneAmount => l !== null);
    const hasSlices = slices.length > 0;
    what = lenderPayoutWhat({
      slices,
      kind,
      base,
      recordedZero,
      nftClaim: nftClaimLabel(loan.claim),
      held,
      principalPlusInterest: principalMeta.data
        ? labels.principalPlusInterest(
            fmt(loan.principal, principalMeta.data.decimals),
            principalMeta.data.symbol,
          )
        : null,
      collateral: collateralStr,
      labels,
    });
    if (kind === 'proper') {
      why = loan.status === 'repaid' ? labels.whyRepaidLender : labels.whyInternalMatchLender;
      // #2427 — what internal matching cleared, and what the matches paid
      // toward its principal, as the protocol recorded them.
      if (loan.status === 'internal_matched') {
        note = internalMatchNote({ owed: loan.claim.owedAtInternalMatch, format, formatUnreadable, labels });
      }
    } else if (kind === 'fallback') {
      why = labels.whyFallbackPending;
      // #2373 r3 (P1) — `claimAsLender` first attempts an internal match
      // (the app sends no retry-swap quotes, so that is the only rewrite it
      // can trigger), and a full or partial match pays the loan asset
      // instead. What is recorded now is therefore not a promise.
      // #2426 r2 — the fallback's entry IS the default, so its recorded debt
      // is stated too; never compared, since the payout itself can change.
      note = fallbackPendingNote({ owed: loan.claim.owedAtDefault, format, formatUnreadable, labels });
      provisional = true;
    } else {
      why = labels.whyDefaultLender;
      // UX3-005 — say what the recovery is and what the app cannot know
      // about it. #2373 r1 (P1): no read here carries what the loan owed
      // when it defaulted, and the loan's current principal is not what the
      // holder lent, so no shortfall is computed; the note states that
      // unknown instead.
      note = defaultRecoveryNote({
        // #2373 r2 — from the RAW claim, not from whether the amount could
        // be formatted yet: a cash recovery whose symbol is still loading
        // is not "the collateral itself".
        // #2440 — a claim recorded at zero is a recovery of nothing, not
        // the collateral.
        inKind: loan.claim.amount === 0n && !recordedZero,
        // #4537 C4 — basket slices beside the claim are part of the
        // recovery, in other assets, so the claim alone is not compared.
        hasHeld: hasHeld || hasSlices,
        // #2374 — what the protocol recorded the loan owed at default, and
        // the recovery in the same asset (null when the claim pays another).
        owed: loan.claim.owedAtDefault,
        recovered:
          loan.claim.asset !== null &&
          loan.claim.asset.toLowerCase() === loan.lendingAsset.toLowerCase()
            ? loan.claim.amount
            : null,
        format,
        formatUnreadable,
        labels,
      });
    }
    // A slice is paid as it arrives, and the record gives up the whole of it.
    if (hasSlices) canLose = labels.basketSliceMayArriveShort;
  } else {
    what = borrowerPayoutWhat({
      status: loan.status,
      base,
      returnedNft: nftClaimLabel(loan.claim),
      // The frozen swap-to-repay surplus.
      surplus: loan.claim.surplus ? laneAmount(loan.claim.surplus.amount, surplusMeta, fmt) : null,
      // Collateral still liened in a different asset from the claim row.
      extraCollateral: loan.claim.extraCollateral
        ? laneAmount(loan.claim.extraCollateral.amount, extraMeta, fmt)
        : null,
      // Basket collateral held for the borrower's side, one lane per leg.
      heldRest: (loan.claim.heldRest ?? [])
        .map((r, i) => laneAmount(r.amount, restMeta[i] ?? { isError: true }, fmt))
        .filter((l): l is LaneAmount => l !== null),
      collateral: collateralStr,
      labels,
    });
    why = defaulted
      ? labels.whyDefaultBorrower
      : loan.status === 'internal_matched'
        ? labels.whyInternalMatchBorrower
        : labels.whyRepaidBorrower;
  }

  if (loan.role === 'lender' && loan.claim.claimAgain) why = labels.whyClaimAgain;
  if (loan.claim.waitingOnly) {
    what = labels.waitingPaymentsWhat(loan.claim.waitingPayments);
    why = labels.whyWaitingPayments;
  } else if (loan.claim.finalPaymentWaits || loan.claim.waitingPayments > 0) {
    // Neither figure above includes a payment that still waits with its payer
    // as more than what was recorded when it was refused.
    const waiting = [
      loan.claim.finalPaymentWaits ? labels.finalPaymentWaits : null,
      loan.claim.waitingPayments > 0 ? labels.waitingPaymentsBeside(loan.claim.waitingPayments) : null,
    ].filter((l): l is string => l !== null);
    note = [note, ...waiting].filter(Boolean).join(' ');
    provisional = true;
  }

  return { what, why, note, provisional, canLose };
}

type RowLabels = typeof copy.claims.row;

/** What a claim's confirmation says it pays (#2373 r5/r6). A stated
 *  unknown — checking, could not confirm, nothing waiting — WINS over any
 *  payout text, because a failed background refetch keeps the previous data
 *  while the page already reports the payout as unconfirmed. Null means the
 *  caller falls back to its generic description (no claim read yet). */
export function receiptPayout(
  unknown: string | null,
  text: Pick<ClaimPayoutText, 'what'> | null,
): string | null {
  return unknown ?? text?.what ?? null;
}

/** One fungible lane's amount, as far as the app knows it (#2373 r5 root
 *  fix). Every lane — the claim row, the swap surplus, added collateral,
 *  held proceeds — goes through this one type, so a lane is never left out
 *  while its token details load, and a token whose details cannot be read
 *  at all is said to be unreadable instead of loading forever. */
export type LaneAmount =
  | { kind: 'known'; text: string }
  | { kind: 'loading' }
  | { kind: 'unreadable' };

export function laneAmount(
  amount: bigint,
  meta: { data?: { decimals: number; symbol: string }; isError: boolean },
  fmt: AmountFormatter = formatTokenAmountExact,
): LaneAmount | null {
  if (amount <= 0n) return null;
  if (meta.data) {
    return { kind: 'known', text: `${fmt(amount, meta.data.decimals)} ${meta.data.symbol}` };
  }
  return meta.isError ? { kind: 'unreadable' } : { kind: 'loading' };
}

/** The amount as words usable inside a sentence. */
export function amountPhrase(amount: LaneAmount, labels: RowLabels): string {
  if (amount.kind === 'known') return amount.text;
  return amount.kind === 'loading' ? labels.amountLoadingInline : labels.amountUnreadableInline;
}

/** Join lanes into one line that opens a sentence. */
function joinLanes(lanes: (string | null)[]): string {
  return capitalizeFirst(lanes.filter((l): l is string => Boolean(l)).join(' + '));
}

/** The NFT a claim row pays, named — or null for a fungible claim. A
 *  non-fungible claim carries `amount == 0`, so it must be named from the
 *  row's own asset type and token id or it vanishes beside other lanes. */
export function nftClaimLabel(claim: {
  asset: string | null;
  assetType: number;
  tokenId: bigint;
  quantity: bigint;
}): string | null {
  if (claim.assetType === AssetType.ERC20 || !claim.asset) return null;
  const qty = claim.assetType === AssetType.ERC1155 && claim.quantity > 1n ? ` ×${claim.quantity}` : '';
  return `NFT ${shortAddress(claim.asset)} #${claim.tokenId}${qty}`;
}

/** A rental claim (#2373 r5). Pure. The lender's fee payout and held
 *  proceeds are stated, or stated as loading / unreadable, never dropped. */
export function rentalPayoutWhat(args: {
  role: 'lender' | 'borrower';
  base: LaneAmount | null;
  held: LaneAmount | null;
  nft: string;
  /** The lent NFT is still to come back (always so before the first claim). */
  nftOwed?: boolean;
  /** The claim ran before: its fees were paid, only what is left is named. */
  again?: boolean;
  labels: RowLabels;
}): string {
  const { labels } = args;
  if (args.role === 'borrower') {
    return args.base
      ? capitalizeFirst(labels.bufferBack(amountPhrase(args.base, labels)))
      : labels.prepaidBufferBack;
  }
  const heldLane = args.held ? labels.heldFor(amountPhrase(args.held, labels)) : null;
  if (args.again) return joinLanes([args.nftOwed ? labels.nftBack(args.nft) : null, heldLane]);
  const main = args.base
    ? labels.feesNftBack(amountPhrase(args.base, labels), args.nft)
    : labels.rentalFeesNftBack(args.nft);
  return joinLanes([main, heldLane]);
}

/** The lender's payout (#2373 r4/r5). Pure, so the rule is tested rather
 *  than read. The claim row's own payout — an amount (known, loading or
 *  unreadable) or an NFT — comes first, and held proceeds sit beside it,
 *  never instead of it. */
export function lenderPayoutWhat(args: {
  kind: 'proper' | 'fallback' | 'default';
  base: LaneAmount | null;
  /** #2440 — the claim row names its asset and an amount of zero: a forced
   *  close-out that received nothing. The claim pays nothing and closes the
   *  position, and the payout says so. */
  recordedZero?: boolean;
  nftClaim: string | null;
  held: LaneAmount | null;
  /** #4537 C4 (Codex #4824 r6) — the lender's recorded basket slices, one
   *  lane per leg; the claim moves them beside its row. */
  slices?: LaneAmount[];
  /** A proper close with no amount named: principal + interest, described. */
  principalPlusInterest: string | null;
  /** Describes the collateral when the claim names nothing. */
  collateral: string;
  labels: RowLabels;
}): string {
  const { labels } = args;
  const heldLane = args.held ? labels.heldFor(amountPhrase(args.held, labels)) : null;
  const named = args.base?.kind === 'known' ? args.base.text : args.nftClaim;
  const unnamedAmount = args.base && args.base.kind !== 'known' ? amountPhrase(args.base, labels) : null;
  if (args.kind === 'proper') {
    if (named || unnamedAmount) return joinLanes([named ?? unnamedAmount, heldLane]);
    if (heldLane) return joinLanes([heldLane]);
    if (args.recordedZero) return labels.nothingRecovered;
    return args.principalPlusInterest ?? labels.repaidFunds;
  }
  if (args.kind === 'fallback') {
    if (args.recordedZero && !named && !unnamedAmount && !heldLane) {
      return labels.provisionalAmount(labels.nothingRecordedYet);
    }
    // #2373 r7 (P1) — the gross collateral describes the claim only when
    // NOTHING else is recorded. A partial internal match can scale the
    // lender's slice to zero and leave the proceeds held (ClaimFacet keeps
    // that state on purpose); then the claim transfers no collateral, and
    // naming it beside the held proceeds would promise an asset that never
    // moves.
    const main = named
      ? labels.collateralLabel(named)
      : (unnamedAmount ?? (heldLane ? null : labels.collateralLabel(args.collateral)));
    return labels.provisionalAmount(joinLanes([main, heldLane]));
  }
  // #4537 C4 — a basket's in-kind slices sit beside the claim row like held
  // proceeds; a basket closed in kind before any leg sold has a zero row and
  // these as its whole payout, never "nothing recovered".
  const besides = [
    heldLane,
    ...(args.slices ?? []).map((sl) => labels.basketSlice(amountPhrase(sl, labels))),
  ].filter((l): l is string => Boolean(l));
  if (named) return labels.recoveredFromDefault(named, besides.length > 0 ? ` + ${besides.join(' + ')}` : '');
  if (unnamedAmount || besides.length > 0) return joinLanes([unnamedAmount, ...besides]);
  if (args.recordedZero) return labels.nothingRecovered;
  return labels.defaultRecovery(args.collateral);
}

/** #4537 C4 (Codex #4824 r7) — basket collateral still recorded for the
 *  lender's side after its claim ran, one lane per leg. Pure. */
export function basketSlicesWhat(slices: LaneAmount[], labels: RowLabels): string {
  return joinLanes(slices.map((sl) => labels.basketSlice(amountPhrase(sl, labels))));
}

/** The borrower's payout as ONE list of lanes (#2373 r3/r5). Pure. Every
 *  lane the claim transaction pays contributes a part; a lane whose token
 *  details are loading or unreadable says so rather than vanishing. */
export function borrowerPayoutWhat(args: {
  status: ClaimableLoan['status'];
  base: LaneAmount | null;
  /** An NFT handed back with no fungible amount — a lane in its own right,
   *  never one another lane may stand in for. */
  returnedNft: string | null;
  surplus: LaneAmount | null;
  extraCollateral: LaneAmount | null;
  /** #4537 C4 — basket collateral held for the borrower's side, per leg. */
  heldRest?: LaneAmount[];
  /** Describes the collateral when no lane names an amount. */
  collateral: string;
  labels: RowLabels;
}): string {
  const { labels } = args;
  const lanes: string[] = [];
  if (args.base?.kind === 'known') {
    lanes.push(
      args.status === 'repaid' ? labels.collateralBackWithAmount(args.base.text) : args.base.text,
    );
  } else if (args.base) {
    lanes.push(amountPhrase(args.base, labels));
  } else if (args.returnedNft) {
    lanes.push(labels.collateralBack(args.returnedNft));
  }
  if (args.surplus) lanes.push(labels.swapSurplus(amountPhrase(args.surplus, labels)));
  if (args.extraCollateral) lanes.push(labels.extraCollateral(amountPhrase(args.extraCollateral, labels)));
  for (const rest of args.heldRest ?? []) lanes.push(labels.basketRestHeld(amountPhrase(rest, labels)));
  if (lanes.length > 0) return joinLanes(lanes);
  if (args.status === 'defaulted' || args.status === 'liquidated') return labels.surplusAfterLiquidation;
  if (args.status === 'internal_matched') return labels.residualAfterMatch;
  return labels.collateralBack(args.collateral);
}

/** Upper-case the first character, so a list whose first lane is written
 *  as a continuation ("an amount left over…") still opens a sentence. */
function capitalizeFirst(text: string): string {
  return text.length > 0 ? text.charAt(0).toLocaleUpperCase() + text.slice(1) : text;
}

/** The line beside a defaulted lender claim (UX3-005, revised #2373 r1/r5).
 *  Pure, so the rule is tested rather than read. It NEVER states a figure:
 *  the amount the loan owed at default is not available to the app, and
 *  the loan's current principal is not a substitute (it moves with partial
 *  repayment and settlement, and a buyer of the position never lent it). */
type OwedLabels = Pick<
  RowLabels,
  | 'compareInKind'
  | 'recoveryNotComparable'
  | 'owedAtDefault'
  | 'recoveryShortOfPrincipal'
  | 'recoveryCoversPrincipal'
  | 'owedNotComparable'
  | 'owedUnreadable'
  | 'owedAmountsUnreadable'
  | 'recoveryBelowPrincipalNoAmount'
  | 'recoveryCoversPrincipalNoAmount'
>;

/** #2374 — the sentence stating what the loan still owed at default, or null
 *  when there is nothing the app can say about it yet (no record, or the
 *  token's details still loading). */
function owedStatement(args: {
  owed: OwedAtDefaultRead;
  format: ((amount: bigint) => string) | null;
  formatUnreadable: boolean;
  labels: OwedLabels;
}): string | null {
  const { owed, format, labels } = args;
  if (owed.kind === 'unreadable') return labels.owedUnreadable;
  if (owed.kind !== 'recorded') return null;
  if (format === null) return args.formatUnreadable ? labels.owedAmountsUnreadable : null;
  return labels.owedAtDefault(
    format(owed.principal + owed.interest + owed.lateFee),
    format(owed.principal),
    format(owed.interest + owed.lateFee),
  );
}

export function defaultRecoveryNote(args: {
  hasHeld: boolean;
  /** True when the recovery is the collateral itself rather than an amount. */
  inKind: boolean;
  /** #2374 — what the protocol recorded the loan owed at default. */
  owed: OwedAtDefaultRead;
  /** The recovery in the loan's principal asset; null when the claim pays
   *  in another asset. */
  recovered: bigint | null;
  /** Formats an amount of the principal asset; null while its details load
   *  or once they failed. */
  format: ((amount: bigint) => string) | null;
  /** The principal asset's details could not be read (not merely loading). */
  formatUnreadable: boolean;
  labels: OwedLabels;
}): string {
  const { labels } = args;
  const pureInKind = args.inKind && !args.hasHeld;
  // An in-kind recovery with held proceeds beside it is not purely "the
  // collateral itself", so it gets the general statement.
  const owedLine = owedStatement(args);
  // No record, or the asset details still loading: say only what the app
  // knows — never a figure it cannot substantiate.
  if (owedLine === null) return pureInKind ? labels.compareInKind : labels.recoveryNotComparable;
  if (args.owed.kind !== 'recorded') {
    return pureInKind ? `${owedLine} ${labels.compareInKind}` : owedLine;
  }
  const { principal, viaFallback } = args.owed;
  if (pureInKind) return `${owedLine} ${labels.compareInKind}`;
  // Held proceeds beside the claim, a fallback default (its recovery can
  // arrive in steps) or a claim in another asset: the claim alone is not
  // the whole recovery, so it is not set against the figure.
  if (args.inKind || args.hasHeld || viaFallback || args.recovered === null) {
    return args.format === null ? owedLine : `${owedLine} ${labels.owedNotComparable}`;
  }
  // No protocol share is taken from principal, so a recovery below it is a
  // substantiated shortfall; above it, the interest and late fees are paid
  // net of the protocol's share and are not compared. Both amounts are in
  // the same token units, so the comparison holds even when the token's
  // details could not be read — only the written amount is lost.
  const below = args.recovered < principal;
  if (args.format === null) {
    return `${owedLine} ${below ? labels.recoveryBelowPrincipalNoAmount : labels.recoveryCoversPrincipalNoAmount}`;
  }
  return below
    ? `${owedLine} ${labels.recoveryShortOfPrincipal(args.format(principal - args.recovered))}`
    : `${owedLine} ${labels.recoveryCoversPrincipal}`;
}

/** #2426 r2 — the note beside a lender claim on a loan still in the
 *  fallback: its recorded debt (the fallback's entry is the default) before
 *  the existing "the claim can still change this" caveat. Never a
 *  comparison — the payout itself is provisional. */
export function fallbackPendingNote(args: {
  owed: OwedAtDefaultRead;
  format: ((amount: bigint) => string) | null;
  formatUnreadable: boolean;
  labels: OwedLabels & Pick<RowLabels, 'fallbackMayChange'>;
}): string {
  const owedLine = owedStatement(args);
  return owedLine === null
    ? args.labels.fallbackMayChange
    : `${owedLine} ${args.labels.fallbackMayChange}`;
}

/** #2427 / #3819 — the line beside an internally matched lender claim.
 *  Pure, so the rule is tested rather than read. States what internal
 *  matching charged only from the protocol's own record: interest and late
 *  fees first (booked as interest, so the protocol took its ordinary share),
 *  then principal; what the lender side received; the matcher's fee, paid
 *  on top out of the collateral that paid the loan; and any principal a
 *  close that used up the loan's collateral left unpaid. Every case without
 *  a whole record says so instead of a figure. */
export function internalMatchNote(args: {
  owed: OwedAtInternalMatchRead;
  /** Formats an amount of the principal asset; null while its details load
   *  or once they failed. */
  format: ((amount: bigint) => string) | null;
  /** The principal asset's details could not be read (not merely loading). */
  formatUnreadable: boolean;
  labels: Pick<
    RowLabels,
    | 'matchCleared'
    | 'matchClearedNoCharges'
    | 'matchProceeds'
    | 'matchFeeOnTop'
    | 'matchFeeOnTopNoAmount'
    | 'matchPaidFull'
    | 'matchPrincipalUnpaid'
    | 'matchPrincipalUnpaidNoAmount'
    | 'matchIncomplete'
    | 'matchNotRecorded'
    | 'matchUnreadable'
    | 'matchAmountsUnreadable'
  >;
}): string | undefined {
  const { owed, format, labels } = args;
  if (owed.kind === 'unreadable') return labels.matchUnreadable;
  if (owed.kind === 'incomplete') return labels.matchIncomplete;
  if (owed.kind === 'none') return labels.matchNotRecorded;
  const unpaid = owed.principalUnpaid > 0n;
  // Whether a fee was paid and whether principal was left unpaid are known
  // from the record in the token's own units even when its details could not
  // be read — only the amounts are lost.
  if (format === null) {
    if (!args.formatUnreadable) return undefined; // still loading
    return [
      labels.matchAmountsUnreadable as string,
      owed.matcherFee > 0n ? labels.matchFeeOnTopNoAmount : null,
      unpaid ? labels.matchPrincipalUnpaidNoAmount : labels.matchPaidFull,
    ]
      .filter((part): part is string => part !== null)
      .join(' ');
  }
  const charges = owed.interest + owed.lateFee;
  return [
    (charges > 0n
      ? labels.matchCleared(format(owed.principal), format(charges))
      : labels.matchClearedNoCharges(format(owed.principal))) as string,
    labels.matchProceeds(format(owed.lenderProceeds)),
    owed.matcherFee > 0n ? labels.matchFeeOnTop(format(owed.matcherFee)) : null,
    unpaid ? labels.matchPrincipalUnpaid(format(owed.principalUnpaid)) : labels.matchPaidFull,
  ]
    .filter((part): part is string => part !== null)
    .join(' ');
}

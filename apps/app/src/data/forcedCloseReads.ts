/**
 * The forced-close readiness reads as ONE aggregate — the plan that builds
 * it and the mapper that reads it back. Pure: no wagmi, no query, no chain,
 * so both halves are tested without either.
 *
 * ## Why an aggregate, given the rule against batching
 *
 * `useForcedClose.ts` used to issue one query per fact, and its header
 * gave the reason: the reads fail INDEPENDENTLY and mean different things.
 * the loan-to-value is refused by design on illiquid collateral, and a batch
 * that let that revert take the defaultability answer down with it would
 * turn the card permanently `unknown` on the positions it serves best.
 *
 * That rule is about failure isolation, not about the number of requests.
 * Multicall3's `aggregate3` with `allowFailure` returns a status per call,
 * so an LTV revert is one `failure` slot beside six `success` slots — the
 * same independence, in one `eth_call` instead of seven.
 *
 * ## Why the block comes from INSIDE the aggregate
 *
 * The card publishes the block its readiness resolved at (#2098, #2131).
 * Sampling `eth_blockNumber` beside the reads would give a sighting — a
 * number the reads may or may not have been evaluated at. Pinning the
 * reads to a sampled block would make the number exact but would fail
 * whenever a load-balanced provider's other node has not yet seen it.
 * `Multicall3.getBlockNumber()` as one more call in the same aggregate
 * returns `block.number` of the very execution that produced the facts:
 * provenance as a fact, with no pinning and no extra request.
 *
 * ## Why the plan and the mapper live together
 *
 * The mapper reads slots back by position. Building the call list in one
 * place and the field list in another is how the two drift; here the plan
 * is a list of KEYED entries, and the mapper zips keys to slots, so the
 * order is shared by construction rather than by discipline.
 */
import { erc20Abi, toFunctionSelector } from 'viem';
import { closeOutAnswers, closeOutAskCall } from '@vaipakam/lib/closeOutPreview';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { LOAN_STATUS_ACTIVE } from '../contracts/loanLive';
import { LIQUIDITY_LIQUID } from '../contracts/preflights';
import { AssetType } from '../lib/types';
import type { PairPrice } from './forcedClose';
import { lastSalePhaseOf, type LastSalePhase } from './lastSale';

/** `Multicall3.getBlockNumber()` — on the deployed contract, though viem's
 *  bundled `multicall3Abi` does not carry it. */
export const MULTICALL3_BLOCK_NUMBER_ABI = [
  {
    type: 'function',
    name: 'getBlockNumber',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ name: 'blockNumber', type: 'uint256' }],
  },
] as const;

/** `PriceGuard.getAssetPriceCloseOut(asset)` — the answer a close-out entry
 *  falls back to when the ordinary read is distrusted (#4009). One fragment
 *  of the guard's ABI, so the card does not ship the whole guard surface. */
export const PRICE_GUARD_CLOSE_OUT_ABI = [
  {
    type: 'function',
    name: 'getAssetPriceCloseOut',
    stateMutability: 'view',
    inputs: [{ name: '', type: 'address', internalType: 'address' }],
    outputs: [
      { name: 'price', type: 'uint256', internalType: 'uint256' },
      { name: 'decimals', type: 'uint8', internalType: 'uint8' },
    ],
  },
] as const;

export type ForcedCloseReadKey =
  | 'block'
  | 'loan'
  | 'collateral'
  | 'defaultable'
  | 'sequencer'
  | 'paused'
  | 'kyc'
  | 'priceCollateral'
  | 'pricePrincipal'
  | 'decimalsCollateral'
  | 'decimalsPrincipal'
  | 'priceGuard'
  | 'closeOutCollateral'
  | 'closeOutPrincipal'
  | 'lastSale'
  | 'ltv'
  | 'risk';

/** One call in the aggregate. `contract` is what viem's `multicall` takes;
 *  the shape is kept loose here so this module needs no viem generics. */
export interface ForcedCloseReadEntry {
  key: ForcedCloseReadKey;
  contract: {
    address: `0x${string}`;
    abi: readonly unknown[];
    functionName: string;
    args?: readonly unknown[];
  };
}

/** What `readAggregate` hands back, per call. */
export interface MulticallSlot {
  status: 'success' | 'failure';
  result?: unknown;
  error?: unknown;
}

/** EVERY chain fact `decideForcedClose` consumes, plus where they came
 *  from. Every, not most (#2148 round 1 P1): the block is published as
 *  the height the decision was made at, and that is true only if every
 *  input to the decision was evaluated in the same execution — so the
 *  loan's own status, consent flag and shape are read HERE, from the
 *  loan struct inside the aggregate, rather than taken from the page's
 *  separately-timed status query or the indexed row. The one input not
 *  here is whether the viewer holds the lender position, which is not a
 *  fact about the loan and only ever removes the card (and with it the
 *  block) rather than dating it. */
export interface ForcedCloseFacts {
  /** `block.number` of the execution that produced every other field.
   *  `undefined` only if that one call failed — and then every other
   *  field is `undefined` with it: facts the app cannot date are not
   *  stated (#2148 round 4 P2). */
  block: bigint | undefined;
  /** `loan.status === Active`, from the struct read in the aggregate. */
  active: boolean | undefined;
  /** `loan.riskAndTermsConsentFromBoth`, same read. Set at init and
   *  never changes, so it would be true at any block — it is read here
   *  anyway so the provenance claim needs no exceptions. */
  consentFromBoth: boolean | undefined;
  /** The PRINCIPAL leg — an NFT rental never takes the swap path. */
  assetType: 'erc20' | 'rental' | undefined;
  /** The COLLATERAL leg is an ERC-721/1155 — a separate axis from the
   *  principal leg; see `ForcedCloseInput.collateralIsNft`. */
  collateralIsNft: boolean | undefined;
  /** The loan's collateral is a basket (`getLoanCollateral`). */
  collateralIsBasket: boolean | undefined;
  defaultable: boolean | undefined;
  sequencerHealthy: boolean | undefined;
  paused: boolean | undefined;
  /** `DefaultedFacet.defaultKycAdmission(loanId).admitted` — whether the
   *  loan's lender passes the KYC gate `triggerDefault` applies (#2083).
   *  The contract's own rule, asked rather than restated: it values the
   *  loan the way the gate does and admits everyone while the deployment
   *  leaves KYC enforcement off. `undefined` = unread. */
  lenderKycAdmitted: boolean | undefined;
  /** `loan.collateralAmount > 0`, from the struct; see
   *  `ForcedCloseInput.collateralLeft`. */
  collateralLeft: boolean | undefined;
  /** Both legs were Liquid when the loan opened — `loan.collateralLiquidity`
   *  and `loan.principalLiquidity`, stored at origination and never
   *  re-read. See `ForcedCloseInput.liquidAtOpening`. */
  liquidAtOpening: boolean | undefined;
  /** The pair's price as the default's route rule reads it; see
   *  `ForcedCloseInput.pairPrice` and {@link pairPriceOf}. */
  pairPrice: PairPrice | undefined;
  /** Where the loan's last sale stands (#3640); see
   *  `ForcedCloseInput.lastSalePhase`. */
  lastSalePhase: LastSalePhase | undefined;
  ltvCollapsed: boolean | undefined;
}

/** `OracleFacet.PriceStatus`, in declaration order. */
const PRICE_STATUS_PRICED = 0;
const PRICE_STATUS_UNAVAILABLE = 1;
const PRICE_STATUS_DIVERGENT = 2;

/** `LibNumeraireValue.MAX_TOKEN_DECIMALS`: a token reporting more cannot
 *  be valued, so its leg has no usable price. */
const MAX_TOKEN_DECIMALS = 36;

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** A close-out read the guard refused (the slot reverted). */
export const CLOSE_OUT_REFUSED = 'refused' as const;
/** A close-out read that was not asked, or not asked of the Diamond's guard. */
export const CLOSE_OUT_UNASKED = 'unasked' as const;


/**
 * The calls, in the order the mapper reads them back.
 *
 * The four pair reads are present only when both assets of an ERC-20 loan
 * are known — the decision never asks them for a rental or for NFT
 * collateral.
 *
 * They are the reads `LibDefaultRoute.erc20Route` makes through
 * `LibFallback.tryOracleRate` (#4474): `getAssetPriceStatus` for each leg
 * (priced, no price, or a price the quorum distrusts) and each token's
 * `decimals()`. No live depth read is asked for any more:
 * `checkLiquidityOnActiveNetwork` stopped deciding the default's route in
 * #4474, so predicting from it would describe a route the chain no longer
 * takes.
 *
 * A distrusted leg is not the end of it. Inside `triggerDefault` the
 * Diamond asks a distrusted price again as a close-out's
 * (`OracleFacet.getAssetPriceStatus`, #4009): where the cross-check
 * source's silence has been announced and its wait has passed, the
 * primary price is used. The card cannot enter that context, so it asks
 * the price guard's `getAssetPriceCloseOut` for each leg directly, beside
 * the Diamond's own `getPriceGuard()` pointer so the answer is known to
 * come from the guard the Diamond reads. `priceGuard` is that pointer as
 * the caller last read it; without it the two close-out reads are left
 * out and a distrusted leg resolves unread.
 */
export function forcedCloseReadPlan(input: {
  diamond: `0x${string}`;
  multicall3: `0x${string}`;
  loanId: bigint;
  collateralAsset: `0x${string}` | undefined;
  principalAsset: `0x${string}` | undefined;
  priceGuard?: `0x${string}` | undefined;
}): ForcedCloseReadEntry[] {
  const d = { address: input.diamond, abi: DIAMOND_ABI_VIEM } as const;
  const plan: ForcedCloseReadEntry[] = [
    {
      key: 'block',
      contract: {
        address: input.multicall3,
        abi: MULTICALL3_BLOCK_NUMBER_ABI,
        functionName: 'getBlockNumber',
      },
    },
    // The loan itself, so status / consent / shape carry the same
    // provenance as the polled facts beside them.
    { key: 'loan', contract: { ...d, functionName: 'getLoanDetails', args: [input.loanId] } },
    // #4537 — whether that collateral is a basket, whose close-out is its own
    // entry with its own admission and sale plan.
    { key: 'collateral', contract: { ...d, functionName: 'getLoanCollateral', args: [input.loanId] } },
    { key: 'defaultable', contract: { ...d, functionName: 'isLoanDefaultable', args: [input.loanId] } },
    { key: 'sequencer', contract: { ...d, functionName: 'sequencerHealthy' } },
    { key: 'paused', contract: { ...d, functionName: 'paused' } },
    { key: 'kyc', contract: { ...d, functionName: 'defaultKycAdmission', args: [input.loanId] } },
  ];
  if (input.collateralAsset !== undefined && input.principalAsset !== undefined) {
    plan.push(
      // The default asks a started last sale before any price (#3640).
      { key: 'lastSale', contract: { ...d, functionName: 'lastSale', args: [input.loanId] } },
      {
        key: 'priceCollateral',
        contract: { ...d, functionName: 'getAssetPriceStatus', args: [input.collateralAsset] },
      },
      {
        key: 'pricePrincipal',
        contract: { ...d, functionName: 'getAssetPriceStatus', args: [input.principalAsset] },
      },
      {
        key: 'decimalsCollateral',
        contract: { address: input.collateralAsset, abi: erc20Abi, functionName: 'decimals' },
      },
      {
        key: 'decimalsPrincipal',
        contract: { address: input.principalAsset, abi: erc20Abi, functionName: 'decimals' },
      },
      { key: 'priceGuard', contract: { ...d, functionName: 'getPriceGuard' } },
    );
    if (input.priceGuard !== undefined) {
      plan.push(
        {
          key: 'closeOutCollateral',
          contract: {
            address: input.priceGuard,
            abi: PRICE_GUARD_CLOSE_OUT_ABI,
            functionName: 'getAssetPriceCloseOut',
            args: [input.collateralAsset],
          },
        },
        {
          key: 'closeOutPrincipal',
          contract: {
            address: input.priceGuard,
            abi: PRICE_GUARD_CLOSE_OUT_ABI,
            functionName: 'getAssetPriceCloseOut',
            args: [input.principalAsset],
          },
        },
      );
    }
  }
  plan.push(
    { key: 'ltv', contract: closeOutAskCall(input.diamond, [{ id: input.loanId, kind: 'Ltv' }]) },
    { key: 'risk', contract: { ...d, functionName: 'getRiskConfig' } },
  );
  return plan;
}

/** `RiskFacet.ZeroCollateral()`: the collateral is priced and worth nothing. */
export const ZERO_COLLATERAL_SELECTOR = toFunctionSelector('ZeroCollateral()');

/** The loan-to-value as the default itself would read it, `'worth-nothing'`
 *  where it has none because the priced collateral is worth zero (the
 *  default hands that over as it does a collapsed one). `undefined` when the
 *  read failed or was refused otherwise: the collapse test is then unread. */
function closeOutLtv(result: unknown): bigint | 'worth-nothing' | undefined {
  if (result === undefined) return undefined;
  try {
    const [ltv] = closeOutAnswers([{ id: 0n, kind: 'Ltv' }], result);
    if (ltv.ok) return ltv.value as bigint;
    return ltv.reason.toLowerCase() === ZERO_COLLATERAL_SELECTOR ? 'worth-nothing' : undefined;
  } catch {
    return undefined;
  }
}

/** `LibVaipakam.CollateralKind.Basket`. */
const COLLATERAL_KIND_BASKET = 1;

/** Whether the loan is a basket. A rental never is: that is the loan's own
 *  asset type, so it needs no other read. Else the view's own answer, or, when it did not
 *  answer, a named single collateral asset, which a basket never has. An
 *  empty single asset alone is unknown, never "no basket". */
function basketFrom(
  answer: unknown,
  principalType: number | undefined,
  singleAsset: unknown,
): boolean | undefined {
  if (principalType !== undefined && principalType !== AssetType.ERC20) return false;
  if (Array.isArray(answer) && (typeof answer[0] === 'number' || typeof answer[0] === 'bigint')) {
    return Number(answer[0]) === COLLATERAL_KIND_BASKET;
  }
  return typeof singleAsset === 'string' && singleAsset.toLowerCase() !== ZERO_ADDRESS ? false : undefined;
}

/**
 * Read the aggregate back into facts. A failed slot is `undefined` for its
 * field and touches nothing else — the independence the per-query design
 * had, kept.
 *
 * A slot count that does not match the plan is a programming error, not a
 * chain answer, and is thrown rather than mapped: zipping a short or long
 * list by position would assign facts to the wrong fields silently.
 */
export function forcedCloseFacts(
  plan: readonly ForcedCloseReadEntry[],
  slots: readonly MulticallSlot[],
): ForcedCloseFacts {
  if (slots.length !== plan.length) {
    throw new Error(
      `forced-close aggregate returned ${slots.length} slot(s) for a plan of ${plan.length}`,
    );
  }
  const ok = new Map<ForcedCloseReadKey, unknown>();
  plan.forEach((entry, i) => {
    const slot = slots[i];
    if (slot.status === 'success') ok.set(entry.key, slot.result);
  });

  // A DECISION THE APP CANNOT DATE IS NOT STATED (#2148 round 4 P2). The
  // block is what makes the other facts a snapshot the card can vouch
  // for, so if the one call that names it failed, the facts are treated
  // as unread too and the card renders `unknown` with no block — rather
  // than a resolved state whose provenance the card promised and cannot
  // give. `Multicall3.getBlockNumber()` is a pure view on the contract
  // executing the aggregate and cannot revert on its own, so in practice
  // this branch is reached only when the whole aggregate is malformed;
  // making the invariant hold by construction costs nothing real.
  const blockRaw = ok.get('block');
  if (typeof blockRaw !== 'bigint') {
    return {
      block: undefined,
      active: undefined,
      consentFromBoth: undefined,
      assetType: undefined,
      collateralIsNft: undefined,
      collateralIsBasket: undefined,
      defaultable: undefined,
      sequencerHealthy: undefined,
      paused: undefined,
      lenderKycAdmitted: undefined,
      collateralLeft: undefined,
      liquidAtOpening: undefined,
      pairPrice: undefined,
      lastSalePhase: undefined,
      ltvCollapsed: undefined,
    };
  }
  const bool = (key: ForcedCloseReadKey): boolean | undefined =>
    ok.has(key) ? Boolean(ok.get(key)) : undefined;

  const loanRaw = ok.get('loan');
  const kycRaw = ok.get('kyc');
  const ltvRaw = closeOutLtv(ok.get('ltv'));
  const riskRaw = ok.get('risk');

  // The loan struct's three fields the decision reads. Each is `undefined`
  // when the slot failed OR the field is not the shape expected — a struct
  // from a different ABI is not evidence of anything.
  const loan =
    loanRaw !== null && typeof loanRaw === 'object'
      ? (loanRaw as {
          status?: unknown;
          assetType?: unknown;
          collateralAssetType?: unknown;
          collateralAsset?: unknown;
          principalAsset?: unknown;
          collateralAmount?: unknown;
          collateralLiquidity?: unknown;
          principalLiquidity?: unknown;
          riskAndTermsConsentFromBoth?: unknown;
        })
      : undefined;
  const enumField = (v: unknown): number | undefined =>
    typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : undefined;
  const status = enumField(loan?.status);
  const principalType = enumField(loan?.assetType);
  const collateralType = enumField(loan?.collateralAssetType);
  const collateralLiquidity = enumField(loan?.collateralLiquidity);
  const principalLiquidity = enumField(loan?.principalLiquidity);

  // THE PRICE ANSWERS ARE ABOUT THE LOAN'S OWN ASSETS, OR THEY ARE NOT
  // ANSWERS (#2148 round 2 P2, kept for #4474). The assets the plan asked
  // about come from the caller — the page's indexed row — while every
  // other loan-scoped call in this aggregate is addressed by loan id. A
  // row naming a different token would make the price slots describe some
  // other asset while the block claims the whole decision was evaluated
  // here. So the struct's own assets — read in this same execution — have
  // to match what was asked; otherwise the pair is UNREAD and the decision
  // resolves `unknown`. Unread rather than thrown: a stale row is a data
  // problem, not a programming error.
  const askedOf = (key: ForcedCloseReadKey): unknown =>
    plan.find((e) => e.key === key)?.contract.args?.[0];
  const sameAddress = (a: unknown, b: unknown): boolean =>
    typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
  const pairAboutThisLoan =
    sameAddress(askedOf('priceCollateral'), loan?.collateralAsset) &&
    sameAddress(askedOf('pricePrincipal'), loan?.principalAsset);

  // The close-out answers count only when they came from the guard the
  // Diamond reads at this block. A close-out slot that REVERTED inside a
  // successful aggregate is the guard's refusal (a provider failure
  // rejects the whole aggregate instead), so it reads as `refused`; one
  // never asked, or asked of another guard, is `unasked`.
  const guardAsked = plan.find((e) => e.key === 'closeOutCollateral')?.contract.address;
  const guardIsTheDiamonds =
    sameAddress(guardAsked, ok.get('priceGuard')) && !sameAddress(guardAsked, ZERO_ADDRESS);
  const closeOutOf = (key: ForcedCloseReadKey): unknown => {
    if (!guardIsTheDiamonds || !plan.some((e) => e.key === key)) return CLOSE_OUT_UNASKED;
    return ok.has(key) ? ok.get(key) : CLOSE_OUT_REFUSED;
  };

  return {
    block: blockRaw,
    active: status === undefined ? undefined : status === LOAN_STATUS_ACTIVE,
    consentFromBoth:
      typeof loan?.riskAndTermsConsentFromBoth === 'boolean'
        ? loan.riskAndTermsConsentFromBoth
        : undefined,
    assetType:
      principalType === undefined
        ? undefined
        : principalType === AssetType.ERC20
          ? 'erc20'
          : 'rental',
    collateralIsNft: collateralType === undefined ? undefined : collateralType !== AssetType.ERC20,
    collateralIsBasket: basketFrom(ok.get('collateral'), principalType, loan?.collateralAsset),
    defaultable: bool('defaultable'),
    sequencerHealthy: bool('sequencer'),
    paused: bool('paused'),
    // `defaultKycAdmission` returns `[admitted, refusal]`. Anything but a
    // boolean first field is unread, never "admitted".
    lenderKycAdmitted:
      Array.isArray(kycRaw) && typeof kycRaw[0] === 'boolean' ? kycRaw[0] : undefined,
    collateralLeft:
      typeof loan?.collateralAmount === 'bigint' ? loan.collateralAmount > 0n : undefined,
    liquidAtOpening:
      collateralLiquidity === undefined || principalLiquidity === undefined
        ? undefined
        : collateralLiquidity === LIQUIDITY_LIQUID && principalLiquidity === LIQUIDITY_LIQUID,
    pairPrice: pairAboutThisLoan
      ? pairPriceOf({
          collateral: ok.get('priceCollateral'),
          principal: ok.get('pricePrincipal'),
          collateralDecimals: ok.get('decimalsCollateral'),
          principalDecimals: ok.get('decimalsPrincipal'),
          collateralCloseOut: closeOutOf('closeOutCollateral'),
          principalCloseOut: closeOutOf('closeOutPrincipal'),
        })
      : undefined,
    lastSalePhase: lastSalePhaseOf((ok.get('lastSale') as { phase?: unknown } | undefined)?.phase),
    // LTV against the RESOLVED threshold — `getRiskConfig` has already
    // applied the `0 ⇒ default` rule, so no copy of 11000 lives here.
    // Both halves must have answered; an LTV revert on illiquid
    // collateral is the expected shape and yields `undefined`.
    ltvCollapsed:
      ltvRaw === 'worth-nothing'
        ? true
        : typeof ltvRaw === 'bigint' && Array.isArray(riskRaw) && typeof riskRaw[0] === 'bigint'
          ? ltvRaw > riskRaw[0]
          : undefined,
  };
}

/** The pair's price as `LibDefaultRoute.erc20Route` reads it (#4474):
 *
 *  - `no-collateral-price` / `no-principal-price` — that asset has no
 *    usable price: no source is set for it (`Unavailable`), or its price
 *    reads zero or its token's decimals are above the cap. The default
 *    reverts until it has one. An asset with no source outranks a
 *    distrusted other one, and the collateral is named first, as in
 *    `LibFallback.closeOutRate`.
 *  - `distrusted` — a leg's price is one the quorum distrusts
 *    (`Divergent`). The whole default reverts until the feeds agree.
 *  - `priced` — both legs priced; the loan sells, or moves in kind on an
 *    LTV collapse.
 *
 *  `undefined` when any of the four reads did not answer in the expected
 *  shape; an asset with no source is named whatever the decimals read. A
 *  REVERTED `decimals()` is in that set too, although the contract refuses
 *  such a token by name: the app cannot tell a token that refuses the call
 *  from a read that went wrong. The card says `unknown` instead. */
export function pairPriceOf(raw: {
  collateral: unknown;
  principal: unknown;
  collateralDecimals: unknown;
  principalDecimals: unknown;
  /** The guard's close-out answer for each leg: its `[price, decimals]`,
   *  {@link CLOSE_OUT_REFUSED}, or {@link CLOSE_OUT_UNASKED} (also what an
   *  omitted field means). Read only for a distrusted leg. */
  collateralCloseOut?: unknown;
  principalCloseOut?: unknown;
}): PairPrice | undefined {
  const leg = (v: unknown): { status: number; price: bigint } | undefined => {
    if (!Array.isArray(v) || typeof v[1] !== 'bigint') return undefined;
    const status = typeof v[0] === 'number' ? v[0] : typeof v[0] === 'bigint' ? Number(v[0]) : undefined;
    if (
      status !== PRICE_STATUS_PRICED &&
      status !== PRICE_STATUS_UNAVAILABLE &&
      status !== PRICE_STATUS_DIVERGENT
    ) {
      return undefined;
    }
    return { status, price: v[1] };
  };
  const decimals = (v: unknown): number | undefined =>
    typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : undefined;
  const c = leg(raw.collateral);
  const p = leg(raw.principal);
  const cd = decimals(raw.collateralDecimals);
  const pd = decimals(raw.principalDecimals);
  if (c === undefined || p === undefined) return undefined;
  if (c.status === PRICE_STATUS_UNAVAILABLE) return 'no-collateral-price';
  if (p.status === PRICE_STATUS_UNAVAILABLE) return 'no-principal-price';
  if (cd === undefined || pd === undefined) return undefined;
  // A distrusted leg is asked again as a close-out's, as the default
  // does: a close-out price replaces it, a refusal keeps it distrusted,
  // and an answer the card did not get leaves the pair unread rather
  // than claiming a refusal nobody observed.
  const closeOut = (
    l: { status: number; price: bigint },
    answer: unknown,
  ): { status: number; price: bigint } | undefined => {
    if (l.status !== PRICE_STATUS_DIVERGENT) return l;
    if (answer === CLOSE_OUT_REFUSED) return l;
    if (Array.isArray(answer) && typeof answer[0] === 'bigint') {
      return { status: PRICE_STATUS_PRICED, price: answer[0] };
    }
    return undefined;
  };
  const cc = closeOut(c, raw.collateralCloseOut);
  const pc = closeOut(p, raw.principalCloseOut);
  if (cc === undefined || pc === undefined) return undefined;
  if (cc.status === PRICE_STATUS_DIVERGENT || pc.status === PRICE_STATUS_DIVERGENT) {
    return 'distrusted';
  }
  if (cc.price === 0n || cd > MAX_TOKEN_DECIMALS) return 'no-collateral-price';
  if (pc.price === 0n || pd > MAX_TOKEN_DECIMALS) return 'no-principal-price';
  return 'priced';
}

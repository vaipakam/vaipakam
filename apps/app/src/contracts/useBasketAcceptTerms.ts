/**
 * #4537 part F — the basket acceptance signer.
 *
 * Builds `BasketAcceptTerms` from the CANONICAL on-chain offer
 * (`getOffer`, `getOfferCollateral`), never from an indexer row, compares
 * every bound term with what the review showed, and only then asks the
 * wallet. The single acceptance's pre-sign checks apply where they mean the
 * same thing for a basket (an offer still open, the creator's strict Full
 * tariff, the live risk-terms hash, the token screen, the acceptor's tariff
 * ceiling); the rest are the basket's own:
 *
 * - the basket switch must be on (`basketsEnabled`);
 * - the offer must be a basket (`getOfferCollateral` kind Basket) with every
 *   single-collateral field empty;
 * - the lending asset must be priced and liquid now (a basket's borrowing
 *   power is compared with the debt's value, so an unpriced lending asset
 *   cannot open), read fail-closed;
 * - a borrower's line bound per leg is the line `basketLegOpeningCap`
 *   reports for the asset now, and it must equal the line the review showed
 *   (the coordinator's ruling: the bound comes from that read only);
 * - `previewBasketAccept` (the accept's own code, #4646) must answer with
 *   no refusal for exactly the legs being signed, at the principal the
 *   accept opens at: the opening verdict, every leg's line bound, and every
 *   leg's risk-access block for the offer's holder and for this wallet. A
 *   price read short of gas decides nothing and is never taken as a verdict.
 */
import { useCallback } from 'react';
import { BaseError, ContractFunctionRevertedError, decodeErrorResult, encodeAbiParameters, keccak256 } from 'viem';
import type { Address, Hex } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { friendlyContractError } from '@vaipakam/lib';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import { termAtFill } from '../lib/dueBy';
import { basketAcceptTypedData, type BasketAcceptLike } from '@vaipakam/lib/basketAcceptCommitment';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import { translateContractError } from '../lib/errors';
import { formatBpsAsPercent } from '../lib/format';
import { isAssetIlliquidLive } from './preflights';
import {
  assertAcceptorCeilingLive,
  assertCreatorFullCanComplete,
  assertStoredOfferOpen,
  randomNonce,
  readRiskTermsHashFailClosed,
  type AcceptTerms,
} from './useAcceptTerms';
import {
  assertTokenScreenLive,
  basketScreenTargets,
  type ReviewedTokenScreen,
} from './acceptTokenScreen';
import {
  COLLATERAL_KIND_BASKET,
  acceptRateFor,
  legsBelowOfferBound,
  basketReviewMismatches,
  borrowerPickRefusal,
  borrowerSignedLegs,
  lenderCapFor,
  lenderSignedLegs,
  type BasketAcceptTerms,
  type BorrowerPick,
  type OfferBasketLeg,
  type ReviewedBasketAccept,
  type SignedBasketLeg,
} from './basketAccept';
import { creatorVaultAddress } from './offerPostProof';
import { runStepCheck } from './approvalFlow';
import { assertFiguresReadThroughWallet, type ReadGeneration } from '../chainOnly/walletReads';
import { shownSettingsVersion, type SettingsReader } from './settingsVersion';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000' as Address;
const ASSET_TYPE_ERC20 = 0;
const OFFER_TYPE_LENDER = 0;
/** This app is the platform's own door: it names no integrator. */
const NO_INTEGRATOR = ZERO_ADDRESS;

type ChainClient = NonNullable<ReturnType<typeof usePublicClient>>;

/** The legs `getOfferCollateral` reports, typed. */
export async function readOfferBasket(
  publicClient: ChainClient,
  diamond: Address,
  offerId: bigint,
): Promise<{ kind: number; legs: OfferBasketLeg[] }> {
  const [kind, legs] = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getOfferCollateral',
    args: [offerId],
  })) as readonly [number | bigint, readonly OfferBasketLeg[]];
  return {
    kind: Number(kind),
    legs: legs.map((l) => ({
      asset: l.asset,
      amount: BigInt(l.amount),
      openingCapBps: Number(l.openingCapBps),
      lenderCapBps: Number(l.lenderCapBps),
      minLineBps: Number(l.minLineBps),
    })),
  };
}

/** `RateLinkFacet.offerRateBounds(offerId, termDays)`, typed: the offer's
 *  effective rate bounds for that term now and why its link cannot be used
 *  (0 = it can, or the offer has none). */
export async function readOfferRateBounds(
  publicClient: ChainClient,
  diamond: Address,
  offerId: bigint,
  termDays: bigint,
): Promise<{ loBps: bigint; hiBps: bigint; refusal: number }> {
  const [loBps, hiBps, refusal] = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'offerRateBounds',
    args: [offerId, termDays],
  })) as readonly [bigint, bigint, number | bigint];
  return { loBps: BigInt(loBps), hiBps: BigInt(hiBps), refusal: Number(refusal) };
}

/** `RateLinkFacet.rateWarnings(asset, termDays, rateBps)`, reduced to what
 *  the acceptance needs: null when the rate is inside the term average's
 *  warning band (or there is no reference), else which side it is on and
 *  the term average in basis points. The accept refuses an outside rate
 *  unless the signed terms acknowledge it (`checkRateWrite`). */
export async function readRateWarning(
  publicClient: ChainClient,
  diamond: Address,
  asset: Address,
  termDays: bigint,
  rateBps: bigint,
): Promise<{ above: boolean; averageBps: number } | null> {
  const [warnings, band] = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'rateWarnings',
    args: [asset, termDays, rateBps],
  })) as readonly [number | bigint, { termAverage1e18: bigint; above: boolean }];
  if (Number(warnings) === 0) return null;
  return { above: band.above, averageBps: Number(band.termAverage1e18 / 10n ** 14n) };
}

/** One leg's figures now, from `basketLegOpeningCap`. */
export interface LegOpeningFigures {
  capBps: number;
  tier: number;
  lineBps: number;
}

/** `basketLegOpeningCap(asset, lendingAsset, lenderCapBps)`, typed. */
export async function readLegOpeningCap(
  publicClient: ChainClient,
  diamond: Address,
  asset: Address,
  lendingAsset: Address,
  lenderCapBps: number,
): Promise<LegOpeningFigures> {
  const [capBps, tier, lineBps] = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'basketLegOpeningCap',
    args: [asset, lendingAsset, lenderCapBps],
  })) as readonly [number | bigint, number | bigint, number | bigint];
  return { capBps: Number(capBps), tier: Number(tier), lineBps: Number(lineBps) };
}

/** The refusal bytes as words: the catalogue's message for the error, else
 *  its name turned into words, else the generic failure copy. */
export function refusalText(data: Hex): string {
  try {
    const { errorName } = decodeErrorResult({ abi: DIAMOND_ABI_VIEM, data });
    return friendlyContractError({ name: errorName }, translateContractError) ?? copy.errors.txFailed;
  } catch {
    return copy.errors.txFailed;
  }
}

/** One leg the risk-access gate would block, with each party's block code:
 *  0 = clear, 1 = tier too low, 2 = illiquid pair needs a standing consent,
 *  3 = strict-mode mid-tier pair needs a fresh acknowledgement. */
export interface BasketLegBlock {
  asset: Address;
  holder: number;
  acceptor: number;
}

/**
 * What `previewBasketAccept` answered for exactly the legs being signed:
 *
 * - `verdict`: the opening verdict (`refusal` null when the loan would open,
 *   else the first reason it would not, including the first leg below the
 *   borrower's line bound), every leg the risk-access gate would block, and
 *   whether that gate is switched on at the same block (`gateEnabled`; off,
 *   no leg's access was checked).
 * - `refused`: the preview itself refused by name (not a basket offer, a leg
 *   the offer does not allow), so no verdict exists.
 * - `retry`: a price read ran short of gas (`PriceReadOutOfGas`), so nothing
 *   was decided. It is never shown as a verdict; read again.
 */
export type BasketAcceptPreviewRead =
  | { kind: 'verdict'; powerValue: bigint; healthFactor: bigint; refusal: string | null; blocked: BasketLegBlock[]; gateEnabled: boolean }
  | { kind: 'refused'; refusal: string }
  | { kind: 'retry' };

/** The name of the error a reverted read raised, or null when it did not
 *  revert (a transport failure) or the error is not in the ABI. */
function revertName(e: unknown): string | null {
  const reverted =
    e instanceof BaseError
      ? (e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null)
      : null;
  if (!reverted) return null;
  return reverted.data?.errorName ?? '';
}

/**
 * `previewBasketAccept(offerId, acceptor, legs)`, typed: the same code the
 * accept runs (the offer's legs composed with the signed ones, each leg's
 * risk-access block for the offer's holder and the acceptor, the admission,
 * the opening verdict and the line bounds), in one read. A transport failure
 * throws, so the caller fails closed.
 */
export async function readBasketAcceptPreview(
  publicClient: ChainClient,
  diamond: Address,
  offerId: bigint,
  acceptor: Address,
  legs: readonly SignedBasketLeg[],
  blockNumber?: bigint,
): Promise<BasketAcceptPreviewRead> {
  let p: {
    assets: readonly Address[];
    holderBlock: readonly (number | bigint)[];
    acceptorBlock: readonly (number | bigint)[];
    powerValue: bigint;
    healthFactor: bigint;
    refusal: Hex;
  };
  // The preview and the access gate's switch are read at ONE block, so a
  // verdict of "no leg blocked" is never paired with a switch read from a
  // different state of the network.
  const at = blockNumber ?? (await publicClient.getBlockNumber());
  try {
    p = (await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'previewBasketAccept',
      args: [offerId, acceptor, legs.map((l) => ({ asset: l.asset, amount: l.amount, capBps: l.capBps, minLineBps: l.minLineBps }))],
      blockNumber: at,
    })) as typeof p;
  } catch (e) {
    const name = revertName(e);
    if (name === null) throw e;
    if (name === 'PriceReadOutOfGas') return { kind: 'retry' };
    const reverted = (e as BaseError).walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError;
    const raw = (reverted.raw ?? reverted.signature) as Hex | undefined;
    return { kind: 'refused', refusal: raw ? refusalText(raw) : copy.errors.txFailed };
  }
  // With the gate switched off the preview checks no leg's access and
  // reports every leg clear, so a clear verdict says nothing about access:
  // the screen states the switch instead (a read failure fails closed).
  const gateEnabled = Boolean(
    await publicClient.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getRiskAccessGateEnabled',
      blockNumber: at,
    }),
  );
  const blocked: BasketLegBlock[] = [];
  p.assets.forEach((asset, i) => {
    const holder = Number(p.holderBlock[i] ?? 0);
    const acceptorBlock = Number(p.acceptorBlock[i] ?? 0);
    if (holder !== 0 || acceptorBlock !== 0) blocked.push({ asset, holder, acceptor: acceptorBlock });
  });
  return {
    kind: 'verdict',
    powerValue: p.powerValue,
    healthFactor: p.healthFactor,
    refusal: p.refusal && p.refusal !== '0x' ? refusalText(p.refusal) : null,
    blocked,
    gateEnabled,
  };
}

/** Why a basket accept cannot be signed on this preview, as words, or null
 *  when it may be: the preview's own refusal, a price read that needs a
 *  retry, the opening verdict's refusal, or a leg the access gate blocks
 *  (any block on the offer creator's side first, as the single accept
 *  words it; the tier advice only when every block is a tier shortfall). */
export function basketPreviewBlocker(p: BasketAcceptPreviewRead): string | null {
  if (p.kind === 'retry') return copy.basketAccept.priceReadRetry;
  if (p.kind === 'refused') return p.refusal;
  if (p.refusal !== null) return p.refusal;
  if (p.blocked.length === 0) return null;
  if (p.blocked.some((b) => b.holder !== 0)) return copy.match.riskGateCreatorBlocked;
  // Raising the tier helps only when every block is a tier shortfall.
  if (p.blocked.every((b) => b.acceptor === 1)) return copy.match.riskGateTierTooLow;
  return copy.match.riskGateBlocked;
}

export interface BasketAcceptPayload {
  basket: BasketAcceptTerms;
  signature: Hex;
}

export function useBasketAcceptSigning() {
  const { address, walletChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();

  const sign = useCallback(
    async (flow: ReadGeneration, input: {
      offerId: bigint;
      /** The single mandatory risk-and-terms consent checkbox. */
      consent: boolean;
      /** Accepting a lender's offer: the assets and amounts pledged. */
      picks?: BorrowerPick[];
      /** Accepting a borrower's offer: the lender's own cap per offer leg,
       *  in the offer's order (null = the tier's cap alone). */
      capsBps?: (number | null)[];
      /** EVERY term the signature binds, as the review showed it. */
      expected: ReviewedBasketAccept;
      /** The token-security verdicts the review showed. */
      screen: ReviewedTokenScreen;
      /** The acceptor ticked the acknowledgement that the rate is outside
       *  the term average's warning band (only offered when it is). */
      rateFarAck: boolean;
    }): Promise<BasketAcceptPayload> => {
      if (!address || !walletChain) throw new Error(copy.errors.walletConnectFirst);
      if (!walletClient) throw new Error(copy.errors.walletClientUnavailable);
      if (!publicClient) throw new Error(copy.errors.noRpcClient);
      const diamond = walletChain.diamondAddress;

      const [o, collateral, enabled, latestBlock] = await Promise.all([
        publicClient.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOffer',
          args: [input.offerId],
        }) as Promise<Record<string, unknown>>,
        readOfferBasket(publicClient, diamond, input.offerId),
        publicClient.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'basketsEnabled',
        }) as Promise<boolean>,
        publicClient.getBlock({ blockTag: 'latest' }),
      ]);
      const chainNow = latestBlock.timestamp;
      // #4734 — the term this fill binds (`LibDueBy.term`): the stored term,
      // or on a due-by request the whole days left to its date now. The
      // rate, its warning, the fee ceiling and the signed terms all read it.
      const term = termAtFill(
        o.durationDays as bigint,
        BigInt((o.dueBy as bigint | number | undefined) ?? 0n),
        chainNow,
      );
      if (!enabled) throw new Error(copy.basketAccept.switchedOff);
      await assertStoredOfferOpen(publicClient, diamond, o, chainNow);
      if (
        collateral.kind !== COLLATERAL_KIND_BASKET ||
        Number(o.assetType) !== ASSET_TYPE_ERC20 ||
        (o.collateralAsset as string).toLowerCase() !== ZERO_ADDRESS ||
        (o.collateralAmount as bigint) !== 0n
      ) {
        throw new Error(copy.basketAccept.notBasket);
      }

      const isLender = Number(o.offerType) === OFFER_TYPE_LENDER;
      const lendingAsset = o.lendingAsset as Address;
      // Role-correct endpoints, as the single accept binds them.
      const roleAmount = isLender ? (o.amountMax as bigint) : (o.amount as bigint);
      // The rate the loan opens at: the stored role rate, or for a
      // rate-linked offer its effective endpoint for the term now (the
      // signed rate is then the acceptor's limit, `originationRate`).
      const linkKind = Number(o.linkKind ?? 0);
      const rate = acceptRateFor({
        isLenderOffer: isLender,
        linkKind,
        storedRoleRateBps: isLender
          ? (o.interestRateBps as bigint)
          : (o.interestRateBpsMax as bigint),
        bounds:
          linkKind === 0
            ? null
            : await readOfferRateBounds(publicClient, diamond, input.offerId, term),
      });
      if (rate === null) throw new Error(copy.match.termsChanged);
      if ('refusal' in rate) throw new Error(copy.errors.acceptBlocked[rate.refusal]);
      const roleRate = rate.rateBps;
      // The accept refuses a rate outside the term average's warning band
      // unless the signed terms acknowledge it. An outside rate the
      // acceptor did not acknowledge is never signed.
      const rateWarning = await readRateWarning(
        publicClient,
        diamond,
        o.lendingAsset as Address,
        term,
        roleRate,
      );
      if (rateWarning !== null && !input.rateFarAck) throw new Error(copy.match.termsChanged);

      const [linkedLoanId, riskTermsHash, lendingIlliquid] = await Promise.all([
        publicClient.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOfferLinkedLoanId',
          args: [input.offerId],
        }) as Promise<bigint>,
        readRiskTermsHashFailClosed(publicClient, diamond),
        // Fail CLOSED: an unknown must not sign as priced.
        isAssetIlliquidLive({
          publicClient,
          diamondAddress: diamond,
          asset: lendingAsset,
          failClosed: true,
        }),
      ]);
      if (lendingIlliquid) throw new Error(copy.basketAccept.lendingNotPriced);

      if (Boolean(o.creatorFull) && !Boolean(o.creatorAllowFullDowngrade)) {
        await assertCreatorFullCanComplete({
          publicClient,
          diamondAddress: diamond,
          offer: { creator: o.creator, creatorMaxCStar: o.creatorMaxCStar },
          lendingAsset,
          amount: roleAmount,
          termAtFill: term,
        });
      }

      // The acceptor's side of the basket.
      let legs: SignedBasketLeg[];
      const caps = input.capsBps ?? collateral.legs.map(() => null);
      if (isLender) {
        const picks = input.picks ?? [];
        if (borrowerPickRefusal(collateral.legs, picks) !== null) {
          throw new Error(copy.match.termsChanged);
        }
        // Each leg's bound: the line read NOW, for that asset, and nothing
        // else. It must still be the line the review showed (compared below
        // with every other leg field).
        const lines = await Promise.all(
          picks.map((p) =>
            readLegOpeningCap(
              publicClient,
              diamond,
              p.asset,
              lendingAsset,
              lenderCapFor(p.asset, collateral.legs, false, caps),
            ),
          ),
        );
        const lineOf = (asset: Address) =>
          lines[picks.findIndex((p) => p.asset.toLowerCase() === asset.toLowerCase())]!.lineBps;
        legs = borrowerSignedLegs(collateral.legs, picks, lineOf);
      } else {
        legs = lenderSignedLegs(collateral.legs, caps);
        // The borrower's own lowest accepted line per leg: the opening's
        // leg stamp refuses a leg whose line is below it, and the verdict
        // below does not check it, so read each line now and refuse here.
        const lines = await Promise.all(
          collateral.legs.map((l) => readLegOpeningCap(publicClient, diamond, l.asset, lendingAsset, 0)),
        );
        const below = legsBelowOfferBound(
          collateral.legs,
          (asset) =>
            lines[collateral.legs.findIndex((l) => l.asset.toLowerCase() === asset.toLowerCase())]!
              .lineBps,
        );
        if (below.length > 0) {
          throw new Error(
            copy.basketAccept.lineBelowBound(
              below[0]!.asset,
              formatBpsAsPercent(below[0]!.lineBps),
              formatBpsAsPercent(below[0]!.boundBps),
            ),
          );
        }
      }

      const terms: AcceptTerms = {
        acceptor: address,
        offerCreator: o.creator as Address,
        // Direct-accept offerKey is keccak256(abi.encode(offerId)).
        offerKey: keccak256(encodeAbiParameters([{ type: 'uint256' }], [input.offerId])),
        offerType: Number(o.offerType),
        lendingAsset,
        // A basket's collateral is its legs: every single-collateral field
        // of the signed terms names none (`verifyAndBindBasketAccept`).
        collateralAsset: ZERO_ADDRESS,
        amount: roleAmount,
        collateralAmount: 0n,
        interestRateBps: roleRate,
        durationDays: term,
        tokenId: o.tokenId as bigint,
        collateralTokenId: 0n,
        quantity: o.quantity as bigint,
        collateralQuantity: 0n,
        assetType: Number(o.assetType),
        collateralAssetType: 0,
        prepayAsset: o.prepayAsset as Address,
        useFullTermInterest: Boolean(o.useFullTermInterest),
        allowsPartialRepay: Boolean(o.allowsPartialRepay),
        allowsPrepayListing: Boolean(o.allowsPrepayListing),
        allowsParallelSale: Boolean(o.allowsParallelSale),
        refinanceTargetLoanId: o.refinanceTargetLoanId as bigint,
        linkedLoanId,
        parallelSaleOrderHash: o.parallelSaleOrderHash as Hex,
        periodicInterestCadence: Number(o.periodicInterestCadence),
        riskAndTermsConsent: input.consent,
        // Every leg is liquid and priced (the opening refuses one that is
        // not) and the lending asset was just read liquid, so nothing is
        // acknowledged as illiquid.
        acknowledgedIlliquidLendingAsset: ZERO_ADDRESS,
        acknowledgedIlliquidCollateralAsset: ZERO_ADDRESS,
        nonce: randomNonce(),
        deadline: txValidUntil(chainNow),
        riskTermsHash,
        // The Full tariff is not offered on this screen.
        acceptorFull: false,
        acceptorMaxCStar: 0n,
        acceptorAllowFullDowngrade: false,
        integrator: NO_INTEGRATOR,
        rateFarFromAverageAcknowledged: rateWarning !== null && input.rateFarAck,
        // A basket's bound is per leg; the single bound must be zero.
        minLiquidationLtvBps: 0,
        maxLiqDiscountBps: 0,
        // #4734 — the offer's due-by date, bound by equality on chain.
        dueBy: BigInt((o.dueBy as bigint | number | undefined) ?? 0n),
        settingsVersion: await shownSettingsVersion({
          reader: publicClient as unknown as SettingsReader,
          diamond: diamond,
          chainId: walletChain.chainId,
          account: address,
        }),
      };

      // The signature is the acknowledgement: terms the review did not show
      // never receive one.
      if (
        basketReviewMismatches(input.expected, {
          terms,
          offerLegs: collateral.legs,
          legs,
        }).length > 0 ||
        input.expected.offerId !== input.offerId
      ) {
        throw new Error(copy.match.termsChanged);
      }

      await assertTokenScreenLive({
        chainId: walletChain.chainId,
        targets: basketScreenTargets(
          lendingAsset,
          legs.map((l) => l.asset),
        ),
        reviewed: input.screen,
        queryClient,
      });

      // The chain's own preview of this accept, by the accept's own code:
      // the opening verdict and line bounds for exactly these legs at this
      // principal, and each leg's risk-access block for both parties.
      const preview = await readBasketAcceptPreview(publicClient, diamond, input.offerId, address, legs);
      const blocker = basketPreviewBlocker(preview);
      if (blocker !== null) throw new Error(blocker);

      await assertAcceptorCeilingLive({
        publicClient,
        diamondAddress: diamond,
        lendingAsset,
        amount: roleAmount,
        durationDays: term,
        full: false,
        allowDowngrade: false,
        maxCStar: 0n,
        queryClient,
        chainId: walletChain.chainId,
      });

      const basket: BasketAcceptTerms = { terms, legs };
      // #4537 part B: the acceptor proves the accept to its OWN vault (the
      // vault's EIP-712 domain, a `BasketAccept` commitment), as a single
      // accept does. The vault may not exist yet: the accept creates it at
      // the predicted address before the vault checks the signature.
      const vault = await creatorVaultAddress(publicClient, diamond, address);
      await runStepCheck(flow);
      assertFiguresReadThroughWallet(walletClient, flow);
      const signature = (await walletClient.signTypedData({
        account: address,
        ...basketAcceptTypedData(basket as unknown as BasketAcceptLike, walletChain.chainId, vault),
      } as never)) as Hex;
      return { basket, signature };
    },
    [address, walletChain, walletClient, publicClient, queryClient],
  );

  return { sign };
}

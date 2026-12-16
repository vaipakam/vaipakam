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
 * - `basketOpeningVerdict` must answer with no refusal for exactly the legs
 *   being signed, at exactly the principal being signed.
 *
 * What this cannot check beforehand: the risk-access gate runs once per leg
 * when the loan opens, and the contract has no per-leg preview of it for a
 * stored basket offer (`previewOfferAcceptBlock` reads the single pair). The
 * review says so; the transaction refuses by name if a leg is blocked.
 */
import { useCallback } from 'react';
import { decodeErrorResult, encodeAbiParameters, keccak256 } from 'viem';
import type { Address, Hex } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { friendlyContractError } from '@vaipakam/lib';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import { translateContractError } from '../lib/errors';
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
  BASKET_ACCEPT_TERMS_TYPES,
  COLLATERAL_KIND_BASKET,
  basketReviewMismatches,
  borrowerPickRefusal,
  borrowerSignedLegs,
  lenderCapFor,
  lenderSignedLegs,
  verdictLegs,
  type BasketAcceptTerms,
  type BorrowerPick,
  type OfferBasketLeg,
  type ReviewedBasketAccept,
  type SignedBasketLeg,
} from './basketAccept';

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

/** One leg's figures now, from `basketLegOpeningCap`. */
export interface LegOpeningFigures {
  capBps: number;
  tier: number;
  lineBps: number;
}

/** `basketLegOpeningCap(asset, lenderCapBps)`, typed. */
export async function readLegOpeningCap(
  publicClient: ChainClient,
  diamond: Address,
  asset: Address,
  lenderCapBps: number,
): Promise<LegOpeningFigures> {
  const [capBps, tier, lineBps] = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'basketLegOpeningCap',
    args: [asset, lenderCapBps],
  })) as readonly [number | bigint, number | bigint, number | bigint];
  return { capBps: Number(capBps), tier: Number(tier), lineBps: Number(lineBps) };
}

/** What `basketOpeningVerdict` answered. `refusal` is the plain-language
 *  reason the opening would refuse, or null when it may open. */
export interface BasketVerdict {
  powerValue: bigint;
  healthFactor: bigint;
  refusal: string | null;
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

/** `basketOpeningVerdict(legs, lendingAsset, principal)`, typed. */
export async function readBasketVerdict(
  publicClient: ChainClient,
  diamond: Address,
  legs: ReturnType<typeof verdictLegs>,
  lendingAsset: Address,
  principal: bigint,
): Promise<BasketVerdict> {
  const [powerValue, healthFactor, refusal] = (await publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'basketOpeningVerdict',
    args: [legs, lendingAsset, principal],
  })) as readonly [bigint, bigint, Hex];
  return {
    powerValue,
    healthFactor,
    refusal: refusal && refusal !== '0x' ? refusalText(refusal) : null,
  };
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
    async (input: {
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
      const acceptorLends = !isLender;
      const lendingAsset = o.lendingAsset as Address;
      // Role-correct endpoints, as the single accept binds them.
      const roleAmount = isLender ? (o.amountMax as bigint) : (o.amount as bigint);
      const roleRate = isLender
        ? (o.interestRateBps as bigint)
        : (o.interestRateBpsMax as bigint);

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
          offer: o,
          lendingAsset,
          amount: roleAmount,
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
              lenderCapFor(p.asset, collateral.legs, false, caps),
            ),
          ),
        );
        const lineOf = (asset: Address) =>
          lines[picks.findIndex((p) => p.asset.toLowerCase() === asset.toLowerCase())]!.lineBps;
        legs = borrowerSignedLegs(collateral.legs, picks, lineOf);
      } else {
        legs = lenderSignedLegs(collateral.legs, caps);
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
        durationDays: o.durationDays as bigint,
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
        rateFarFromAverageAcknowledged: false,
        // A basket's bound is per leg; the single bound must be zero.
        minLiquidationLtvBps: 0,
        maxLiqDiscountBps: 0,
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

      // The chain's own verdict on exactly these legs at this principal.
      const openingCaps = await Promise.all(
        legs.map((l) =>
          readLegOpeningCap(
            publicClient,
            diamond,
            l.asset,
            lenderCapFor(l.asset, collateral.legs, acceptorLends, caps),
          ),
        ),
      );
      const verdict = await readBasketVerdict(
        publicClient,
        diamond,
        verdictLegs(legs, collateral.legs, acceptorLends, (asset) =>
          openingCaps[legs.findIndex((l) => l.asset.toLowerCase() === asset.toLowerCase())]!.capBps,
        ),
        lendingAsset,
        roleAmount,
      );
      if (verdict.refusal !== null) throw new Error(verdict.refusal);

      await assertAcceptorCeilingLive({
        publicClient,
        diamondAddress: diamond,
        lendingAsset,
        amount: roleAmount,
        durationDays: o.durationDays as bigint,
        full: false,
        allowDowngrade: false,
        maxCStar: 0n,
        queryClient,
        chainId: walletChain.chainId,
      });

      const basket: BasketAcceptTerms = { terms, legs };
      const signature = (await walletClient.signTypedData({
        account: address,
        domain: {
          name: 'Vaipakam AcceptOffer',
          version: '1',
          chainId: walletChain.chainId,
          verifyingContract: diamond,
        },
        types: BASKET_ACCEPT_TERMS_TYPES,
        primaryType: 'BasketAcceptTerms',
        message: basket as never,
      })) as Hex;
      return { basket, signature };
    },
    [address, walletChain, walletClient, publicClient, queryClient],
  );

  return { sign };
}

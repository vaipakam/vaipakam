/**
 * #4537 part F — the chain reads the basket accept screen shows.
 *
 * Every figure the review shows is read from the chain, the same reads the
 * signer makes again before the wallet prompt (`useBasketAcceptTerms.ts`):
 * the stored offer (`getOffer`), its legs (`getOfferCollateral`), the basket
 * switch, each leg's opening cap and liquidation line now
 * (`basketLegOpeningCap`), and the chain's own preview of the accept for
 * the legs being signed (`previewBasketAccept`: the opening verdict, the
 * line bounds and each leg's risk-access block). An indexer row is never the source of a
 * term the user signs.
 */
import { useQueries, useQuery } from '@tanstack/react-query';
import type { Address, Hex } from 'viem';
import { usePublicClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { termAtFill } from '../lib/dueBy';
import { numeraireOf, type Numeraire } from './numeraire';
import {
  readBasketAcceptPreview,
  readLegOpeningCap,
  readOfferBasket,
  readOfferRateBounds,
  readRateWarning,
  type BasketAcceptPreviewRead,
  type LegOpeningFigures,
} from '../contracts/useBasketAcceptTerms';
import {
  COLLATERAL_KIND_BASKET,
  acceptRateFor,
  type RateLinkRefusal,
  type OfferBasketLeg,
  type SignedBasketLeg,
} from '../contracts/basketAccept';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** The stored basket offer, as the review shows it. */
export interface BasketOfferLive {
  /** The raw `getOffer` record (for the lifecycle terms list). */
  raw: Record<string, unknown>;
  creator: Address;
  offerType: number;
  lendingAsset: Address;
  /** The principal the acceptance binds: a lender's `amountMax`, a
   *  borrower's `amount`. */
  amount: bigint;
  /** The rate the loan would open at now, and the rate the acceptance
   *  signs: a lender's `interestRateBps`, a borrower's
   *  `interestRateBpsMax`, or for a rate-linked offer its effective
   *  endpoint for the term now (`offerRateBounds`). Zero while
   *  `rateRefusal` is set. */
  interestRateBps: bigint;
  /** The offer's rate follows the market reference. */
  rateLinked: boolean;
  /** Why a rate-linked offer cannot be taken now, or null. */
  rateRefusal: RateLinkRefusal | null;
  /** The rate is outside the term average's warning band (the accept
   *  needs the acceptor's acknowledgement), or null when it is inside. */
  rateWarning: { above: boolean; averageBps: number } | null;
  /** term-at-fill: the offer's term at the fill, resolved through
   *  `termAtFill` when the offer is read. */
  durationDays: bigint;
  prepayAsset: Address;
  useFullTermInterest: boolean;
  allowsPartialRepay: boolean;
  allowsPrepayListing: boolean;
  periodicInterestCadence: number;
  /** Open by the stored record: not deleted, not accepted, not expired by
   *  the chain's clock, nothing filled. (A sale-consumed offer is caught
   *  by the signer's position-token read.) */
  open: boolean;
  /** The offer's collateral is a basket with legs. */
  isBasket: boolean;
  legs: OfferBasketLeg[];
  basketsEnabled: boolean;
  numeraire: Numeraire | null;
}

/** Read the basket offer `offerId` on the read chain. */
export function useBasketOfferLive(offerId: number | undefined) {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: ['basketOfferLive', readChain.chainId, offerId],
    enabled: offerId !== undefined && Boolean(publicClient),
    refetchInterval: 30_000,
    queryFn: async (): Promise<BasketOfferLive> => {
      const client = publicClient!;
      const diamond = readChain.diamondAddress;
      const id = BigInt(offerId!);
      const [raw, basket, enabled, numeraireWord, block] = await Promise.all([
        client.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOffer',
          args: [id],
        }) as Promise<Record<string, unknown>>,
        readOfferBasket(client, diamond, id),
        client.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'basketsEnabled',
        }) as Promise<boolean>,
        client.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getNumeraireSymbol',
        }) as Promise<Hex>,
        client.getBlock({ blockTag: 'latest' }),
      ]);
      const isLender = Number(raw.offerType) === 0;
      const linkKind = Number(raw.linkKind ?? 0);
      // #4734 — the term a fill now binds: the stored term, or on a due-by
      // request the whole days left to its date at the chain's clock. The
      // rate, its warning and every figure below are read on it.
      const term = termAtFill(
        raw.durationDays as bigint,
        BigInt((raw.dueBy as bigint | number | undefined) ?? 0n),
        block.timestamp,
      );
      const rate = acceptRateFor({
        isLenderOffer: isLender,
        linkKind,
        storedRoleRateBps: isLender
          ? (raw.interestRateBps as bigint)
          : (raw.interestRateBpsMax as bigint),
        bounds:
          linkKind === 0
            ? null
            : await readOfferRateBounds(client, diamond, id, term),
      });
      const rateWarning =
        rate !== null && 'rateBps' in rate
          ? await readRateWarning(client, diamond, raw.lendingAsset as Address, term, rate.rateBps)
          : null;
      const expiresAt = raw.expiresAt as bigint;
      const open =
        (raw.creator as string).toLowerCase() !== ZERO_ADDRESS &&
        !Boolean(raw.accepted) &&
        !(expiresAt !== 0n && expiresAt <= block.timestamp) &&
        (raw.amountFilled as bigint) === 0n;
      return {
        raw,
        creator: raw.creator as Address,
        offerType: Number(raw.offerType),
        lendingAsset: raw.lendingAsset as Address,
        amount: isLender ? (raw.amountMax as bigint) : (raw.amount as bigint),
        interestRateBps: rate !== null && 'rateBps' in rate ? rate.rateBps : 0n,
        rateLinked: linkKind !== 0,
        rateRefusal: rate !== null && 'refusal' in rate ? rate.refusal : null,
        rateWarning,
        durationDays: term,
        prepayAsset: raw.prepayAsset as Address,
        useFullTermInterest: Boolean(raw.useFullTermInterest),
        allowsPartialRepay: Boolean(raw.allowsPartialRepay),
        allowsPrepayListing: Boolean(raw.allowsPrepayListing),
        periodicInterestCadence: Number(raw.periodicInterestCadence),
        open,
        isBasket: basket.kind === COLLATERAL_KIND_BASKET && basket.legs.length > 0,
        legs: basket.legs,
        basketsEnabled: enabled,
        numeraire: numeraireOf(numeraireWord),
      };
    },
  });
}

/** One leg's figures now, or its read state. */
export type LegFiguresRead =
  | { state: 'pending' }
  | { state: 'failed' }
  | { state: 'read'; figures: LegOpeningFigures };

/** `basketLegOpeningCap(asset, lendingAsset, lenderCapBps)` for each entry. */
export function useLegOpeningFigures(
  entries: readonly { asset: Address; lenderCapBps: number }[],
  lendingAsset: Address,
): LegFiguresRead[] {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const results = useQueries({
    queries: entries.map((e) => ({
      queryKey: ['basketLegOpeningCap', readChain.chainId, e.asset.toLowerCase(), lendingAsset.toLowerCase(), e.lenderCapBps],
      enabled: Boolean(publicClient),
      refetchInterval: 30_000,
      queryFn: () =>
        readLegOpeningCap(publicClient!, readChain.diamondAddress, e.asset, lendingAsset, e.lenderCapBps),
    })),
  });
  return results.map((r) =>
    r.isError
      ? { state: 'failed' as const }
      : r.data
        ? { state: 'read' as const, figures: r.data }
        : { state: 'pending' as const },
  );
}

/** `previewBasketAccept` for exactly `legs` by `acceptor`, or idle while
 *  `legs` is null (the inputs are not complete) or no wallet is connected
 *  (the acceptor's access is part of the answer). */
export function useBasketAcceptPreview(
  offerId: number | undefined,
  acceptor: Address | undefined,
  legs: SignedBasketLeg[] | null,
) {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    queryKey: [
      'basketAcceptPreview',
      readChain.chainId,
      offerId,
      acceptor?.toLowerCase(),
      legs?.map((l) => [l.asset.toLowerCase(), l.amount.toString(), l.capBps, l.minLineBps]),
    ],
    enabled: legs !== null && offerId !== undefined && acceptor !== undefined && Boolean(publicClient),
    refetchInterval: 30_000,
    queryFn: (): Promise<BasketAcceptPreviewRead> =>
      readBasketAcceptPreview(publicClient!, readChain.diamondAddress, BigInt(offerId!), acceptor!, legs!),
  });
}

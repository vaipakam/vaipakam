/**
 * `AcceptTerms` EIP-712 builder + signer — PORTED from
 * apps/defi/src/hooks/useAcceptTermsSigning.ts (#662/#725/#730; only
 * the wallet/chain plumbing changed). Every accept entry point
 * requires the acceptor to sign typed terms binding EVERY
 * loan-affecting offer field; the contract refuses an accept whose
 * signed terms don't match the stored offer (`OfferTermsMismatch`).
 *
 * Terms are built from the CANONICAL on-chain offer (`getOffer`), not
 * from any indexer row — a stale cache can therefore never make the
 * user sign wrong terms. The single risk-and-terms consent checkbox
 * is folded INTO the signed terms (no second checkbox).
 *
 * The risk-terms hash read FAILS CLOSED (see inline comments) — do
 * not soften that behaviour; a zero-hash ack on a gated Diamond
 * wastes the user's gas.
 */
import { useCallback } from 'react';
import {
  encodeAbiParameters,
  keccak256,
} from 'viem';
import type { Address, Hex, WalletClient } from 'viem';
import { usePublicClient, useWalletClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import {
  signedOrderHash,
  signedOrderTakerRefusal,
  signedOrderTimeWindowsOpen,
  type SignedOrderWire,
  signedOfferCeiling,
} from '../lib/signedOffer';
import { readLiveProtocolFees } from '../data/fees';
import { readSignedOfferCancelFloor, signedTakerRefusalMessage } from '../data/signedTakerRefusal';
import { isAssetIlliquidLive, isMissingSelectorError } from './preflights';
import { linkedOfferKind } from './linkedOfferKind';
import { loanEndTimeOf, readLoanLive } from './loanLive';
import { rateFieldsOf, rateToSign, readFillRate, type RateSource } from './fillRate';
import { acceptorBindsStamp, readOpeningStamp, stampBoundToSign } from './openingStamp';
import {
  illiquidAcknowledgements,
  illiquidLegUnreviewed,
  reviewedMismatches,
  type ReviewedAcceptTerms,
} from './acceptReview';
import {
  assertTokenScreenLive,
  screenTargets,
  type ReviewedTokenScreen,
} from './acceptTokenScreen';
import { PositionGoneError, readPositionOwnerOn } from '../contracts/positionNft';
// One deadline window for every price-exposed transaction (#3412): the
// signed accept terms, the Permit2 pulls and every `validUntil` share it.
import { txValidUntil } from '@vaipakam/lib/txDeadline';
import { termAtFill } from '../lib/dueBy';
import { shownSettingsVersion, type SettingsReader } from './settingsVersion';
import { acceptTypedData, type AcceptTermsLike } from '@vaipakam/lib/acceptCommitment';
import { creatorVaultAddress } from './offerPostProof';
import { runStepCheck } from './approvalFlow';
import { assertFiguresReadThroughWallet, type ReadGeneration } from '../chainOnly/walletReads';


// The `AcceptTerms` struct `acceptOffer` takes, field for field. Field ORDER +
// types MUST match `LibAcceptTerms.AcceptTerms` (enums encoded as `uint8`).
// Since #3379 B3 part 2c-2 the signature is NOT over this struct: the
// acceptor signs an `Accept` commitment in its vault's domain
// (`@vaipakam/lib/acceptCommitment`), which carries every field here but
// `acceptor`, `nonce` and `deadline` after the vault header.
export const ACCEPT_TERMS_TYPES = {
  AcceptTerms: [
    { name: 'acceptor', type: 'address' },
    { name: 'offerCreator', type: 'address' },
    { name: 'offerKey', type: 'bytes32' },
    { name: 'offerType', type: 'uint8' },
    { name: 'lendingAsset', type: 'address' },
    { name: 'collateralAsset', type: 'address' },
    { name: 'amount', type: 'uint256' },
    { name: 'collateralAmount', type: 'uint256' },
    { name: 'interestRateBps', type: 'uint256' },
    { name: 'durationDays', type: 'uint256' },
    { name: 'tokenId', type: 'uint256' },
    { name: 'collateralTokenId', type: 'uint256' },
    { name: 'quantity', type: 'uint256' },
    { name: 'collateralQuantity', type: 'uint256' },
    { name: 'assetType', type: 'uint8' },
    { name: 'collateralAssetType', type: 'uint8' },
    { name: 'prepayAsset', type: 'address' },
    { name: 'useFullTermInterest', type: 'bool' },
    { name: 'allowsPartialRepay', type: 'bool' },
    { name: 'allowsPrepayListing', type: 'bool' },
    { name: 'allowsParallelSale', type: 'bool' },
    { name: 'refinanceTargetLoanId', type: 'uint256' },
    { name: 'linkedLoanId', type: 'uint256' },
    { name: 'parallelSaleOrderHash', type: 'bytes32' },
    { name: 'periodicInterestCadence', type: 'uint8' },
    { name: 'riskAndTermsConsent', type: 'bool' },
    { name: 'acknowledgedIlliquidLendingAsset', type: 'address' },
    { name: 'acknowledgedIlliquidCollateralAsset', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
    // #730 — the live risk-terms HASH this acknowledgement is bound to.
    { name: 'riskTermsHash', type: 'bytes32' },
    // #1347 — the acceptor's per-party Full VPFI fee-entitlement tariff opt-in.
    // MUST stay last, matching the append to `LibAcceptTerms.ACCEPT_TERMS_TYPEHASH`.
    // Defaulted off here (non-Full); the Full-tariff accept UI ships in PR-8 (#1355).
    { name: 'acceptorFull', type: 'bool' },
    { name: 'acceptorMaxCStar', type: 'uint256' },
    { name: 'acceptorAllowFullDowngrade', type: 'bool' },
    // #3682 — the integrator a BORROWER acceptor names (zero = none); the
    // contract reads it only when the acceptor is the borrower. Last, as in
    // `LibAcceptTerms.ACCEPT_TERMS_TYPEHASH`.
    { name: 'integrator', type: 'address' },
    { name: 'rateFarFromAverageAcknowledged', type: 'bool' },
    // #4475 — a borrower acceptor's bound on the opening stamp, last in the typehash.
    { name: 'minLiquidationLtvBps', type: 'uint16' },
    { name: 'maxLiqDiscountBps', type: 'uint16' },
    // #4734 — the offer's due-by date (unix seconds, 0 = none), bound by
    // equality against the offer (`OfferTermsMismatch(25)`).
    { name: 'dueBy', type: 'uint64' },
    // The settings version of the acceptor's own vault, the last one this
    // browser told them about.
    { name: 'settingsVersion', type: 'uint64' },
  ],
} as const;

export interface AcceptTerms {
  acceptor: Address;
  offerCreator: Address;
  offerKey: Hex;
  offerType: number;
  lendingAsset: Address;
  collateralAsset: Address;
  amount: bigint;
  collateralAmount: bigint;
  interestRateBps: bigint;
  /** term-at-fill: the term this acceptance binds, the offer's term at the
   *  fill (`LibDueBy.term`), never a dated request's stored figure. */
  durationDays: bigint;
  tokenId: bigint;
  collateralTokenId: bigint;
  quantity: bigint;
  collateralQuantity: bigint;
  assetType: number;
  collateralAssetType: number;
  prepayAsset: Address;
  useFullTermInterest: boolean;
  allowsPartialRepay: boolean;
  allowsPrepayListing: boolean;
  allowsParallelSale: boolean;
  refinanceTargetLoanId: bigint;
  linkedLoanId: bigint;
  parallelSaleOrderHash: Hex;
  periodicInterestCadence: number;
  riskAndTermsConsent: boolean;
  acknowledgedIlliquidLendingAsset: Address;
  acknowledgedIlliquidCollateralAsset: Address;
  nonce: bigint;
  deadline: bigint;
  riskTermsHash: Hex;
  // #1347 — acceptor's Full VPFI tariff opt-in (defaulted off until PR-8).
  acceptorFull: boolean;
  acceptorMaxCStar: bigint;
  acceptorAllowFullDowngrade: boolean;
  // #3682 — the integrator a borrower acceptor names (zero = none).
  integrator: Address;
  // #3713 — the acceptor confirmed taking a rate outside the warning band
  // around the term average (needed only when the loan's rate is outside it).
  rateFarFromAverageAcknowledged: boolean;
  // #4475 — a borrower acceptor's bound on the loan's opening stamp (no
  // bound = 0 and 10000); a lender acceptor's is not read.
  minLiquidationLtvBps: number;
  maxLiqDiscountBps: number;
  /** #4734 — the offer's due-by date (unix seconds, 0 = none). */
  dueBy: bigint;
  settingsVersion: bigint;
}

export interface AcceptTermsPayload {
  terms: AcceptTerms;
  signature: Hex;
}

/** #3682 — this app is the platform's own door, so it names no integrator
 *  when its user accepts. */
/** The connected chain's read client. */
type ChainClient = NonNullable<ReturnType<typeof usePublicClient>>;

const NO_INTEGRATOR = '0x0000000000000000000000000000000000000000' as Address;

const ASSET_TYPE_ERC20 = 0; // LibVaipakam.AssetType.ERC20
const OFFER_TYPE_LENDER = 0; // LibVaipakam.OfferType.Lender
const ZERO_HASH =
  '0x0000000000000000000000000000000000000000000000000000000000000000' as Hex;

export function useAcceptTermsSigning() {
  const { address, walletChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();

  const sign = useCallback(
    async (
      flow: ReadGeneration,
      input: {
      offerId: bigint;
      /** The single mandatory risk-and-terms consent checkbox. */
      consent: boolean;
      /** #1355 — the acceptor's OWN Full VPFI tariff opt-in (pulls the
       *  quoted `C*` from the acceptor's vault at fill). Omitted ⇒
       *  non-Full, the pre-#1347 behaviour. `maxCStar` is MANDATORY
       *  when opting in — the contract reverts a Full authorization
       *  without a ceiling (`FullTariffMaxCStarRequired`), so a zero
       *  ceiling fails HERE, before the wallet prompt. */
      fullTariff?: {
        full: boolean;
        maxCStar: bigint;
        allowDowngrade: boolean;
        blocked?: boolean;
        blockedReason?: 'unavailable' | 'ceiling';
      };
      /** #2725 — EVERY term the signature binds, as the review showed it,
       *  and the legs it showed as illiquid (#2728). Compared in full
       *  against the canonical terms BEFORE the wallet is asked to sign:
       *  the signature is the acknowledgement, so the user must never sign
       *  terms that differ from what they reviewed, even if the transaction
       *  would be aborted afterwards. Required, so a review cannot leave a
       *  bound term out of the comparison by omission. */
      expected: ReviewedAcceptTerms;
      /** #2726 — the token-security verdicts the review showed
       *  (`useTokenScreen().reviewed`). Required, so no accept reaches the
       *  wallet without the screen. */
      screen: ReviewedTokenScreen;
    }): Promise<AcceptTermsPayload> => {
      if (!address || !walletChain) {
        throw new Error(copy.errors.walletConnectFirst);
      }
      if (!walletClient) throw new Error(copy.errors.walletClientUnavailable);
      if (!publicClient) throw new Error(copy.errors.noRpcClient);
      const fullTariff = resolveFullTariffInput(input.fullTariff);

      const diamondAddr = walletChain.diamondAddress;

      // Read the canonical offer so the signed terms match the stored
      // offer field-for-field (avoids `OfferTermsMismatch`), plus the
      // CHAIN clock — expiry and the signature deadline are judged by
      // block.timestamp on-chain, so a skewed local clock must not
      // decide either.
      const [o, latestBlock] = await Promise.all([
        publicClient.readContract({
          address: diamondAddr,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOffer',
          args: [input.offerId],
        }) as Promise<Record<string, unknown>>,
        publicClient.getBlock({ blockTag: 'latest' }),
      ]);
      const chainNow = latestBlock.timestamp;
      // #4734 — the term this fill binds: the stored term, or on a request due
      // by a date the whole days left to it at the chain's clock.
      const storedTermAtFill = termAtFill(
        o.durationDays as bigint,
        BigInt((o.dueBy as bigint | number | undefined) ?? 0n),
        chainNow,
      );

      await assertStoredOfferOpen(publicClient, diamondAddr, o, chainNow);

      // #729/#735 — the risk-access gate can reject the accept ON-CHAIN
      // after every client check passed: acceptor tier too low, an
      // illiquid pair needing a STANDING per-pair consent this app has
      // no surface to collect (the canonical case: an NFT rental whose
      // prepay token is illiquid — the gate keys the rental's lend leg
      // off `prepayAsset`, while the #662 ack signed here names the
      // rented NFT, so the ack can never cover it), or a strict-mode
      // mid-tier ack. Preview the gate non-reverting BEFORE any
      // signature or approval. 0 = clear, 4 = soft (THIS signature's
      // own ack clears it at accept time) — anything else is a hard
      // block the accept would revert on. A missing selector means an
      // older deploy without the preview — proceed, the contract still
      // enforces; a transport failure fails CLOSED (retrying is free,
      // a wasted approval is not).
      try {
        // Both previews pinned to ONE block (Codex #1517 r6): a
        // creator tier change / terms bump mining between them could
        // pair a creator-caused code 1 with creator code 0 and
        // misattribute the block to the acceptor (or vice versa).
        const gateProbeBlock = await publicClient.getBlockNumber();
        const gateBlock = (await publicClient.readContract({
          address: diamondAddr,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'previewOfferAcceptBlock',
          args: [input.offerId, address],
          blockNumber: gateProbeBlock,
        })) as number | bigint;
        // #3231 — every non-zero code blocks. The retired code 4 ("the accept
        // acknowledgement will cover it") is blocking too: an illiquid pair
        // needs a standing consent armed before the deal, and a Diamond that
        // still returns 4 has not been refreshed past #3231 yet.
        if (Number(gateBlock) !== 0) {
          // Codex #1517 r4 — the combined preview reports the CREATOR's
          // block first (RiskPreviewFacet.previewOfferAcceptBlock), so
          // disambiguate with the creator-only preview before wording
          // the failure: a creator-side gap must read as the creator's
          // requirement, and an ACCEPTOR tier shortfall (code 1) is
          // recoverable on /risk-access — say so instead of the generic
          // "can't collect" dead end. An UNKNOWN creator preview
          // (absent selector / failed read) keeps the neutral generic
          // message — attributing a possibly-creator-caused code 1 to
          // the acceptor would send them to raise a tier that cannot
          // unblock the offer (r5).
          let creatorBlock: number | null = null;
          try {
            creatorBlock = Number(
              await publicClient.readContract({
                address: diamondAddr,
                abi: DIAMOND_ABI_VIEM,
                functionName: 'previewCreatorBlock',
                args: [input.offerId],
                blockNumber: gateProbeBlock,
              }),
            );
          } catch {
            creatorBlock = null; // unknown — stay neutral
          }
          if (creatorBlock !== null && creatorBlock !== 0) {
            throw new Error(copy.match.riskGateCreatorBlocked);
          }
          if (creatorBlock === 0 && Number(gateBlock) === 1) {
            throw new Error(copy.match.riskGateTierTooLow);
          }
          throw new Error(copy.match.riskGateBlocked);
        }
      } catch (e) {
        if (
          e instanceof Error &&
          (e.message === copy.match.riskGateBlocked ||
            e.message === copy.match.riskGateTierTooLow ||
            e.message === copy.match.riskGateCreatorBlocked)
        ) {
          throw e;
        }
        if (!isMissingSelectorError(e)) throw e;
      }

      // #725 — auto-linked sale/offset target loan id; 0 for a normal
      // offer. Read from chain so a sale-vehicle / preclose-offset offer
      // signs the right value.
      const linkedLoanId = (await publicClient.readContract({
        address: diamondAddr,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getOfferLinkedLoanId',
        args: [input.offerId],
      })) as bigint;

      // #986 P3 — a SALE-VEHICLE offer binds against the LINKED LOAN's
      // LIVE fields, not the stored offer's. Mirrors
      // `OfferAcceptFacet._verifyAndBindAccept`: amount must equal
      // `saleLoan.principal`, durationDays must equal the loan's
      // original `durationDays`, `dueBy` must equal the loan's due date by
      // its own clock (`LibLoanClock.maturity`; a term restarted since the
      // review ends on another day), and collateralAmount is a `<=`-floor
      // against `saleLoan.collateralAmount` (bind the live value so a
      // collateral reduction between review and accept aborts, while a
      // harmless top-up still passes). Building these from the offer
      // would OfferTermsMismatch the moment the loan moved (e.g. a
      // partial repay after listing). Which vehicle a linked offer is
      // comes from its own offer type (`linkedOfferKind`), the same
      // split the contract's two links make — never from comparing the
      // creator with the loan's parties, which one wallet holding both
      // sides would misread (Codex #2675 r1). Offset offers keep the
      // plain offer-field binding (the contract's else-branch).
      let saleLoan: {
        principal: bigint;
        durationDays: bigint;
        dueAt: bigint;
        collateralAmount: bigint;
      } | null = null;
      if (linkedLoanId !== 0n && linkedOfferKind(o.offerType as number) === 'sale') {
        const loan = await readLoanLive(publicClient, diamondAddr, linkedLoanId);
        // The completion requires the loan Active — a settled/defaulted
        // loan's listing can never complete, so fail before any
        // signature like the other doomed-accept guards.
        if (loan.status !== 0) {
          throw new Error(copy.match.offerGone);
        }
        saleLoan = {
          principal: loan.principal,
          // stored-term: the loan's own term, not an offer's.
          durationDays: loan.durationDays,
          dueAt: loanEndTimeOf(loan),
          collateralAmount: loan.collateralAmount,
        };
      }

      // #730 — stamp the live risk-terms HASH (fail-closed helper below,
      // shared with the signed-offer accept signer).
      const riskTermsHash = await readRiskTermsHashFailClosed(
        publicClient,
        diamondAddr,
      );

      const isERC20 = Number(o.assetType) === ASSET_TYPE_ERC20;
      const isLender = Number(o.offerType) === OFFER_TYPE_LENDER;
      // Role-correct endpoints — mirror `OfferAcceptFacet._bindTermsToOffer`:
      // ERC-20 lender ⇒ amountMax / interestRateBps; ERC-20 borrower ⇒
      // amount / interestRateBpsMax; NFT ⇒ amount / interestRateBps.
      const roleAmount = isERC20
        ? isLender
          ? (o.amountMax as bigint)
          : (o.amount as bigint)
        : (o.amount as bigint);
      // The typed rate, or on a rate-linked offer the rate the review showed.
      const rateFields = rateFieldsOf(o as unknown as RateSource);
      const roleRate = await rateToSign({
        fields: rateFields,
        reviewedBps: input.expected.interestRateBps,
        readLive: () => readFillRate(publicClient, diamondAddr, rateFields, storedTermAtFill),
      });

      const lendingAsset = o.lendingAsset as Address;
      const collateralAsset = o.collateralAsset as Address;

      // Codex #1412 r4 — a stored STRICT creator Full that cannot complete
      // dooms the accept after the taker signs (see the helper).
      if (
        Boolean(o.creatorFull) &&
        !Boolean(o.creatorAllowFullDowngrade) &&
        isERC20 &&
        !saleLoan
      ) {
        await assertCreatorFullCanComplete({
          publicClient,
          diamondAddress: diamondAddr,
          offer: { creator: o.creator, creatorMaxCStar: o.creatorMaxCStar },
          lendingAsset,
          amount: roleAmount,
          termAtFill: storedTermAtFill,
        });
      }


      // #2728 — a leg that reads illiquid NOW but was not shown as illiquid
      // would be signed with no acknowledgement for it, and the in-kind
      // default it brings was never disclosed. Abort before signing; the
      // re-review, which reads liquidity live, then shows the warning. Reads
      // fail CLOSED: an unknown must not sign as "liquid".
      const [lendingIlliquid, collateralIlliquid] = await Promise.all([
        isAssetIlliquidLive({
          publicClient,
          diamondAddress: diamondAddr,
          asset: lendingAsset,
          failClosed: true,
        }),
        isAssetIlliquidLive({
          publicClient,
          diamondAddress: diamondAddr,
          asset: collateralAsset,
          failClosed: true,
        }),
      ]);
      if (
        illiquidLegUnreviewed(input.expected.illiquidLegs, {
          lending: lendingIlliquid,
          collateral: collateralIlliquid,
        })
      ) {
        throw new Error(copy.match.termsChanged);
      }

      // #4475 — the borrower's bound on the loan's opening stamp: the line and
      // discount the review showed, refused here if the live figures have
      // moved against them since (the loan could not open inside the bound).
      // A lender acceptor, or a collateral that stamps nothing, binds none.
      // The live read fails CLOSED: nothing is signed on an unknown.
      const stampBound = await stampBoundToSign({
        binds: acceptorBindsStamp({
          offerType: Number(o.offerType),
          collateralAssetType: Number(o.collateralAssetType),
          collateralAsset,
        }),
        reviewed: input.expected.openingStamp,
        collateralIlliquidNow: collateralIlliquid,
        readLive: () => readOpeningStamp(publicClient, diamondAddr, collateralAsset, lendingAsset),
      });

      const terms: AcceptTerms = {
        acceptor: address,
        offerCreator: o.creator as Address,
        // Direct-accept offerKey is keccak256(abi.encode(offerId)).
        offerKey: keccak256(
          encodeAbiParameters([{ type: 'uint256' }], [input.offerId]),
        ),
        offerType: Number(o.offerType),
        lendingAsset,
        collateralAsset,
        amount: saleLoan ? saleLoan.principal : roleAmount,
        collateralAmount: saleLoan
          ? saleLoan.collateralAmount
          : (o.collateralAmount as bigint),
        interestRateBps: roleRate,
        durationDays: saleLoan ? saleLoan.durationDays : storedTermAtFill,
        tokenId: o.tokenId as bigint,
        collateralTokenId: o.collateralTokenId as bigint,
        quantity: o.quantity as bigint,
        collateralQuantity: o.collateralQuantity as bigint,
        assetType: Number(o.assetType),
        collateralAssetType: Number(o.collateralAssetType),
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
        // #2728 — acknowledge only the legs the review showed as illiquid.
        // A leg that turns illiquid after signing then fails the contract's
        // own check, so the accept is refused and reviewed again instead of
        // passing on a consent the user never gave.
        ...illiquidAcknowledgements(input.expected.illiquidLegs, lendingAsset, collateralAsset),
        nonce: randomNonce(),
        deadline: txValidUntil(chainNow),
        riskTermsHash,
        // #1355 — the acceptor's Full VPFI tariff opt-in, from the
        // review screen's control (absent ⇒ non-Full).
        ...fullTariff,
        integrator: NO_INTEGRATOR,
        // #3713 — not asked on this screen yet: a rate outside the band is
        // refused by name and the review shows why.
        rateFarFromAverageAcknowledged: false,
        ...stampBound,
        dueBy: saleLoan
          ? saleLoan.dueAt
          : BigInt((o.dueBy as bigint | number | undefined) ?? 0n),
        settingsVersion: await shownSettingsVersion({
          reader: publicClient as unknown as SettingsReader,
          diamond: diamondAddr,
          chainId: walletChain.chainId,
          account: address,
        }),
      };

      // #2725 — reviewed-vs-canonical comparison over EVERY reviewed field
      // (`ACCEPT_TERMS_FIELD_SOURCE`), BEFORE the wallet is asked to sign —
      // the signature IS the acknowledgement, so terms the user never
      // reviewed must never receive one.
      if (reviewedMismatches(input.expected, terms).length > 0) {
        throw new Error(copy.match.termsChanged);
      }

      // #2726 — the token screen, on the legs of the terms being signed: a
      // blocked or unverifiable token refuses, and a warning passes only
      // when the review showed that exact warning.
      await assertTokenScreenLive({
        chainId: walletChain.chainId,
        targets: screenTargets(terms),
        reviewed: input.screen,
        queryClient,
      });

      // AFTER the reviewed-vs-canonical comparison, deliberately (Codex #1700
      // r7): an amendment that raises the principal enough to cross the
      // ceiling would otherwise throw the ceiling error first, so the user
      // would be told to raise a ceiling while the real problem is that the
      // terms they reviewed no longer exist — and the caller would never
      // receive `termsChanged`, so it would not invalidate the stale offer.
      // Terms first, tariff second.
      // The ACCEPTOR's own ceiling, re-read live for the same reason the
      // creator's is (Codex #1700 r3 F2): the click-time snapshot cannot see a
      // quote that crossed while the preflights above were awaiting.
      await assertAcceptorCeilingLive({
        publicClient,
        diamondAddress: diamondAddr,
        lendingAsset,
        amount: roleAmount,
        durationDays: saleLoan ? saleLoan.durationDays : storedTermAtFill,
        full: fullTariff.acceptorFull,
        allowDowngrade: fullTariff.acceptorAllowFullDowngrade,
        maxCStar: fullTariff.acceptorMaxCStar,
        queryClient,
        chainId: walletChain.chainId,
      });

      // #3379 B3 part 2c-2 — the accept is proven to the acceptor's OWN
      // vault: an `Accept` commitment in the vault's domain, signed against
      // the vault the Diamond records or the address the accept creates it at.
      const signature = await signAcceptCommitment(
        flow,
        walletClient,
        address,
        terms,
        walletChain.chainId,
        await creatorVaultAddress(publicClient, diamondAddr, address),
      );

      return { terms, signature };
    },
    [address, walletChain, walletClient, publicClient, queryClient],
  );

  return { sign };
}

/**
 * Refuse STALE accepts of stored offer `o` (as `getOffer` read it) before
 * any signature or approval: cancelled, accepted, expired by the chain's
 * clock, partly filled, or consumed by a sale. Shared by the single and the
 * basket (#4537) acceptance signers.
 */
export async function assertStoredOfferOpen(
  publicClient: ChainClient,
  diamondAddr: Address,
  o: Record<string, unknown>,
  chainNow: bigint,
): Promise<void> {
  // Refuse STALE accepts before any signature or approval: an
  // already-accepted, expired, or cancelled (storage-deleted →
  // zero creator) offer can return the same economic terms, so the
  // caller's reviewed-vs-signed comparison alone wouldn't catch it
  // and the user would mine an approval tx for a doomed accept.
  const creator = (o.creator as string).toLowerCase();
  if (creator === '0x0000000000000000000000000000000000000000') {
    throw new Error(copy.match.offerGone);
  }
  if (Boolean(o.accepted)) {
    throw new Error(copy.match.offerGone);
  }
  const expiresAt = o.expiresAt as bigint;
  if (expiresAt !== 0n && expiresAt <= chainNow) {
    throw new Error(copy.match.offerGone);
  }
  // A partially matched offer can only be consumed by the matcher
  // path — direct acceptOffer reverts OfferPartiallyFilled.
  if ((o.amountFilled as bigint) > 0n) {
    throw new Error(copy.match.offerGone);
  }
  // A Scenario-A parallel sale (markOfferConsumedBySale) is stamped
  // in a side mapping getOffer doesn't expose — the storage row
  // still reads open. But that terminal (like cancelOffer) RETIRES
  // the offer's position NFT, so a token with no live holder is the
  // reliable signal that acceptOffer would revert on the terminal bit.
  try {
    await readPositionOwnerOn(publicClient, diamondAddr, o.positionTokenId as bigint);
  } catch (e) {
    if (e instanceof PositionGoneError) throw new Error(copy.match.offerGone);
    throw e; // a read that failed — surface, don't guess
  }
}

/**
 * Codex #1412 r4 — a stored STRICT creator Full that cannot complete dooms
 * the accept AFTER the taker signs and approves (`_fullTariffShouldRun`
 * routes the tariff even while the kill switch is off). Preflight the
 * deterministic killers — switch off, unpriceable/illiquid principal, quote
 * over the creator's ceiling, creator vault short — and abort BEFORE any
 * wallet prompt. Fail OPEN on transport/missing-selector failures: the
 * contract enforces regardless; this only saves the taker a wasted
 * signature + approval. The caller asks only for a strict Full offer
 * (`creatorFull` and no downgrade). Shared by the single and the basket
 * (#4537) acceptance signers.
 */
export async function assertCreatorFullCanComplete(args: {
  publicClient: ChainClient;
  diamondAddress: Address;
  /** The creator's side of the stored offer. Only these two fields: the
   *  term is passed on its own (below), never read from the stored offer. */
  offer: { creator: unknown; creatorMaxCStar: unknown };
  lendingAsset: Address;
  amount: bigint;
  /** #4734 (Codex #4884 r2) — the term this fill binds (`termAtFill` at the
   *  chain's clock), which is what the charge is quoted on. A due-by
   *  request's stored `durationDays` is its term at creation or the last
   *  fill, so it is deliberately not readable here. */
  termAtFill: bigint;
}): Promise<void> {
  const { publicClient, diamondAddress, offer, lendingAsset, amount, termAtFill: term } = args;
  try {
    const [enabled] = (await publicClient.readContract({
      address: diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getFeeEntitlementConfig',
    })) as readonly [boolean, bigint, bigint];
    let blocked = !enabled;
    let cStar = 0n;
    if (!blocked) {
      const [q, numeraireOk] = (await publicClient.readContract({
        address: diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'quoteCStar',
        args: [lendingAsset, amount, term],
      })) as readonly [bigint, boolean];
      cStar = q;
      const lendingIlliquidNow = await isAssetIlliquidLive({
        publicClient,
        diamondAddress,
        asset: lendingAsset,
        failClosed: false,
      });
      blocked =
        !numeraireOk ||
        lendingIlliquidNow ||
        cStar > (offer.creatorMaxCStar as bigint);
    }
    if (!blocked) {
      const vpfiToken = (await publicClient.readContract({
        address: diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getVPFIToken',
      })) as Address;
      // Codex #1412 r5 — from the RAW protocol-tracked balance, not
      // the tier stamp (the tier read already nets out frozen
      // proceeds). The contract's `freeHolding` is exactly that
      // balance minus liens and minus any payout protected account
      // mode holds back, which is what the charge can draw.
      const free = (await publicClient.readContract({
        address: diamondAddress,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'freeHolding',
        args: [offer.creator as Address, 0, vpfiToken, 0n],
      })) as bigint;
      blocked = free < cStar;
    }
    if (blocked) throw new Error(copy.tariff.creatorFullBlocked);
  } catch (e) {
    if (
      e instanceof Error &&
      e.message === copy.tariff.creatorFullBlocked
    ) {
      throw e;
    }
    // Transport / selector-shaped failure — proceed; enforced on-chain.
  }
}

/** #730 — read the live risk-terms HASH. FAIL CLOSED: only a Diamond
 *  with RiskAccessFacet entirely absent may sign the zero hash; a
 *  transient RPC failure or a partial-#730 deploy must throw instead
 *  of silently signing a rejectable ack. Shared by the direct-accept
 *  and signed-offer accept signers. */
export async function readRiskTermsHashFailClosed(
  publicClient: NonNullable<ReturnType<typeof usePublicClient>>,
  diamondAddr: Address,
): Promise<Hex> {
  try {
    return (await publicClient.readContract({
      address: diamondAddr,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getCurrentRiskTermsHash',
    })) as Hex;
  } catch (e) {
    if (!isMissingSelectorError(e)) throw e;
    // Getter absent — distinguish "no RiskAccessFacet at all" (zero
    // hash OK) from a partial upgrade (fail) by probing a stable
    // pre-#730 selector.
    let riskFacetPresent = true;
    try {
      await publicClient.readContract({
        address: diamondAddr,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'getCurrentRiskTermsVersion',
      });
    } catch (probe) {
      if (isMissingSelectorError(probe)) riskFacetPresent = false;
      else throw probe;
    }
    if (riskFacetPresent) {
      throw new Error(
        'RiskAccessFacet is deployed without getCurrentRiskTermsHash (#730 deploy skew) — refusing to sign with a zero risk-terms anchor.',
      );
    }
    return ZERO_HASH;
  }
}

/**
 * #1131 slice D — `AcceptTerms` builder + signer for filling a GASLESS
 * signed offer (`SignedOfferFacet.acceptSignedOffer`). Same anti-
 * phishing contract as {@link useAcceptTermsSigning}, adapted to the
 * one structural difference: the offer doesn't exist on-chain at sign
 * time, so the terms are built from the SIGNED ORDER itself and
 * `offerKey` binds the signed-offer ORDER HASH (the value
 * `verifyAndBindAccept` receives on the fill path) instead of
 * `keccak256(abi.encode(offerId))`.
 *
 * The order hash is RECOMPUTED LOCALLY from the order fields — the
 * indexer row's `orderHash` is never trusted for signing, so a stale or
 * hostile book cache can't bind the taker to terms that differ from
 * what is displayed (the displayed terms come from the same `order`
 * object being hashed).
 *
 * Field binding mirrors the materialize path exactly:
 * `LibSignedOffer.toCreateOfferParams` copies every order field
 * verbatim into the stored offer, so `_bindTermsToOffer`'s role-correct
 * endpoints resolve against the order's own values (ERC-20 lender ⇒
 * `amountMax` / `interestRateBps`; ERC-20 borrower ⇒ `amount` /
 * `interestRateBpsMax`). A freshly-materialized offer can never carry a
 * sale/offset link, so `linkedLoanId = 0` and `parallelSaleOrderHash`
 * is the storage-default zero hash.
 */
export function useSignedOfferAcceptTermsSigning() {
  const { address, walletChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();

  const sign = useCallback(
    async (
      flow: ReadGeneration,
      input: {
      order: SignedOrderWire;
      /** #2725 — every term the fill confirm SHOWED
       *  (`reviewedTermsFromOrder` of the order it displayed). Compared in
       *  full against the terms built from `order` before signing. */
      reviewed: ReviewedAcceptTerms;
      /** #2726 — the token-security verdicts the confirm showed. */
      screen: ReviewedTokenScreen;
      /** The single mandatory risk-and-terms consent checkbox. */
      consent: boolean;
      /** #1355 — the TAKER's own Full VPFI tariff opt-in (see the
       *  direct signer's doc). The MAKER of a signed order cannot opt
       *  in at all (#1369) — there is no post-create moment to arm the
       *  offer, so the maker side always resolves non-Full. */
      fullTariff?: {
        full: boolean;
        maxCStar: bigint;
        allowDowngrade: boolean;
        blocked?: boolean;
        blockedReason?: 'unavailable' | 'ceiling';
      };
    }): Promise<{ payload: AcceptTermsPayload; orderHash: Hex }> => {
      if (!address || !walletChain) {
        throw new Error(copy.errors.walletConnectFirst);
      }
      if (!walletClient) throw new Error(copy.errors.walletClientUnavailable);
      if (!publicClient) throw new Error(copy.errors.noRpcClient);
      const fullTariff = resolveFullTariffInput(input.fullTariff);

      const diamondAddr = walletChain.diamondAddress;
      const o = input.order;
      const orderHash = signedOrderHash(o);

      // Refuse DOOMED fills before any signature or approval — the
      // signed-offer analogue of the direct path's staleness guards:
      // the on-chain fill ledger (non-zero ⇒ filled OR cancelled), the
      // signer's batch-invalidated nonce, and both time windows judged
      // on CHAIN time (what `_vetSignedOffer` judges on), never the
      // device clock.
      const [latestBlock, filled, nonceUsed, ended] = await Promise.all([
        publicClient.getBlock({ blockTag: 'latest' }),
        publicClient.readContract({
          address: diamondAddr,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'signedOfferFilledAmount',
          args: [orderHash],
        }) as Promise<bigint>,
        publicClient.readContract({
          address: diamondAddr,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'isSignedOfferNonceUsed',
          args: [o.signer as Address, BigInt(o.nonce)],
        }) as Promise<boolean>,
        publicClient.readContract({
          address: diamondAddr,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'isSignedOfferEnded',
          args: [orderHash],
        }) as Promise<boolean>,
      ]);
      const chainNow = latestBlock.timestamp;
      // #4734 — the term this fill binds (a dated order signs no term).
      const signedTermAtFill = termAtFill(BigInt(o.durationDays), BigInt(o.dueBy ?? '0'), chainNow);
      if (filled !== 0n || nonceUsed || ended) {
        throw new Error(copy.desk.signed.gone);
      }
      // Codex #1145 round-3 P2 — both windows judged with the shared
      // 60 s submit margin (`signedOrderTimeWindowsOpen`), not a bare
      // `chainNow > t` compare: the fill MATERIALIZES through
      // `createOffer`, whose `expiresAt <= block.timestamp` boundary
      // treats equality as expired, and wallet prompts + a possible
      // approval transaction sit between this read and the write
      // landing — an at-or-near-expiry order must fail HERE, before
      // the taker signs or approves anything.
      if (!signedOrderTimeWindowsOpen(o, chainNow)) {
        throw new Error(copy.desk.signed.gone);
      }
      // #3327 — the maker's own limits: a named taker, a co-signer, the
      // fee caps against the LIVE fees and the cancel floor. Each is a
      // fill the contract refuses, so it is refused here before any
      // signature or approval.
      const [liveFees, cancelFloor] = await Promise.all([
        readLiveProtocolFees(publicClient, diamondAddr),
        readSignedOfferCancelFloor(publicClient, diamondAddr, o.signer as Address),
      ]);
      const refusal = signedOrderTakerRefusal(o, address, {
        // #4810 — the taker stages judged on chain time, as the fill is.
        now: chainNow,
        fees: liveFees,
        cancelFloor,
      });
      if (refusal !== null) throw new Error(signedTakerRefusalMessage(refusal, o));

      // The compact fill confirm has NO surface for the in-kind
      // (illiquid) default disclosure, so it shows no leg as illiquid —
      // re-read liquidity live and abort on a leg that reads illiquid,
      // the same rule the direct signer applies. Reads fail CLOSED — an
      // unknown must not sign as "liquid".
      const [lendingIlliquid, collateralIlliquid] = await Promise.all([
        isAssetIlliquidLive({
          publicClient,
          diamondAddress: diamondAddr,
          asset: o.lendingAsset as Address,
          failClosed: true,
        }),
        isAssetIlliquidLive({
          publicClient,
          diamondAddress: diamondAddr,
          asset: o.collateralAsset as Address,
          failClosed: true,
        }),
      ]);
      if (
        illiquidLegUnreviewed(input.reviewed.illiquidLegs, {
          lending: lendingIlliquid,
          collateral: collateralIlliquid,
        })
      ) {
        throw new Error(copy.desk.signed.illiquid);
      }

      const riskTermsHash = await readRiskTermsHashFailClosed(
        publicClient,
        diamondAddr,
      );

      // Role-correct endpoints against the offer AS MATERIALIZED
      // (toCreateOfferParams copies the order verbatim) — mirrors
      // `_bindTermsToOffer` / the direct signer's mapping.
      const isERC20 = Number(o.assetType) === ASSET_TYPE_ERC20;
      const isLender = Number(o.offerType) === OFFER_TYPE_LENDER;
      const roleAmount = isERC20
        ? isLender
          ? BigInt(o.amountMax)
          : BigInt(o.amount)
        : BigInt(o.amount);
      // The typed rate, or on a rate-linked order the rate the confirm showed.
      const rateFields = rateFieldsOf(o);
      const roleRate = await rateToSign({
        fields: rateFields,
        reviewedBps: input.reviewed.interestRateBps,
        readLive: () => readFillRate(publicClient, diamondAddr, rateFields, signedTermAtFill),
      });

      const lendingAsset = o.lendingAsset as Address;
      const collateralAsset = o.collateralAsset as Address;


      // #4475 — the borrower taker's bound on the opening stamp, as on the
      // direct accept: the figures the confirm showed, refused if they have
      // moved against the taker since. A lender taker binds none (the
      // borrower's signed order carries its own bound).
      const stampBound = await stampBoundToSign({
        binds: acceptorBindsStamp({
          offerType: Number(o.offerType),
          collateralAssetType: Number(o.collateralAssetType),
          collateralAsset,
        }),
        reviewed: input.reviewed.openingStamp,
        collateralIlliquidNow: collateralIlliquid,
        readLive: () => readOpeningStamp(publicClient, diamondAddr, collateralAsset, lendingAsset),
      });

      // Same live ceiling re-check on the signed-fill path (Codex #1700 r3 F2
      // names both): this submit closure carries its own click-time snapshot.
      await assertAcceptorCeilingLive({
        publicClient,
        diamondAddress: diamondAddr,
        lendingAsset,
        // NOT `roleAmount` (Codex #1700 r5): a directly fillable single-value
        // lender order may encode the supported `amountMax == "0"` sentinel,
        // making `roleAmount` zero — `signedOfferCeiling` and
        // `LibSignedOffer.toCreateOfferParams` both normalize that to
        // `o.amount`. Quoting zero principal would have made this check
        // silently ineffective on the exact signed-fill race it was added for,
        // and it is the value `SignedFillConfirm` already passes as
        // `principal`, so the card and the preflight now agree.
        amount: signedOfferCeiling(o),
        // A signed order carries durationDays as a STRING, unlike the direct
        // path's bigint — the surrounding code uses BigInt(o.amount) for the
        // same reason.
        durationDays: signedTermAtFill,
        full: fullTariff.acceptorFull,
        allowDowngrade: fullTariff.acceptorAllowFullDowngrade,
        maxCStar: fullTariff.acceptorMaxCStar,
        queryClient,
        chainId: walletChain.chainId,
      });

      const terms: AcceptTerms = {
        acceptor: address,
        offerCreator: o.signer as Address,
        // Signed-offer fills bind the ORDER HASH (no offerId existed at
        // sign time) — SignedOfferFacet passes it to verifyAndBindAccept.
        offerKey: orderHash,
        offerType: Number(o.offerType),
        lendingAsset,
        collateralAsset,
        amount: roleAmount,
        collateralAmount: BigInt(o.collateralAmount),
        interestRateBps: roleRate,
        durationDays: signedTermAtFill,
        tokenId: BigInt(o.tokenId),
        collateralTokenId: BigInt(o.collateralTokenId),
        quantity: BigInt(o.quantity),
        collateralQuantity: BigInt(o.collateralQuantity),
        assetType: Number(o.assetType),
        collateralAssetType: Number(o.collateralAssetType),
        prepayAsset: o.prepayAsset as Address,
        useFullTermInterest: o.useFullTermInterest,
        allowsPartialRepay: o.allowsPartialRepay,
        allowsPrepayListing: o.allowsPrepayListing,
        allowsParallelSale: o.allowsParallelSale,
        refinanceTargetLoanId: BigInt(o.refinanceTargetLoanId),
        // A just-materialized offer can carry no sale/offset link.
        linkedLoanId: 0n,
        parallelSaleOrderHash: ZERO_HASH,
        periodicInterestCadence: Number(o.periodicInterestCadence),
        riskAndTermsConsent: input.consent,
        // #2728 — only the legs the confirm showed as illiquid (none: it
        // has no surface for that disclosure, and an illiquid pair was
        // refused above).
        ...illiquidAcknowledgements(input.reviewed.illiquidLegs, lendingAsset, collateralAsset),
        nonce: randomNonce(),
        deadline: txValidUntil(chainNow),
        riskTermsHash,
        // #1355 — the taker's Full VPFI tariff opt-in (absent ⇒ non-Full).
        ...fullTariff,
        integrator: NO_INTEGRATOR,
        // #3713 — not asked on this screen yet: a rate outside the band is
        // refused by name and the review shows why.
        rateFarFromAverageAcknowledged: false,
        ...stampBound,
        dueBy: BigInt(o.dueBy ?? '0'),
        settingsVersion: await shownSettingsVersion({
          reader: publicClient as unknown as SettingsReader,
          diamond: diamondAddr,
          chainId: walletChain.chainId,
          account: address,
        }),
      };

      // #2725 — the confirm showed every term this signs.
      if (reviewedMismatches(input.reviewed, terms).length > 0) {
        throw new Error(copy.match.termsChanged);
      }

      // #2726 — the token screen, as on the direct accept. The signed-offer
      // routes admit any ERC-20 pair, so this is what stops a fill against a
      // token the screen blocks.
      await assertTokenScreenLive({
        chainId: walletChain.chainId,
        targets: screenTargets(terms),
        reviewed: input.screen,
        queryClient,
      });

      // #3379 B3 part 2c-2 — the accept is proven to the acceptor's OWN
      // vault: an `Accept` commitment in the vault's domain, signed against
      // the vault the Diamond records or the address the accept creates it at.
      const signature = await signAcceptCommitment(
        flow,
        walletClient,
        address,
        terms,
        walletChain.chainId,
        await creatorVaultAddress(publicClient, diamondAddr, address),
      );

      return { payload: { terms, signature }, orderHash };
    },
    [address, walletChain, walletClient, publicClient, queryClient],
  );

  return { sign };
}

/** #1355 — normalize a caller's Full-tariff opt-in into the three
 *  signed terms fields. A Full opt-in with a zero `maxCStar` ceiling
 *  fails HERE (mirroring the contract's `FullTariffMaxCStarRequired`)
 *  so a malformed control can never reach the wallet prompt, and a
 *  non-Full choice signs hard zeros — never a leftover ceiling. */

/** Live re-check of the ACCEPTOR's own `maxCStar` ceiling, immediately before
 *  signing (Codex #1700 r3 F2).
 *
 *  The card marks an overtaken ceiling blocked, but that mark travels through
 *  parent state and a submission already in flight carries the object it
 *  captured at click time. So a quote that crosses while the live preflights
 *  are still awaiting reaches the signer with `blocked: false`, and the wallet
 *  is prompted for a tariff the contract will refuse — the exact outcome the
 *  card exists to prevent. A captured flag cannot see a later change; only a
 *  fresh read can.
 *
 *  THE RULE THIS FILE ALREADY FOLLOWED, which my first version broke. Audited
 *  every input these two callbacks let decide a signature (#1700, after three
 *  rounds of the same class of finding):
 *
 *    - the canonical offer `o` — LIVE `getOffer` at submit, precisely so the
 *      signed terms match stored state field-for-field;
 *    - the clock — LIVE `block.timestamp`, never the device's;
 *    - sanctions, pause, balance, illiquidity, the creator's ceiling — all
 *      LIVE re-reads at submit;
 *    - `input.consent` — a snapshot, CORRECTLY: it is the user's own act, and
 *      the signature is what it acknowledges;
 *    - `input.expected` — a snapshot, CORRECTLY: it is the reviewed side of a
 *      comparison against the live read, never the authority.
 *
 *  So: a snapshot may be the REVIEWED side of a comparison, never the
 *  AUTHORITY for a gate. `fullTariff.blocked` arrived as a snapshot and was
 *  trusted as authority — the single exception in the file, and the reason
 *  three consecutive rounds found the same shape of hole in it. Anything added
 *  here later should be classified against that rule before it is wired in.
 *
 *  Deliberately mirrors the CREATOR-side preflight above (#1412 r4) rather
 *  than inventing a second shape: same quote call, same fail-OPEN posture on
 *  transport or missing-selector failures (the contract enforces regardless;
 *  this only saves the taker a wasted signature), same throw-to-abort.
 *
 *  Gated on `!allowDowngrade`, matching both the contract and the checkbox:
 *  with the downgrade permitted, `resolveAndCharge` opens the loan without
 *  Full instead of reverting, and `downgradeHelpAllow` promises exactly that.
 *  Refusing there would break a promise the user relied on. */
export async function assertAcceptorCeilingLive(args: {
  publicClient: NonNullable<ReturnType<typeof usePublicClient>>;
  diamondAddress: Address;
  lendingAsset: Address;
  amount: bigint;
  durationDays: bigint;
  full: boolean;
  allowDowngrade: boolean;
  maxCStar: bigint;
  queryClient: QueryClient;
  chainId: number;
}): Promise<void> {
  if (!args.full || args.allowDowngrade || args.maxCStar <= 0n) return;
  try {
    const [enabled] = (await args.publicClient.readContract({
      address: args.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getFeeEntitlementConfig',
    })) as readonly [boolean, bigint, bigint];
    // Switched off MID-SUBMIT is doomed for a strict Full, not benign
    // (Codex #1700 r5): `resolveAndCharge` reverts `FeeEntitlementDisabled`,
    // and the click-time snapshot still says blocked:false, so returning here
    // let the wallet be prompted for an accept that cannot succeed — the very
    // in-flight change this helper exists to catch. Only a
    // downgrade-authorized submission may continue, and those never reach
    // here (gated above).
    if (!enabled) {
      // Publish it before throwing (Codex #1700 r7), symmetric with the
      // over-ceiling branch below: otherwise the card keeps showing Full as
      // available for up to its 30s poll while the banner says it is not, and
      // every retry hits the same invisible live condition.
      args.queryClient.setQueryData(
        ['feeEntitlementConfig', args.chainId],
        (prev: unknown) =>
          prev && typeof prev === 'object'
            ? { ...(prev as object), enabled: false }
            : prev,
      );
      throw new Error(copy.tariff.fullUnavailableNow);
    }
    const [cStar, numeraireOk] = (await args.publicClient.readContract({
      address: args.diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'quoteCStar',
      args: [args.lendingAsset, args.amount, args.durationDays],
    })) as readonly [bigint, boolean];
    // Likewise unpriceable mid-submit: `resolveAndCharge` treats
    // `!numeraireOk` as a failed Full opt-in, so a strict Full is doomed and
    // must abort rather than proceed on a stale snapshot (Codex #1700 r5).
    if (!numeraireOk) {
      args.queryClient.setQueryData(
        [
          'cStarQuote',
          args.chainId,
          args.lendingAsset.toLowerCase(),
          args.amount.toString(),
          Number(args.durationDays),
        ],
        { cStar, numeraireOk: false },
      );
      throw new Error(copy.tariff.fullUnavailableNow);
    }
    if (cStar > args.maxCStar) {
      // Publish the fresh quote BEFORE throwing (Codex #1700 r5). When this
      // read is the first to see the crossing, the card still holds the older
      // below-ceiling quote — so it renders no raise action, the error tells
      // the user to raise a ceiling on a control that offers nothing, and
      // retries keep failing until the 30s refetch catches up. Seeding the
      // same query key `useCStarQuote` reads makes the recovery available in
      // the same tick as the refusal.
      args.queryClient.setQueryData(
        [
          'cStarQuote',
          args.chainId,
          args.lendingAsset.toLowerCase(),
          args.amount.toString(),
          Number(args.durationDays),
        ],
        { cStar, numeraireOk },
      );
      throw new Error(copy.tariff.ceilingOvertakenSubmit);
    }
  } catch (e) {
    if (
      e instanceof Error &&
      (e.message === copy.tariff.ceilingOvertakenSubmit ||
        e.message === copy.tariff.fullUnavailableNow)
    ) {
      throw e;
    }
    // Transport / selector-shaped failure — proceed; enforced on-chain.
  }
}

/** Re-check for the FINAL WRITE (Codex #1700 r7 F1).
 *
 *  `useAcceptTerms` checks the ceiling before signing, but the approval /
 *  Permit2 step happens AFTER that signature — so the quote can cross in the
 *  window between them, and every final-send path would otherwise submit a
 *  transaction that reverts `FeeEntitlementTariffAboveAuth` and burns the
 *  gas. The same rule as everywhere else on this path: re-read at the moment
 *  of the write, never trust what was true at the previous step. */
export function useAcceptorCeilingRecheck() {
  const { walletChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();
  return useCallback(
    async (args: {
      lendingAsset: Address;
      amount: bigint;
      durationDays: bigint;
      fullTariff: {
        full: boolean;
        maxCStar: bigint;
        allowDowngrade: boolean;
      };
    }) => {
      if (!publicClient || !walletChain) return;
      await assertAcceptorCeilingLive({
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        lendingAsset: args.lendingAsset,
        amount: args.amount,
        durationDays: args.durationDays,
        full: args.fullTariff.full,
        allowDowngrade: args.fullTariff.allowDowngrade,
        maxCStar: args.fullTariff.maxCStar,
        queryClient,
        chainId: walletChain.chainId,
      });
    },
    [publicClient, walletChain, queryClient],
  );
}

function resolveFullTariffInput(
  fullTariff:
    | {
        full: boolean;
        maxCStar: bigint;
        allowDowngrade: boolean;
        blocked?: boolean;
        blockedReason?: 'unavailable' | 'ceiling';
      }
    | undefined,
): Pick<
  AcceptTerms,
  'acceptorFull' | 'acceptorMaxCStar' | 'acceptorAllowFullDowngrade'
> {
  if (!fullTariff?.full) {
    return {
      acceptorFull: false,
      acceptorMaxCStar: 0n,
      acceptorAllowFullDowngrade: false,
    };
  }
  // Codex #1412 r5 — an engaged-but-BLOCKED Full (kill-switch off,
  // quote/liquidity unavailable) refuses to sign: the user's "Full or
  // reject" intent may only become a non-Full accept via their own
  // explicit untick, never via a silent drop.
  if (fullTariff.blocked) {
    // The message has to match the CAUSE (#1694). An overtaken ceiling is
    // user-fixable and the card says so; throwing "Full isn't available for
    // this loan" there would contradict the notice the user is looking at.
    throw new Error(
      fullTariff.blockedReason === 'ceiling'
        ? copy.tariff.ceilingOvertakenSubmit
        : copy.tariff.fullUnavailableNow,
    );
  }
  if (fullTariff.maxCStar <= 0n) {
    throw new Error(copy.tariff.maxCStarRequired);
  }
  return {
    acceptorFull: true,
    acceptorMaxCStar: fullTariff.maxCStar,
    acceptorAllowFullDowngrade: fullTariff.allowDowngrade,
  };
}

/** #3379 B3 part 2c-2 — the acceptor's signature of its `Accept`
 *  commitment to `terms`, in the domain of its vault `vault`. */
async function signAcceptCommitment(
  flow: ReadGeneration,
  walletClient: WalletClient,
  account: Address,
  terms: AcceptTerms,
  chainId: number,
  vault: Address,
): Promise<Hex> {
  await runStepCheck(flow);
  assertFiguresReadThroughWallet(walletClient, flow);
  return (await walletClient.signTypedData({
    account,
    ...acceptTypedData(terms as unknown as AcceptTermsLike, chainId, vault),
  } as never)) as Hex;
}

export function randomNonce(): bigint {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let n = 0n;
  for (const b of bytes) n = (n << 8n) | BigInt(b);
  return n;
}

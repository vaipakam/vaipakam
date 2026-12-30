/**
 * Lender early exit — sell the lender position into an existing open
 * lending ("buy") offer via EarlyWithdrawalDirectFacet.sellLoanViaBuyOffer
 * (that route moved out of EarlyWithdrawalFacet in #1780; the call surface
 * is unchanged — the app still targets the one Diamond address, and the
 * merged DIAMOND_ABI_VIEM spans both facets).
 *
 * Economics (mirrors the facet): the buyer's already-vaulted
 * principal funds the payout; the seller receives
 * `principal − rateShortfall` straight to their wallet in the same
 * transaction, and the interest they earned becomes their claim on the
 * loan (#1209), paid later from the borrower's interest. The seller pre-approves
 * NOTHING and claims nothing afterwards. The borrower's loan terms
 * (rate, maturity) are untouched — only the lender side migrates.
 *
 * Candidate discovery: ordinary open Lender offers from the indexer,
 * filtered client-side to the facet's admission rules by
 * `instantSellCandidatesOf` (#1849), which the PAGE runs once and hands
 * to both this tool and the exit chooser (single-value,
 * unfilled, asset-quadruple continuity, duration within the loan's
 * remaining term, collateral demand within the pledged collateral,
 * amount covering the principal, cost ≤ principal). CRITICAL: a
 * consumed buy offer can still read as "active" in the indexer (it
 * trails the chain, and a Diamond from before #2527 emits no
 * OfferAccepted on a direct sale), so submit ALWAYS re-verifies the
 * offer live (`getOfferDetails.accepted === false`) plus term
 * equality with what was reviewed.
 *
 * Bound to the reviewed figures (#3412): opening the review reads the chain's
 * own quote of the two seller figures for this buyer's rate
 * (`RiskPreviewFacet.quoteSellerBounds`, the computation a listing records),
 * the review states them, and the sale is sent with exactly those figures. The
 * chain refuses it (`SaleNetBelowReviewed` / `SaleHeldAboveReviewed`) rather
 * than settle it if, when it runs, the seller would net less or more money set
 * aside for the lender would move with the position. No readable quote, no
 * review.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient, useWalletClient } from 'wagmi';
import { encodeFunctionData } from 'viem';
import { copy } from '../content/copy';
import { SharedTopUpCoverNote } from './SharedTopUpCard';
import { captureTxError } from '../lib/errors';
import { useActiveChain } from '../chain/useActiveChain';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../contracts/diamond';
import { loanFeeStep } from '../data/networkFeeConfirm';
import { PREVIEW_VALID_UNTIL, readTxValidUntil } from '../contracts/txDeadline';
import {
  readSellerBoundsQuote,
  type SellerBoundsQuote,
} from '../data/sellerBoundsQuote';
import { reviewedBoundsMoved } from '../data/saleListingPlan';
import {
  assertAssetNotPausedLive,
  assertPositionNftHeldLive,
} from '../contracts/preflights';
import {
  BASIS_POINTS,
  LOAN_STATUS_ACTIVE,
  SECONDS_PER_YEAR,
  loanEndTimeOf,
  readLoanLive,
  sellerEconomics,
  type LoanLive,
} from '../contracts/loanLive';
import { assertRecipientNotBarredLive } from '../data/sanctions';
import type { IndexedLoan, IndexedOffer } from '../data/indexer';
import {
  formatBpsAsPercent,
  formatDurationDays,
  formatTokenAmount,
  formatTokenAmountExact,
} from '../lib/format';
import { ConfirmReceipt } from './ConfirmReceipt';
import { SimulationPreview } from './SimulationPreview';
import type { TxSimInput } from '../contracts/useTxSimulation';

import type { TokenMeta } from '../contracts/erc20';
import { offerTermNow } from '../lib/dueBy';
import { beginFlow } from '../chainOnly/walletReads';


export function EarlyExitFlow({
  row,
  live,
  candidates,
  principalMeta,
  confirmOpen,
  onOpenConfirm,
  onCloseConfirm,
  onSold,
  busy,
  setBusy,
}: {
  row: IndexedLoan;
  live: LoanLive;
  /** #1849 — the compatible buy offers, derived ONCE by the page with
   *  `instantSellCandidatesOf` from the same live read as `live`, and
   *  handed to both this tool and the exit chooser so the two cannot
   *  disagree. undefined = the offer read is in flight; null = no list
   *  can be stated (offer read failed, or the seller window is
   *  unreadable); `[]` = the market has none. */
  candidates: IndexedOffer[] | null | undefined;
  principalMeta: TokenMeta;
  /** Page-wide single-confirm-surface slot (see PositionDetails). */
  confirmOpen: boolean;
  onOpenConfirm: () => void;
  onCloseConfirm: () => void;
  /** The position left this wallet — the PAGE latches (soldThisSession)
   *  and carries the outcome banner, so a remount of this component
   *  (mode toggle, gate flicker) can't resurrect the stale-indexer
   *  picker inside the ownership-refresh window. */
  onSold: () => void;
  /** SHARED lender-block write lock (also held by the sale-listing
   *  card) — two exit writes must never be in flight together. */
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();

  const [error, setError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // The chain's quote of the two seller figures, read when the review opens
  // and sent with the sale (#3412). Null = no review is bound to a quote.
  const [reviewed, setReviewed] = useState<SellerBoundsQuote | null>(null);
  const [quoting, setQuoting] = useState(false);

  // Every seller figure prices at the SNAPSHOT's block. Since #1801 r9 that is
  // not something this component arranges — `sellerEconomics` reads
  // `live.readAtTimestamp` itself and takes no clock argument, so a caller
  // cannot pair the loan with a different one. Offer expiry and the
  // remaining term are judged on the chain clock where the candidate list
  // is derived (`instantSellCandidatesOf`), not here.
  // ...and when the interest ledger could not be read, there is no seller quote
  // to show. `sellerEconomics` throws rather than substituting a number, so the
  // surface has to say so instead of rendering a wrong one — an unavailable
  // quote is recoverable, a silently understated one funds a sale the contract
  // then rejects.
  const quoteUnavailable = live.sellerClaimOnSale === undefined;

  const selected =
    candidates?.find((o) => o.offerId === selectedId) ?? null;
  const selectedEcon =
    selected && !quoteUnavailable
      ? sellerEconomics(live, BigInt(selected.interestRateBps))
      : null;

  const sym = principalMeta.symbol;
  const dec = principalMeta.decimals;
  const toSellerStr =
    selectedEcon !== null
      ? `${formatTokenAmountExact(selectedEcon.toSeller, dec)} ${sym}`
      : null;

  // The reviewed payout drifts as interest accrues (and as the live
  // loan refreshes) — a stale open review must not stay confirmed.
  // Closing silently reads as a glitch, so a visible notice explains
  // it until the user re-opens the review.
  const [driftNotice, setDriftNotice] = useState(false);
  useEffect(() => {
    if (selectedId !== null) {
      // The effect's job is `onCloseConfirm()` — a write to the PAGE's
      // confirm slot, which is external to this component. The setState
      // only records why, so the close reads as an explanation rather
      // than a glitch. Neither is derivable: the trigger is the live loan
      // refetching, not a prop this render can compare against.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (confirmOpen) setDriftNotice(true);
      onCloseConfirm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toSellerStr]);

  // #1028 item 2 (round 1) — the instant-exit sale is exactly the
  // preview's best case: both args exist pre-sign, no artefacts, and
  // a stale or consumed buy offer shows up as a would-fail heads-up
  // before the wallet prompt.
  const simTx = useMemo((): TxSimInput | null => {
    if (!walletChain || !selected || !reviewed) return null;
    return {
      to: walletChain.diamondAddress,
      data: encodeFunctionData({
        abi: DIAMOND_ABI_VIEM,
        functionName: 'sellLoanViaBuyOffer',
        // An advisory dry run, never sent: the reviewed bounds the send
        // carries; the deadline is the send's own, read from chain time at
        // submit.
        args: [
          BigInt(row.loanId),
          BigInt(selected.offerId),
          reviewed.minSellerNet,
          reviewed.maxHeld,
          PREVIEW_VALID_UNTIL,
        ],
      }),
      value: 0n,
    };
  }, [walletChain, selected, reviewed, row.loanId]);

  function choose(offerId: number) {
    setSelectedId(offerId);
    setReviewed(null);
    setDriftNotice(false);
    onCloseConfirm(); // a different candidate = a different review
  }

  /** Opens the review bound to the chain's quote of the seller figures for
   *  this buyer's rate, taken for a sale confirmed within the transaction
   *  deadline's window (`listingSeconds` 0 plus the quote's confirmation
   *  allowance, clamped at the due date). */
  async function openReview() {
    if (!walletChain || !publicClient || !selected) return;
    setQuoting(true);
    setError(null);
    try {
      const q = await readSellerBoundsQuote(publicClient, walletChain.diamondAddress, {
        loanId: row.loanId,
        saleRateBps: BigInt(selected.interestRateBps),
        listingSeconds: 0n,
        maturity: loanEndTimeOf(live),
      });
      setReviewed(q);
      setDriftNotice(false);
      onOpenConfirm();
    } catch {
      setReviewed(null);
      setError(copy.earlyExit.floorUnavailable);
    } finally {
      setQuoting(false);
    }
  }

  async function submit() {
    const flow = beginFlow();
    if (
      !address ||
      !walletChain ||
      !walletClient ||
      !publicClient ||
      !selected ||
      !reviewed
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      // Tier-1 — the seller receives funds; re-screen live.
      await assertRecipientNotBarredLive(
        publicClient,
        walletChain.diamondAddress,
        address,
      );
      // One live batch: seller still holds the lender NFT, the loan
      // itself, chain time, the buy offer's LIVE record (a consumed
      // offer can still read "active" in the indexer — see the header),
      // and both legs' pause state.
      const [, liveLoan, latestBlock, liveOffer] = await Promise.all([
        assertPositionNftHeldLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          tokenId: row.lenderTokenId,
          expectedOwner: address,
        }),
        readLoanLive(publicClient, walletChain.diamondAddress, row.loanId),
        publicClient.getBlock({ blockTag: 'latest' }),
        publicClient.readContract({
          address: walletChain.diamondAddress,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getOfferDetails',
          args: [BigInt(selected.offerId)],
        }) as Promise<{
          creator: string;
          accepted: boolean;
          offerType: number;
          amount: bigint;
          amountMax: bigint;
          amountFilled: bigint;
          interestRateBps: number;
          durationDays: bigint;
          lendingAsset: string;
          collateralAsset: string;
          collateralAmount: bigint;
          prepayAsset: string;
          expiresAt: bigint;
          dueBy: bigint;
        }>,
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: row.lendingAsset as `0x${string}`,
        }),
        assertAssetNotPausedLive({
          publicClient,
          diamondAddress: walletChain.diamondAddress,
          asset: row.collateralAsset as `0x${string}`,
        }),
      ]);
      if (liveLoan.status !== LOAN_STATUS_ACTIVE) {
        setError(copy.errors.loanAlreadySettled);
        return;
      }
      // The reviewed row came from the indexer; offers are mutable
      // and a consumed one lingers as "active" — every term the user
      // reviewed must still hold on-chain, else re-review.
      const liveEffMax =
        liveOffer.amountMax === 0n ? liveOffer.amount : liveOffer.amountMax;
      if (
        liveOffer.accepted ||
        liveOffer.creator.toLowerCase() !== selected.creator.toLowerCase() ||
        Number(liveOffer.offerType) !== 0 ||
        liveOffer.amount !== BigInt(selected.amount) ||
        liveEffMax !== liveOffer.amount ||
        liveOffer.amountFilled !== 0n ||
        Number(liveOffer.interestRateBps) !== selected.interestRateBps ||
        offerTermNow(liveOffer) !== offerTermNow(selected) ||
        // Collateral demand is mutable (setOfferCollateral) — a
        // post-review bump past the pledge reverts InvalidSaleOffer.
        liveOffer.collateralAmount !== BigInt(selected.collateralAmount) ||
        liveOffer.collateralAmount > liveLoan.collateralAmount ||
        // #1923 — the amount must equal the LIVE principal exactly (the offer
        // is consumed whole; an over-funded one now reverts, not refunds).
        liveOffer.amount !== liveLoan.principal ||
        (liveOffer.expiresAt !== 0n && liveOffer.expiresAt <= latestBlock.timestamp)
      ) {
        throw new Error(copy.match.termsChanged);
      }
      // #1923 — the coverage bound moves with chain time, so re-check it live
      // (the picker judged it against a ≤60s-old clock): the loan must not be
      // past maturity, and the offer's authored duration must still cover the
      // remaining exposure. Seconds-precise, off the effective maturity.
      {
        const liveRemainingSecs =
          loanEndTimeOf(liveLoan) - liveLoan.readAtTimestamp;
        if (
          liveRemainingSecs <= 0n ||
          BigInt(offerTermNow(liveOffer, liveLoan.readAtTimestamp)) * 86_400n < liveRemainingSecs
        ) {
          throw new Error(copy.match.termsChanged);
        }
      }
      // Recompute the payout with LIVE state + chain time. The
      // reviewed "~" figure shrinks as time elapses — allow up to two
      // days of drift (same pad convention as the repay paths); more
      // means something material moved (partial repay, rate change).
      // Priced at the SNAPSHOT's block (#1801 r8) — `liveLoan`'s own read time,
      // not a separately fetched latest block, so the loan, the window and the
      // clock all describe one state.
      const liveEcon = sellerEconomics(liveLoan, BigInt(liveOffer.interestRateBps));
      if (liveEcon.cost > liveLoan.principal) {
        throw new Error(copy.match.termsChanged);
      }
      const reviewedToSeller = selectedEcon?.toSeller ?? 0n;
      const twoDaysInterest =
        (liveLoan.principal * liveLoan.interestRateBps * 2n * 86_400n) /
        (SECONDS_PER_YEAR * BASIS_POINTS);
      if (liveEcon.toSeller + twoDaysInterest < reviewedToSeller) {
        throw new Error(copy.match.termsChanged);
      }
      // The transaction deadline (#3412), read from chain time at the send:
      // a sale that waits in a queue past it is refused, never filled late.
      const validUntil = await readTxValidUntil(publicClient);
      await write(flow, 'sellLoanViaBuyOffer', [
        BigInt(row.loanId),
        BigInt(selected.offerId),
        reviewed.minSellerNet,
        reviewed.maxHeld,
        validUntil,
      ], { loanStep: loanFeeStep(row) });
      onSold();
      setSelectedId(null);
      onCloseConfirm();
      void queryClient.invalidateQueries({ queryKey: ['positionOwners'] });
      void queryClient.invalidateQueries({ queryKey: ['loan'] });
      void queryClient.invalidateQueries({ queryKey: ['loanLive'] });
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
    } catch (err) {
      // The reviewed figures no longer hold (the loan moved, the deadline
      // passed, or the sale mined reverted): close the review so the next one
      // reads a fresh quote instead of resending these.
      if (reviewedBoundsMoved(err)) {
        setReviewed(null);
        onCloseConfirm();
      }
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  const walletReady =
    onSupportedChain && Boolean(walletClient) && Boolean(publicClient);

  // The selected offer stays VISIBLE even when fresh candidates push
  // it past the display cap — an open review must never belong to a
  // row the user can't see (they'd confirm a hidden, worse-paying
  // offer believing it's one of the shown ones).
  const shown = candidates ? candidates.slice(0, 5) : [];
  if (selected && !shown.some((o) => o.offerId === selected.offerId)) {
    shown.push(selected);
  }

  return (
    <section className="card">
      <h3>{copy.earlyExit.title}</h3>
      <p className="muted">{copy.earlyExit.blurb}</p>
      <SharedTopUpCoverNote loanId={row.loanId} />

      {candidates === undefined ? (
        // Loading and genuinely-empty must never look the same.
        <p className="muted">{copy.earlyExit.loadingOffers}</p>
      ) : candidates === null ? (
        <p className="muted">{copy.earlyExit.unavailable}</p>
      ) : candidates.length === 0 ? (
        <p className="muted">{copy.earlyExit.none}</p>
      ) : (
        <div>
          <p className="muted" style={{ marginBottom: 8 }}>
            {copy.earlyExit.pickerLead}
          </p>
          <div className="stack" style={{ gap: 8 }}>
            {shown.map((o) => {
              const econ = sellerEconomics(live, BigInt(o.interestRateBps));
              const isSelected = o.offerId === selectedId;
              return (
                <button
                  key={o.offerId}
                  type="button"
                  className={`btn ${isSelected ? 'btn-primary' : 'btn-secondary'}`}
                  style={{ justifyContent: 'space-between', width: '100%' }}
                  disabled={busy}
                  onClick={() => choose(o.offerId)}
                >
                  <span>
                    {copy.earlyExit.offerRowLine(
                      o.offerId,
                      formatBpsAsPercent(o.interestRateBps),
                      formatDurationDays(offerTermNow(o)),
                    )}
                  </span>
                  <span>
                    {copy.earlyExit.rowReceive(
                      `${formatTokenAmount(econ.toSeller, dec)} ${sym}`,
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          {candidates.length > 5 ? (
            // Never a silent cap — the hidden ones pay less (sorted),
            // but their existence is stated.
            <p className="muted" style={{ marginTop: 8 }}>
              {copy.earlyExit.moreOffers(candidates.length - 5)}
            </p>
          ) : null}

          {/* Rendered OUTSIDE the selected-guard: the one case where
              the review vanishes entirely (the chosen offer dropped
              out of the book) is exactly when the explanation matters
              most. */}
          {driftNotice ? (
            <div className="banner banner-info" role="status" style={{ marginTop: 12 }}>
              <span className="banner-body">{copy.earlyExit.figureMoved}</span>
            </div>
          ) : null}

          {selected && selectedEcon && toSellerStr ? (
            <div style={{ marginTop: 12 }}>
              {selectedEcon.shortfallBinding ? (
                <div className="banner banner-warn" role="alert" style={{ marginBottom: 12 }}>
                  <span className="banner-body">{copy.earlyExit.shortfallWarn}</span>
                </div>
              ) : null}
              {!confirmOpen ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={busy || quoting || !walletReady}
                  onClick={() => void openReview()}
                >
                  {quoting ? copy.earlyExit.floorLoading : copy.earlyExit.action}
                </button>
              ) : reviewed ? (
                <ConfirmReceipt
                  busy={busy}
                  confirmLabel={copy.earlyExit.confirm}
                  onBack={onCloseConfirm}
                  onConfirm={() => void submit()}
                  disabled={!walletReady}
                  data={{
                    // Names the exact offer — an open review must
                    // never be ambiguous about which row it binds.
                    youReceive: `${copy.earlyExit.receiptYouReceive(
                      toSellerStr,
                      selected.offerId,
                      formatBpsAsPercent(selected.interestRateBps),
                    )} ${copy.earlyExit.receiptFloor(
                      formatTokenAmountExact(reviewed.minSellerNet, dec),
                      sym,
                    )} ${copy.sellerClaims.saleNote(
                      `${formatTokenAmountExact(selectedEcon.claim, dec)} ${sym}`,
                    )}${
                      live.heldInterestOnSale
                        ? ` ${copy.sellerClaims.heldInterestNote(`${formatTokenAmountExact(live.heldInterestOnSale, dec)} ${sym}`)}`
                        : ''
                    }`,
                    youLock: copy.earlyExit.receiptLockNothing,
                    youMayOwe: copy.earlyExit.receiptOweNothing,
                    youCanLose:
                      reviewed.maxHeld > 0n
                        ? `${copy.earlyExit.receiptCanLose} ${copy.earlyExit.receiptHeld(
                            formatTokenAmountExact(reviewed.maxHeld, dec),
                            sym,
                          )}`
                        : copy.earlyExit.receiptCanLose,
                    fees: copy.earlyExit.receiptFees,
                    whenThisEnds: copy.earlyExit.receiptEnds,
                  }}
                >
                  <SimulationPreview tx={simTx} />
                </ConfirmReceipt>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginTop: 12 }}>
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}

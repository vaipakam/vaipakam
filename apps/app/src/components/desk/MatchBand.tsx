/**
 * Crossable-band previewMatch strip (#1131 slice B) — rendered at the
 * ladder's mid row when the book is crossed AND the contract itself
 * says the top-of-book pair is matchable.
 *
 * Honesty rules (ProRateTerminalDesign §5.2 — the core rule of this
 * surface):
 *  - bid >= ask alone is NOT matchable: range offers' amount/collateral
 *    constraints can still fail, so the band renders ONLY when
 *    `previewMatch(lenderOfferId, borrowerOfferId)` returns
 *    `errorCode == 0` (Ok). Any non-Ok code → NO band, no explanation
 *    strip — a crossed-but-unmatchable book is a normal resting state.
 *  - The governance kill switch gates it: `getPartialFillEnabled()` is
 *    the runtime gate on `matchOffers`, so switch unknown or OFF →
 *    nothing (fail closed for an advisory surface).
 *  - The risk-access gate gates it too (Codex #1145 round-5):
 *    `previewMatchRiskBlock` must read 0 — `_executeMatch` asserts the
 *    creators' risk access on gated deployments, so an Ok previewMatch
 *    alone could still render a band the contract would refuse.
 *
 * Execution is PERMISSIONLESS — `matchOffers(lenderOfferId,
 * borrowerOfferId)`; `msg.sender` earns the matcher slice of the
 * opening fee: the matcher rate (`getLifMatcherFeeBps`, default 20%) of the
 * fee the borrower is CHARGED, after the borrower's discount and any
 * invitation reduction (#4226). It is paid only to a sender who is neither
 * the loan's lender nor its borrower and is not flagged, and the
 * `MatcherSliceSettled` event states what was paid. The write goes through the desk's shared `useDiamondWrite` +
 * `captureTxError` pattern (same as the Open orders panel's cancel).
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { Zap } from 'lucide-react';
import { copy } from '../../content/copy';
import { useActiveChain } from '../../chain/useActiveChain';
import { DIAMOND_ABI_VIEM, useDiamondWrite } from '../../contracts/diamond';
import { usePartialFillEnabled } from '../../data/protocol';
import { captureTxError } from '../../lib/errors';
import { flowDisabled } from '../../lib/killSwitch';
import { formatBpsAsPercent, formatTokenAmount } from '../../lib/format';
import {
  readMatchPreviewLive,
  readMatchRiskBlockLive,
  topOfBookMatchPair,
  usePreviewMatch,
  usePreviewMatchRiskBlock,
  type DeskLadder,
} from '../../data/desk';
import { withApprovals, type ApprovalFlow } from '../../contracts/approvalFlow';
import { checkOpeningStep } from '../../contracts/openingChecks';
import { openingHoldText } from '../../contracts/openingRule';

const text = copy.desk.match;

export function MatchBand({
  ladder,
  decimals,
  symbol,
}: {
  ladder: DeskLadder;
  decimals: number | undefined;
  symbol: string | undefined;
}) {
  const { address, walletChain, onSupportedChain, readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const partialFill = usePartialFillEnabled();

  // Top-of-book pair (on-chain offers only — matchOffers can't cross a
  // signed row; see topOfBookMatchPair). Null when not crossed.
  const pair = topOfBookMatchPair(ladder);
  // The preview hook self-disables on a null pair; keying on the ids
  // means a book change (new top of book) re-runs it automatically.
  const preview = usePreviewMatch(pair);
  // Risk-access gate mirror (Codex #1145 round-5 P2): previewMatch Ok
  // alone is NOT sufficient on risk-gated deployments —
  // `OfferMatchFacet._executeMatch` also runs
  // `_assertMatchCreatorsRiskAccess(lenderOfferId, borrowerOfferId)`
  // (OfferMatchFacet.sol:930), whose non-reverting mirror is
  // `RiskPreviewFacet.previewMatchRiskBlock` (RiskPreviewFacet.sol:220).
  // Anything but 0 means the write would revert; see the hook for the
  // missing-selector (fail-open) vs transport-failure (fail-closed)
  // postures.
  const riskBlock = usePreviewMatchRiskBlock(pair);

  const [busy, setBusy] = useState(false);
  // Executed / failed state is KEYED to the pair it happened on (Codex
  // #1145 round-1 P2 #3): the component lives across book refetches, so
  // plain booleans would leak the previous pair's terminal state onto a
  // NEW crossable pair (a fresh matchable pair rendering "Match
  // executed", or a stale error). Deriving `done`/`error` from a
  // stored pair key means a top-of-book change resets both for free —
  // no effect, no one-frame stale flash.
  const [doneKey, setDoneKey] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<{
    key: string;
    message: string;
  } | null>(null);

  // Executing a match INITIATES a loan for the two makers — gate it on
  // the same operator kill switch as accepting an offer.
  const killed = flowDisabled('accept-offer');

  // Governance kill switch: partialFill gates matchOffers at runtime.
  // Unknown (loading / read failure) also hides — fail closed.
  if (partialFill.data !== true) return null;
  if (pair === null) return null;
  const p = preview.data;
  // §5.2: ONLY a contract-confirmed Ok preview may render the band.
  if (!p || p.errorCode !== 0) return null;
  // …and only a clear risk gate (0). Loading (`undefined`) and
  // transport failure (`null`) both hide — fail closed while unknown,
  // consistent with the kill-switch posture above. A missing selector
  // on an older Diamond already resolved to 0 inside the hook (fail
  // open — the direct-accept path's posture for a missing
  // `previewOfferAcceptBlock`; the contract still enforces at write
  // time, and the live recheck in execute() re-asks anyway).
  if (riskBlock.data !== 0) return null;

  const pairKey = `${pair.lenderOfferId}:${pair.borrowerOfferId}`;
  // #4431 — a match opens a loan without the accept review, so the copy's
  // opening rule for tokens is applied here: a build that runs no token
  // check holds back a match with any non-curated ERC-20 leg, on either
  // offer (Codex #4636 r7). Empty in the hosted app.
  const lenderRow =
    ladder.asks.flatMap((l) => l.offers).find((o) => Number(o.offerId) === pair.lenderOfferId) ?? null;
  const borrowerRow =
    ladder.bids.flatMap((l) => l.offers).find((o) => Number(o.offerId) === pair.borrowerOfferId) ?? null;
  // The band's text comes from the one opening rule; the write re-reads both
  // offers from the chain and refuses with the same text.
  const tokenHoldText = openingHoldText(walletChain?.chainId ?? readChain.chainId, [
    lenderRow,
    borrowerRow,
  ]);
  const done = doneKey === pairKey;
  const error =
    errorState !== null && errorState.key === pairKey
      ? errorState.message
      : null;

  async function execute() {
    await withApprovals(
      {
        setError: (next) =>
          setErrorState((prev) => {
            const was = prev !== null && prev.key === pairKey ? prev.message : null;
            const message = typeof next === 'function' ? next(was) : next;
            return message === null ? null : { key: pairKey, message };
          }),
        setBusy,
      },
      executeSteps,
    );
  }

  async function executeSteps(flow: ApprovalFlow) {
    setBusy(true);
    setErrorState(null);
    try {
      if (!address || !walletChain || !publicClient) {
        throw new Error(copy.wallet.connectFirst);
      }
      // The token rule is enforced at the write itself (`useDiamondWrite`
      // asks `openingRefusal`, re-reading both offers from the chain); the
      // band only shows its text in place of the button.
      // 1) What the contract refuses the match for, read live now and again
      // right before the transaction, since the network fee card can be held
      // open in between: the matcher, both offers' creators and current
      // holders, and both offers' assets (`checkOpeningStep`), plus
      // `matchableNow` below.
      let matchAmount = 0n;
      const matchableNow = async () => {
        // Re-confirm matchability LIVE, right before the write (Codex
        // #1145 round-5 P2): the rendered band rides a 30s-interval cache,
        // so a partial fill / cancel / rate move since the last refetch
        // could leave a stale Ok on screen and submit a doomed
        // `matchOffers`. Direct reads (never the cached query), one
        // round-trip: the contract's own `previewMatch` verdict plus the
        // risk-gate mirror (`_executeMatch` enforces both — see the
        // render-time comments), plus the `partialFill` KILL SWITCH
        // (Codex #1145 round-6 P2): the rendered switch rides
        // usePartialFillEnabled's 10-min staleTime, and `matchOffers` re-checks
        // `s.protocolCfg.partialFillEnabled` at runtime — reverting
        // `FunctionDisabled(3)` when governance switched it off
        // (OfferMatchFacet.sol:184-188) — while `previewMatch` does NOT
        // mirror that flag (OfferMatchFacet.sol:140-146 delegates to
        // `LibOfferMatch.previewMatch`, which never reads it; only the
        // intent preview does, LibOfferMatch.sol:734), so the preview
        // recheck alone would wave a doomed write through. Same getter as
        // usePartialFillEnabled's chain read (`getPartialFillEnabled`);
        // an unreadable switch resolves `null` → abort (fail closed, the
        // render-time posture). Non-Ok / blocked / flag-off /
        // unreadable all abort BEFORE gas; the invalidations below
        // re-sync the band with what the chain just said (it hides or
        // re-renders on fresh data).
        const [livePreview, liveRisk, livePartialFill] = await Promise.all([
          readMatchPreviewLive(publicClient, walletChain.diamondAddress, pair!, address),
          readMatchRiskBlockLive(publicClient, walletChain.diamondAddress, pair!),
          (
            publicClient.readContract({
              address: walletChain.diamondAddress,
              abi: DIAMOND_ABI_VIEM,
              functionName: 'getPartialFillEnabled',
            }) as Promise<boolean>
          ).catch(() => null),
        ]);
        if (livePartialFill !== true) {
          // Refetching the switch unmounts the band (the render gate
          // above keys on it) — the honest end state for a kill-switch
          // flip, with its own copy (a "book moved" message would lie).
          void queryClient.invalidateQueries({ queryKey: ['partialFillEnabled'] });
          throw new Error(text.matchingDisabled);
        }
        if (livePreview === null || livePreview.errorCode !== 0 || liveRisk !== 0) {
          void queryClient.invalidateQueries({ queryKey: ['deskPreviewMatch'] });
          void queryClient.invalidateQueries({ queryKey: ['deskBook'] });
          throw new Error(text.noLongerMatchable);
        }
        matchAmount = livePreview.matchAmount;
      };
      await checkOpeningStep(flow, {
        publicClient,
        diamondAddress: walletChain.diamondAddress,
        wallet: address,
        others: [{ offerId: BigInt(pair!.lenderOfferId) }, { offerId: BigInt(pair!.borrowerOfferId) }],
        assets: [],
        pulls: [],
        also: matchableNow,
      });
      // 2) The write.
      // #4321 — the loan this match opens, for the network fee card: the
      // matched amount the live preview just read, in the lender offer's
      // lending asset (`lenderRow`, found above).
      await write(
        flow, 'matchOffers',
        [BigInt(pair!.lenderOfferId), BigInt(pair!.borrowerOfferId)],
        {
          loanStep: {
            loan: lenderRow
              ? { asset: lenderRow.lendingAsset as `0x${string}`, amount: matchAmount }
              : null,
          },
        },
      );
      setDoneKey(pairKey);
      void queryClient.invalidateQueries({ queryKey: ['deskBook'] });
      void queryClient.invalidateQueries({ queryKey: ['deskMarkets'] });
      void queryClient.invalidateQueries({ queryKey: ['deskTape'] });
      // The match's loan print belongs in the chart too — deskCandles
      // rides a 60s interval, so without this the executed match's
      // candle lags the tape on push-less deploys (Codex #1145 r7 P3).
      void queryClient.invalidateQueries({ queryKey: ['deskCandles'] });
      void queryClient.invalidateQueries({ queryKey: ['deskPreviewMatch'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      // The connected wallet may OWN one of the matched offers — the
      // match then initiates a loan involving this wallet, so refresh
      // the wallet roots too; harmless no-op when the matcher is a
      // third party (Codex #1145 r8 P3).
      void queryClient.invalidateQueries({ queryKey: ['myLoans'] });
      void queryClient.invalidateQueries({ queryKey: ['deskHistory'] });
    } catch (err) {
      setErrorState({ key: pairKey, message: captureTxError(err) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="desk-match-band"
      role="status"
      title={text.pairTitle(p.matchRateBps, pair.lenderOfferId, pair.borrowerOfferId)}
    >
      <span className="desk-match-band-main">
        <Zap size={14} aria-hidden />
        <span>
          <strong>{text.matchable(formatBpsAsPercent(p.matchRateBps))}</strong>{' '}
          — {text.body}
          {decimals !== undefined ? (
            <>
              {' '}
              {text.amount(
                formatTokenAmount(p.matchAmount, decimals),
                symbol ?? '',
              )}
            </>
          ) : null}
        </span>
      </span>
      {done ? (
        <span className="desk-match-band-done">{text.executed}</span>
      ) : tokenHoldText !== null ? (
        <span className="desk-match-band-error">{tokenHoldText}</span>
      ) : (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy || !onSupportedChain || killed}
          onClick={() => void execute()}
        >
          {busy ? text.executing : text.execute}
        </button>
      )}
      {error ? (
        <span className="desk-match-band-error">{error}</span>
      ) : null}
    </div>
  );
}

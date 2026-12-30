/**
 * Post a refinance request for every loan that came from one offer, on the
 * same terms (#126 slice 3). Rendered inside the borrower's offer card
 * (`BatchCloseOutCard`), so a group runs one batch at a time.
 *
 * One rate ceiling and one duration for the whole group. Every loan is
 * planned through the same live checks its own page's refinance form runs
 * (`refinancePlan.ts`): the request it would post, the guardrail write it
 * needs first, its payoff today, the spare balance an acceptance needs and
 * the approval bound at the request's last fillable moment. A loan with
 * anything else to disclose, or whose figures grew since the review, is
 * left out and named.
 *
 * One approval for the sum of the bounds, after a balance check against
 * the sum of the spare amounts; then each loan's calls go to the Diamond's
 * `multicall` as consecutive items, up to 15 loans per transaction, each
 * running as the borrower with `allowFailure`. The request is refused
 * without the guardrails it needs, so a failed guardrail write can never
 * leave a request posted on looser ones.
 *
 * #1558 — the approval is of Permit2, which moves nothing without a
 * signature. Once the requests are posted, the borrower signs one payoff
 * permit per posted request (exactly its bound, expiring with it), and one
 * more `multicall` attaches them all. A posted request whose permit was
 * not signed or did not attach is named, so its loan's page can sign it.
 * BRIDGE (#3074): on a Diamond deployed before #1558 the approval is of
 * the Diamond itself, no permit is signed, and the approval is set back
 * only when it is established that no request was posted.
 *
 * Which loans got a request, and which got a permit, is read from the
 * transactions' own logs (`batchRefinance.ts`).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { LoaderCircle } from 'lucide-react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite, useTermsBlockNonExitWrites } from '../contracts/diamond';
import { ensureAllowance, useTokenMeta } from '../contracts/erc20';
import { type ApprovalFlow, approvalsUnused, endApprovals, endStepCheck, lastApprovalBlock, withApprovals } from '../contracts/approvalFlow';
import {
  ensurePermit2Approval,
  permitNeeded,
  setPayoffPermitCall,
  readPostedShare,
  signRefinancePayoffPermit,
  type PostedShare,
  type SignedPayoffPermit,
} from '../contracts/refinancePayoffPermit';
import { checkOpeningStep } from '../contracts/openingChecks';
import { readTxValidUntil } from '../contracts/txDeadline';
import { creatorVaultAddress, signOfferPostProof, type VaultProof } from '../contracts/offerPostProof';
import { captureTxError, isPositiveDecimal } from '../lib/errors';
import { flowDisabled } from '../lib/killSwitch';
import { formatBpsAsPercent, formatTokenAmountExact } from '../lib/format';
import { MAX_INTEREST_BPS, percentToBps } from '../lib/offerSchema';
import type { PositionLoan } from '../data/hooks';
import { useProtocolFees } from '../data/fees';
import { formatLifRate } from '../lib/initiationFee';
import { useAutoRefinancePosture } from '../data/protocol';
import {
  readApprovalsLeft,
  settleFailedSend,
  type Mined,
  type OfferGroup,
} from '../data/batchCloseOut';
import { chunkForMulticall, encodeBestEffort } from '../data/multicall';
import {
  planRefinanceForBatch,
  refinanceRequestStake,
  type RefinanceBatchPlan,
  type RefinanceCtx,
  type RefinanceTerms,
  type ReviewedFees,
} from '../data/refinancePlan';
import {
  chunkRefinanceLoans,
  noRequestPosted,
  permitsInLogs,
  readBackRequests,
  refinanceSendCalls,
  refinanceTotals,
  type RefinanceBatchOutcome,
} from '../data/batchRefinance';
import { rememberRefinanceOffer } from '../data/refinancePending';
import { useReviewConsent } from '../hooks/useReviewConsent';
import { AutoMatchPostureBanner } from './AutoMatchPostureBanner';
import { ConfirmReceipt } from './ConfirmReceipt';
import { ConsentWithdrawnNote } from './ConsentWithdrawnNote';

type ReadyPlan = Extract<RefinanceBatchPlan, { kind: 'ready' }>;

type Stage =
  | { kind: 'idle' }
  | { kind: 'planning' }
  | { kind: 'review'; terms: RefinanceTerms; fees: ReviewedFees; plans: RefinanceBatchPlan[] }
  | {
      kind: 'sending';
      step: 'approving' | 'checking' | 'committing' | 'submitting' | 'signing' | 'attaching';
    }
  | { kind: 'done'; outcomes: RefinanceBatchOutcome[]; note: string | null };

/** What the consent covers: the terms, the fee config and every figure and
 *  statement the review shows, so any change to them clears the tick. */
function reviewFingerprint(stage: Stage): string {
  if (stage.kind !== 'review') return stage.kind;
  return JSON.stringify(
    {
      terms: stage.terms,
      fees: stage.fees,
      plans: stage.plans.map((p) =>
        p.kind === 'ready'
          ? [p.loanId, p.route, p.payoff, p.topUp, p.bound, p.headroom, p.notes]
          : [p.loanId, p.reason],
      ),
    },
    (_, v) => (typeof v === 'bigint' ? v.toString() : v),
  );
}

export function BatchRefinancePanel({
  group,
  onStart,
  onExit,
}: {
  group: OfferGroup<PositionLoan>;
  /** Called when planning starts, so the card holds the group. */
  onStart: () => void;
  /** Back to the card's own actions; the card releases the group. */
  onExit: () => void;
}) {
  const { address, walletChain, onSupportedChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const queryClient = useQueryClient();
  const { write, checkOpening } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  // #4240 — the Terms check can wait for a read that has not landed yet;
  // the review and send buttons stay off meanwhile, so a second click
  // cannot plan or send the batch twice.
  const [checkingTerms, setCheckingTerms] = useState(false);
  // Bumped by anything that ends the review a click was made on: going
  // back, changing the consent tick, or the card unmounting. A plan or
  // send that waited for the Terms check stops if it moved meanwhile, so
  // the wait can never act on a review the user has already left.
  const reviewEpoch = useRef(0);
  useEffect(
    () => () => {
      reviewEpoch.current += 1;
    },
    [],
  );
  const fees = useProtocolFees();
  const { posture } = useAutoRefinancePosture();
  const meta = useTokenMeta(group.loans[0]?.lendingAsset);
  const [stage, setStage] = useState<Stage>({ kind: 'idle' });
  const [error, setError] = useState<string | null>(null);
  // Seeded from the first loan, as the loan page seeds from the loan it
  // replaces: the loans from one offer start on its terms.
  const [rateInput, setRateInput] = useState(() =>
    String(Number(group.loans[0]?.interestRateBps ?? 0) / 100),
  );
  const [durationInput, setDurationInput] = useState(() =>
    String(group.loans[0]?.durationDays ?? ''),
  );
  const consent = useReviewConsent([reviewFingerprint(stage), address, walletChain?.chainId]);

  const rateBps = isPositiveDecimal(rateInput) ? percentToBps(rateInput) : null;
  const rateValid = rateBps !== null && rateBps > 0 && rateBps <= MAX_INTEREST_BPS;
  const durationDays = /^\d+$/.test(durationInput) ? parseInt(durationInput, 10) : null;
  const durationValid =
    durationDays !== null && durationDays >= 1 && durationDays <= fees.maxOfferDurationDays;
  const disabledBySwitch = flowDisabled('post-offer');

  const ctx: RefinanceCtx | null =
    address && walletChain && publicClient
      ? { publicClient, diamond: walletChain.diamondAddress, holder: address }
      : null;
  const ready = Boolean(ctx && walletClient && onSupportedChain && meta.data && fees.ready);
  const amount = (raw: bigint) =>
    meta.data ? `${formatTokenAmountExact(raw, meta.data.decimals)} ${meta.data.symbol}` : '';
  const byId = new Map(group.loans.map((l) => [l.loanId, l]));

  /** The Terms gate, said before any read: a request is not an exit, so
   *  the write would be refused at submission, after an approval the
   *  borrower could not use (#1961). */
  async function termsBlocked(): Promise<string | null> {
    setCheckingTerms(true);
    let verdict;
    try {
      verdict = await termsVerdict();
    } finally {
      setCheckingTerms(false);
    }
    if (verdict === 'ok') return null;
    return verdict === 'unknown' ? copy.errors.termsCheckUnavailable : copy.errors.termsNotAccepted;
  }

  async function plan() {
    if (!ctx || rateBps === null || !rateValid || durationDays === null || !durationValid) return;
    const epoch = reviewEpoch.current;
    const blocked = disabledBySwitch ? copy.killSwitch.disabled : await termsBlocked();
    if (reviewEpoch.current !== epoch) return;
    if (blocked) {
      setError(blocked);
      return;
    }
    // `ready` requires the live fee read, the initiation fee's term rule
    // included (#3649); a review never quotes a guessed rate.
    if (!fees.lifTerms) return;
    const terms: RefinanceTerms = { rateBps, durationDays };
    const reviewedFees: ReviewedFees = {
      treasuryFeeBps: fees.treasuryFeeBps,
      lifTerms: fees.lifTerms,
      maxOfferDurationDays: fees.maxOfferDurationDays,
    };
    onStart();
    setError(null);
    // A new review starts unconsented: the tick covers only the figures
    // this review is about to show.
    consent.clear();
    setStage({ kind: 'planning' });
    const plans = await Promise.all(
      group.loans.map((l) => planRefinanceForBatch(ctx, l, terms, reviewedFees)),
    );
    if (plans.some((p) => p.kind === 'refused' && p.feesMoved)) {
      // The cached fee config the review would quote is behind the chain.
      void queryClient.invalidateQueries({ queryKey: ['protocolFees'] });
    }
    setStage({ kind: 'review', terms, fees: reviewedFees, plans });
  }

  const exit = () => {
    reviewEpoch.current += 1;
    setError(null);
    consent.clear();
    setStage({ kind: 'idle' });
    onExit();
  };

  async function confirm(terms: RefinanceTerms, reviewedFees: ReviewedFees, plans: RefinanceBatchPlan[]) {
    await withApprovals(
      {
        setError,
        // The review holds its buttons while the approvals are put back; a
        // result already on screen stays.
        setBusy: (on) =>
          setStage((s) => {
            if (on) return s.kind === 'done' ? s : { kind: 'sending', step: 'approving' };
            return s.kind === 'sending' ? { kind: 'review', terms, fees: reviewedFees, plans } : s;
          }),
      },
      (flow) => confirmSteps(flow, terms, reviewedFees, plans),
    );
  }

  async function confirmSteps(flow: ApprovalFlow, terms: RefinanceTerms, reviewedFees: ReviewedFees, plans: RefinanceBatchPlan[]) {
    if (!ctx || !walletClient || !walletChain || !address || !consent.given) return;
    const epoch = reviewEpoch.current;
    const blocked = flowDisabled('post-offer') ? copy.killSwitch.disabled : await termsBlocked();
    if (reviewEpoch.current !== epoch) return;
    if (blocked) {
      setError(blocked);
      return;
    }
    setError(null);
    const leftOut: RefinanceBatchOutcome[] = plans
      .filter((p) => p.kind === 'refused')
      .map((p) => ({ loanId: p.loanId, kind: 'left-out', reason: p.reason }));
    const reviewed = new Map(
      plans.filter((p): p is ReadyPlan => p.kind === 'ready').map((p) => [p.loanId, p]),
    );
    // #4431 rule C — the opening rule for every request before the first
    // prompt of the batch (the approvals, the permits), not only at the send.
    try {
      for (const p of reviewed.values()) await checkOpening('createOffer', [p.payload, 0n]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return;
    }
    // The late re-check refuses a loan whose bound or spare amount grew,
    // so every loan sent needs at most what these totals checked and
    // approved.
    const totals = refinanceTotals([...reviewed.values()]);
    // One Diamond, one route: every reviewed plan read the same routing.
    const permitRoute = [...reviewed.values()].some((p) => p.route === 'permit');
    // The late plan each loan was sent on: its permit is signed for that
    // plan's bound and deadline.
    const sentPlans = new Map<number, ReadyPlan>();
    const outcomes: RefinanceBatchOutcome[] = [];
    let sent = false;

    /**
     * #1558 — sign a payoff permit for each request this batch posted, then
     * attach them in as few transactions as the multicall allows. A request
     * whose permit was not signed (the wallet refused, or stopped) or did
     * not attach is turned into `postedNoPermit`, so the results name it
     * and its loan's page offers to sign. One whose attaching transaction
     * was sent but neither confirmed nor refused is `postedPermitPending`:
     * it may still attach, so the results say that is not known yet. Signing stops at the first
     * refusal: the wallet said no, and asking again for each remaining
     * request would not be a choice.
     */
    async function attachPermits(
      all: RefinanceBatchOutcome[],
      plansById: Map<number, ReadyPlan>,
      postedIn: bigint,
    ): Promise<void> {
      if (!ctx || !walletClient || !walletChain || !address) return;
      // The requests are posted; their payoff permits complete them.
      endStepCheck(flow);
      // #3042 — a request whose wallet share is zero needs no permit (and
      // the contract refuses one for zero): it stays plainly `posted`.
      const notNeeded = new Set<string>();
      const posted = all.filter(
        (o): o is Extract<RefinanceBatchOutcome, { kind: 'posted' }> => o.kind === 'posted',
      );
      if (posted.length === 0) return;
      setStage({ kind: 'sending', step: 'signing' });
      const signed: { offerId: bigint; permit: SignedPayoffPermit }[] = [];
      for (const o of posted) {
        const p = plansById.get(o.loanId);
        if (!p) continue;
        // The contract's figure for the posted request. One that can't be
        // read, or is above the reviewed one, is not signed here: the
        // loan's page states the figure and asks for the signature.
        let share: PostedShare;
        try {
          share = await readPostedShare({
            publicClient: ctx.publicClient,
            diamond: walletChain.diamondAddress,
            loanId: BigInt(p.loanId),
            offerId: BigInt(o.offerId),
            deadline: p.permitDeadline,
            postedIn,
            reviewed: p.bound,
          });
        } catch {
          continue;
        }
        if (share.kind === 'raised') continue;
        if (!permitNeeded(share.maxAmount)) {
          notNeeded.add(o.offerId);
          continue;
        }
        try {
          signed.push({
            offerId: BigInt(o.offerId),
            permit: await signRefinancePayoffPermit({ flow,
              walletClient,
              chainId: walletChain.chainId,
              diamond: walletChain.diamondAddress,
              owner: address,
              token: p.liveLoan.principalAsset,
              maxAmount: share.maxAmount,
              deadline: p.permitDeadline,
              loanId: BigInt(p.loanId),
              offerId: BigInt(o.offerId),
            }),
          });
        } catch {
          break;
        }
      }
      const attached = new Set<string>();
      const unsure = new Set<string>();
      setStage({ kind: 'sending', step: 'attaching' });
      for (const chunk of chunkForMulticall(signed)) {
        let submitted: `0x${string}` | null = null;
        let mined: Mined;
        try {
          const { receipt } = await write(
            flow, 'multicall',
            [encodeBestEffort(chunk.map((c) => setPayoffPermitCall(c.offerId, c.permit)))],
            { onSubmitted: (hash) => (submitted = hash) },
          );
          mined = { block: receipt.blockNumber, logs: receipt.logs };
        } catch (err) {
          mined = await settleFailedSend(ctx.publicClient, submitted, err);
        }
        if ('block' in mined) {
          for (const id of permitsInLogs(mined.logs, walletChain.diamondAddress, address)) {
            attached.add(id);
          }
        } else if ('pending' in mined) {
          // Sent and neither confirmed nor refused: it may still attach
          // these permits, so "not attached" is not established for them.
          for (const c of chunk) unsure.add(c.offerId.toString());
        }
      }
      for (const [i, o] of all.entries()) {
        if (o.kind !== 'posted' || notNeeded.has(o.offerId) || attached.has(o.offerId)) continue;
        all[i] = unsure.has(o.offerId)
          ? { loanId: o.loanId, kind: 'postedPermitPending', offerId: o.offerId }
          : { loanId: o.loanId, kind: 'postedNoPermit', offerId: o.offerId };
      }
    }
    try {
      // The wallet must be able to fund every acceptance's spare amount,
      // and one approval covers every request's largest payoff.
      setStage({ kind: 'sending', step: 'approving' });
      // Read live now, and before every later prompt until the requests are
      // posted.
      await checkOpeningStep(flow, {
        publicClient: ctx.publicClient,
        diamondAddress: walletChain.diamondAddress,
        wallet: address,
        assets: [...reviewed.values()].flatMap((p) => [p.liveLoan.principalAsset, p.liveLoan.collateralAsset]),
        pulls: totals.map((t) => ({ token: t.token, amount: t.topUp, symbol: meta.data?.symbol })),
      });
      for (const t of totals) {
        if (permitRoute) {
          await ensurePermit2Approval({ flow,
            publicClient: ctx.publicClient,
            walletClient,
            owner: address,
            token: t.token,
            maxAmount: t.bound,
          });
        } else {
          await ensureAllowance({ flow,
            publicClient: ctx.publicClient,
            walletClient,
            token: t.token,
            owner: address,
            spender: walletChain.diamondAddress,
            amount: t.bound,
          });
        }
      }
      const chunks = chunkRefinanceLoans([...reviewed.keys()]);
      // Kept from the SEND, not from its loans' outcomes.
      let sendPending = false;
      let lastBatchBlock = 0n;
      for (const [index, chunk] of chunks.entries()) {
        // A transaction still unconfirmed may yet post its requests, so
        // nothing more is sent behind it.
        if (sendPending) {
          for (const id of chunks.slice(index).flat()) {
            leftOut.push({ loanId: id, kind: 'left-out', reason: copy.batchRefinance.notSentPending });
          }
          break;
        }
        // LATE re-check, immediately before EACH send, in full: the wallet
        // may have waited on the approval or the previous send while a
        // sale was accepted, a request or offset posted elsewhere, the
        // position NFT moved, or the loan slid past its due date.
        setStage({ kind: 'sending', step: 'checking' });
        const late = await Promise.all(
          chunk.map((id) =>
            planRefinanceForBatch(ctx, byId.get(id)!, terms, reviewedFees, reviewed.get(id)),
          ),
        );
        for (const p of late) {
          if (p.kind === 'refused') leftOut.push({ loanId: p.loanId, kind: 'left-out', reason: p.reason });
        }
        const go = late.filter((p): p is ReadyPlan => p.kind === 'ready');
        if (go.length === 0) continue;
        // The deadline every request in this send carries (#3412), read
        // from chain time immediately before the send is built.
        const validUntil = await readTxValidUntil(ctx.publicClient);
        // Each request is posted under the holder's own commitment to it,
        // signed in the holder's vault domain with the send's deadline
        // (#3379 B3 part 2c): one free signature per request, since each
        // names its own loan and terms.
        setStage({ kind: 'sending', step: 'committing' });
        const proofs = new Map<number, VaultProof>();
        try {
          const vault = await creatorVaultAddress(ctx.publicClient, walletChain.diamondAddress, address);
          for (const p of go) {
            proofs.set(
              p.loanId,
              await signOfferPostProof({
                flow,
                walletClient,
                owner: address,
                chainId: walletChain.chainId,
                vault,
                params: p.payload,
                stake: refinanceRequestStake(p),
                deadline: validUntil,
              }),
            );
          }
        } catch (err) {
          // Before the first send nothing was posted: the outer catch sets
          // the approval back and returns to the review.
          if (!sent) throw err;
          // After an earlier send, those requests stand: this send and
          // every later one are left out with the reason, and the loop
          // ends so the earlier requests still get their payoff permits
          // below and the results say what was and was not posted.
          const reason = captureTxError(err);
          for (const id of chunks.slice(index).flat()) {
            if (!late.some((p) => p.loanId === id && p.kind === 'refused')) {
              leftOut.push({ loanId: id, kind: 'left-out', reason });
            }
          }
          break;
        }
        for (const p of go) sentPlans.set(p.loanId, p);
        setStage({ kind: 'sending', step: 'submitting' });
        let submitted: `0x${string}` | null = null;
        let mined: Mined;
        sent = true;
        try {
          const { receipt } = await write(flow, 'multicall', [encodeBestEffort(refinanceSendCalls(go, validUntil, proofs))], {
            onSubmitted: (hash) => (submitted = hash),
          });
          mined = { block: receipt.blockNumber, logs: receipt.logs };
        } catch (err) {
          mined = await settleFailedSend(ctx.publicClient, submitted, err);
        }
        sendPending = 'pending' in mined;
        if ('block' in mined && mined.block > lastBatchBlock) lastBatchBlock = mined.block;
        const read = await readBackRequests(ctx, go, mined, validUntil, proofs);
        for (const o of read) {
          // The loan page names its request from this before discovery's
          // next poll.
          if (o.kind === 'posted') rememberRefinanceOffer(walletChain.chainId, o.loanId, o.offerId);
        }
        outcomes.push(...read);
      }
      if (permitRoute) {
        await attachPermits(outcomes, sentPlans, lastBatchBlock);
      }
      // Set the approval back only when it is ESTABLISHED that no request
      // was posted: a request a lender may accept needs it. The figure
      // stated is read from the chain afterwards, never assumed.
      let note: string | null = null;
      if (noRequestPosted(outcomes)) approvalsUnused(flow);
      const cleanupFailed = (await endApprovals(flow)) === 'left';
      if (permitRoute) {
        if (cleanupFailed) note = copy.errors.approvalCleanupFailed;
      } else if (totals.length > 0) {
        const approvedAt = lastApprovalBlock(flow) ?? 0n;
        const notBefore = approvedAt > lastBatchBlock ? approvedAt : lastBatchBlock;
        const left = await readApprovalsLeft(ctx, totals.map((t) => t.token), notBefore);
        const leftText =
          left === null
            ? copy.batchClose.approvalLeftUnread
            : copy.batchRefinance.approvalLeft(left.map(amount).join(', '));
        note = cleanupFailed ? `${copy.errors.approvalCleanupFailed} ${leftText}` : leftText;
      }
      setStage({ kind: 'done', outcomes: [...outcomes, ...leftOut], note });
    } catch (err) {
      // Only the balance check and the approval run outside a per-send
      // catch, and both come before any send.
      setError(captureTxError(err));
      if (!sent) {
        setStage({ kind: 'review', terms, fees: reviewedFees, plans });
      } else {
        setStage({ kind: 'done', outcomes: [...outcomes, ...leftOut], note: null });
      }
    } finally {
      for (const key of ['refinancePending', 'refinanceDiscovery', 'myOffers', 'loanLive']) {
        void queryClient.invalidateQueries({ queryKey: [key] });
      }
    }
  }

  const busy = stage.kind === 'planning' || stage.kind === 'sending';

  return (
    <>
      <p className="muted" style={{ marginTop: 0 }}>
        {copy.batchRefinance.lede}
      </p>
      {/* #544 — a request is not a match; the loan page shows this in
          every state, and so does the batch. */}
      <div className="banner banner-info" style={{ marginBottom: 12 }}>
        <span className="banner-body">{copy.refinance.noGuarantee}</span>
      </div>
      <AutoMatchPostureBanner posture={posture} />
      {disabledBySwitch ? (
        <div className="banner banner-warn" role="alert">
          <span className="banner-body">{copy.killSwitch.disabled}</span>
        </div>
      ) : null}

      {stage.kind === 'idle' ? (
        <>
          <div className="cluster">
            <label className="field" style={{ flex: 1 }}>
              <span className="field-label">{copy.refinance.rateLabel}</span>
              <input
                className="input"
                inputMode="decimal"
                value={rateInput}
                onChange={(e) => setRateInput(e.target.value.trim())}
                aria-label={copy.refinance.rateLabel}
              />
            </label>
            <label className="field" style={{ flex: 1 }}>
              <span className="field-label">{copy.refinance.durationLabel}</span>
              <input
                className="input"
                inputMode="numeric"
                value={durationInput}
                onChange={(e) => setDurationInput(e.target.value.trim())}
                aria-label={copy.refinance.durationLabel}
              />
            </label>
          </div>
          {!durationValid && durationInput !== '' ? (
            <p className="field-hint" style={{ color: 'var(--danger)', marginTop: 8 }}>
              {copy.refinance.durationRange(fees.maxOfferDurationDays)}
            </p>
          ) : null}
          <div className="stack" style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!ready || !rateValid || !durationValid || disabledBySwitch || checkingTerms}
              onClick={() => void plan()}
            >
              {copy.batchRefinance.review}
            </button>
            <button type="button" className="btn" onClick={exit}>
              {copy.batchRefinance.cancel}
            </button>
          </div>
        </>
      ) : null}

      {busy ? (
        <p className="muted">
          <LoaderCircle className="spin" aria-hidden size={16} />{' '}
          {stage.kind === 'planning'
            ? copy.batchRefinance.checking
            : copy.batchRefinance.phase[stage.step]}
        </p>
      ) : null}

      {stage.kind === 'review' ? (
        <RefinanceReview
          terms={stage.terms}
          plans={stage.plans}
          fees={stage.fees}
          amount={amount}
          consentGiven={consent.given}
          onConsent={(given) => {
            reviewEpoch.current += 1;
            consent.set(given);
          }}
          consentNote={<ConsentWithdrawnNote consent={consent} />}
          confirmDisabled={!ready || !consent.given || disabledBySwitch || checkingTerms}
          onConfirm={() => void confirm(stage.terms, stage.fees, stage.plans)}
          onCancel={exit}
        />
      ) : null}

      {stage.kind === 'done' ? (
        <>
          <ul className="row-list" style={{ listStyle: 'none', padding: 0 }}>
            {stage.outcomes.map((o) => (
              <li key={o.loanId}>{outcomeText(o)}</li>
            ))}
          </ul>
          {stage.note ? <p className="muted">{stage.note}</p> : null}
          <button type="button" className="btn" onClick={exit}>
            {copy.batchRefinance.dismiss}
          </button>
        </>
      ) : null}

      {error ? (
        <div className="banner banner-danger" role="alert">
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </>
  );
}

function RefinanceReview({
  terms,
  plans,
  fees,
  amount,
  consentGiven,
  onConsent,
  consentNote,
  confirmDisabled,
  onConfirm,
  onCancel,
}: {
  terms: RefinanceTerms;
  plans: RefinanceBatchPlan[];
  fees: ReviewedFees;
  amount: (raw: bigint) => string;
  consentGiven: boolean;
  onConsent: (checked: boolean) => void;
  consentNote: ReactNode;
  confirmDisabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const ready = plans.filter((p): p is ReadyPlan => p.kind === 'ready');
  const totals = refinanceTotals(ready);
  const permitRoute = ready.some((p) => p.route === 'permit');
  return (
    <>
      <h3 style={{ marginBottom: 8 }}>{copy.batchRefinance.reviewTitle}</h3>
      {/* The inputs are gone once the review opens, so the terms being
          signed for are stated here. */}
      <p style={{ marginBottom: 8 }}>
        {copy.batchRefinance.terms(
          String(terms.durationDays),
          formatBpsAsPercent(terms.rateBps),
        )}
      </p>
      <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 12px' }}>
        {plans.map((p) => (
          <li key={p.loanId} style={{ marginBottom: 6 }}>
            {p.kind === 'ready' ? (
              <>
                {copy.batchRefinance.loanPayoff(String(p.loanId), amount(p.payoff))}
                <ul className="muted" style={{ margin: '4px 0 0', paddingLeft: 18 }}>
                  {p.headroom > 0n ? (
                    <li>{copy.batchRefinance.loanGrowth(amount(p.headroom))}</li>
                  ) : null}
                  <li>{copy.batchRefinance.loanTopUp(amount(p.topUp))}</li>
                  {/* What the loan page says about this loan before a request. */}
                  {p.notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </>
            ) : (
              copy.batchRefinance.leftOut(String(p.loanId), p.reason)
            )}
          </li>
        ))}
      </ul>
      {ready.length === 0 ? (
        <>
          <p className="muted">{copy.batchRefinance.noneReady}</p>
          <button type="button" className="btn" onClick={onCancel}>
            {copy.batchRefinance.cancel}
          </button>
        </>
      ) : (
        <>
          {totals.map((t) => (
            <p key={t.token} style={{ marginBottom: 8 }}>
              {copy.batchRefinance.totals(amount(t.topUp))}{' '}
              {permitRoute
                ? copy.batchRefinance.permit.total(amount(t.bound))
                : copy.batchRefinance.approval(amount(t.bound))}
            </p>
          ))}
          <label className="cluster" style={{ marginBottom: 12, alignItems: 'flex-start' }}>
            <input
              type="checkbox"
              checked={consentGiven}
              onChange={(e) => onConsent(e.target.checked)}
              style={{ marginTop: 4 }}
            />
            <span>{copy.batchRefinance.consentLabel}</span>
          </label>
          {consentNote}
          {/* The same six-row review every other write shows, worded for
              several requests. */}
          <ConfirmReceipt
            busy={false}
            confirmLabel={copy.batchRefinance.confirm}
            onBack={onCancel}
            onConfirm={onConfirm}
            disabled={confirmDisabled}
            data={{
              youReceive: copy.batchRefinance.receiveEach,
              youLock: copy.refinance.receiptLock,
              youMayOwe: permitRoute
                ? copy.batchRefinance.permit.youMayOwe
                : copy.batchRefinance.youMayOwe,
              youCanLose: `${copy.refinance.noGuarantee} ${copy.refinance.shortIsSafe}`,
              fees: `${copy.fees.borrowerLIF(formatLifRate(fees.lifTerms, terms.durationDays))} ${copy.refinance.feesTreasuryNote(formatBpsAsPercent(fees.treasuryFeeBps))}`,
              whenThisEnds: `${copy.batchRefinance.endsEach} ${copy.refinance.guardrailNote}`,
            }}
          />
        </>
      )}
    </>
  );
}

function outcomeText(o: RefinanceBatchOutcome): string {
  const id = String(o.loanId);
  switch (o.kind) {
    case 'posted':
      return copy.batchRefinance.posted(id, o.offerId);
    case 'postedNoPermit':
      return copy.batchRefinance.permit.postedNoPermit(id, o.offerId);
    case 'postedPermitPending':
      return copy.batchRefinance.permit.postedPermitPending(id, o.offerId);
    case 'changed':
      return copy.batchRefinance.changedOtherwise(id);
    case 'open':
      return copy.batchRefinance.notPosted(id, o.reason);
    case 'left-out':
      return copy.batchRefinance.leftOut(id, o.reason);
    case 'unknown':
      return copy.batchRefinance.unknown(id);
    case 'pending':
      return copy.batchRefinance.pending(id);
  }
}

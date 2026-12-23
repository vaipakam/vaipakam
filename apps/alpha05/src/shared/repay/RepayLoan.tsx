import type { PaySource } from '@vaipakam/lib/vaultPay';
import { useEffect, useRef, useState } from 'react';
import type { Abi, Log } from 'viem';
import { useConfig } from 'wagmi';
import { sendWrite } from '../tx/send';
import { RepayFacetABI, VaultRepayFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { moved } from '../offers/acceptOutcome';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import type { AnchoredReader } from '../tx/anchored';
import { allowanceSteps } from '../tx/approval';
import { allowanceMoved, approvalFlow } from '../tx/approvalFlow';
import { cleanUpLeg } from '../tx/cleanUp';
import type { LegOutcome } from '../tx/outcome';
import { readLiveHolderOrNull } from '../positions/positionNft';
import { askAfter, askThrough } from '../tx/simulate';
import { useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { GraceClock } from './GraceClock';
import { shortAddress } from '../ui/format';
import { allowanceFigure } from './approvalCap';
import { repaidStatus } from './repaidLog';
import { repayReceipt } from './repayReceipt';
import { changedBetween, payerHolderBlocker, promptCount, readRepayReview, repayVaultAvailability, reviewBlockers, type RepayReview } from './repayReview';
import { PaySourceChoice } from '../vault/PaySourceChoice';
import { readVaultPayLive, vaultPayNote } from '../vault/vaultPay';
import { repaidFromVault } from '../vault/vaultPayLog';

type Hex = `0x${string}`;

const REPAY_ABI = RepayFacetABI as Abi;
const VAULT_REPAY_ABI = VaultRepayFacetABI as Abi;

/** `LibVaipakam.LoanStatus.Repaid`. */
const STATUS_REPAID = 1;

/** The store key a loan's full repayment keeps its state under: one per
 *  loan, so a repayment in flight on one loan never shows on another, and
 *  a navigation that unmounts the panel never drops its review or hash. */
export function repayKey(loanId: bigint): string {
  return `position.repay.${loanId.toString()}`;
}

interface RepayLoanProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
  showClaimLink: boolean;
  /** #3769: for a payer who holds neither side, the borrower-position holder
   *  the loan page named (and the payer confirmed where it had moved), or
   *  `null` before that; `undefined` for anyone else. */
  namedHolder?: Hex | null;
}

/**
 * LN-21 — repay a loan in full, by anyone except the lender. The review is
 * the protocol's own settlement figure now and at a moment a short while
 * ahead (the figure grows by the second); the allowance is set to exactly
 * the later figure, lowered when a larger approval stands, since the
 * repayment takes no maximum of its own; the repayment is sent
 * only after a dry run passes, and what the repayment does not use of the
 * approval is put back afterwards (best effort, stated either way). The
 * outcome is measured from the transaction's own logs: the status its
 * repayment left the loan in, and what left the wallet.
 *
 * #4211: the borrower side's holder may pay from their own vault instead
 * (`repayLoanFromVault`): no approval, the same settlement figure, opened by
 * the outflow policy's guard (a lock refuses; a newly held borrower side
 * waits the withdrawal delay). Everything that decides it is read again
 * right before the prompt, and the outcome states what left the vault.
 */
export function RepayLoan({ loanId, chain, own, meta, onClose, namedHolder, showClaimLink }: RepayLoanProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowKey = repayKey(loanId);
  const [review, setReview] = useStoredValue<RepayReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  /** The approval this flow made and has not yet seen used or put back. A
   *  ref, because the tracker runs the clean-up from the closure it froze
   *  at submission. */
  const approvalLeft = useRef<{ token: Hex; prior: bigint; amount: bigint; since: bigint | null } | null>(null);
  /** After a repayment that took effect: what of the approval it should
   *  have left (the approval less what it took), to put back. */
  const leftover = useRef<{ token: Hex; prior: bigint; expect: bigint; since: bigint } | null>(null);

  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const { readAllowance, allowanceIo, approveExactly, putBack } = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no repayment under review');
      const r = review;
      const asset = r.loan.principalAsset;
      const amount = r.payoff.atBy;
      const total = promptCount(r);
      let n = 0;
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++n), total: String(total), what }));
      approvalLeft.current = null;
      leftover.current = null;

      if (r.source === 'vault') return sendFromVault(r, say);

      // The allowance is read again now: the value a stop puts back is the
      // one the wallet holds right before this flow's approval.
      const io = allowanceIo(asset, (v, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('repay.stepApprove', { amount: exact(asset, v) })));
      const prior = await readAllowance(asset);
      // Exactly the reviewed maximum, lowered too: `repayLoan` has no
      // maximum or deadline of its own, so the allowance is the only cap on
      // what a late confirmation can take.
      // The prior allowance is what a stop puts back and what the review
      // stated: a change since the review reopens it.
      if (prior !== r.allowance) throw allowanceMoved(copy);
      const steps = await allowanceSteps(io, prior, amount);
      if (steps.length !== r.approvalSteps) throw allowanceMoved(copy);
      const approved = steps.length > 0;
      let since: bigint | null = null;
      if (approved) {
        since = await approveExactly(io, asset, amount, prior);
        approvalLeft.current = { token: asset, prior, amount, since };
      }

      // What was approved is put back by the tracker, on every ending.
      const stop = (reason: string): never => {
        throw stopped('RepayStopped', reason);
      };

      // #3769 — a payer who does not hold the borrower position pays only for
      // the holder the page named. The approval can wait for hours (a
      // multi-signature wallet), so the holder is read again here, at or
      // after the approval's block and right before the repayment prompt; a
      // holder that moved stops the payment and puts the approval back.
      if (namedHolder !== undefined) {
        const holder = await askAfter(own, since, (c, blockNumber) => readLiveHolderOrNull(c, diamond, r.loan.borrowerTokenId, blockNumber));
        if (holder.kind === 'unreadable') return stop(format('flow.unreadable', { reason: holder.reason }));
        if (holder.kind === 'reverted') return stop(format('flow.unreadable', { reason: refusalFromError(holder.error).reason }));
        if (payerHolderBlocker({ ...r, borrowerHolder: holder.value }, account, namedHolder) !== null)
          return stop(holder.value === null ? text('payer.holderChangedUnread') : format('payer.holderChanged', { holder: holder.value }));
      }

      // The dry run: the protocol's own verdict on this repayment, now.
      const dry = await askAfter(own, since, (c, blockNumber) => c.simulateContract({ address: diamond, abi: REPAY_ABI, functionName: 'repayLoan', args: [loanId], account, blockNumber }));
      if (dry.kind === 'reverted') return stop(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));

      say(text('repay.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, abi: REPAY_ABI, functionName: 'repayLoan', args: [loanId], chainId: chain.chainId, account });
      } catch (e) {
        throw stoppedSend('RepayStopped', e, (reason) => format('repay.stoppedAfterApproval', { reason }));
      }
    },
    // A sent repayment that did not take effect used none of the approval.
    approvalStands: () => approvalLeft.current !== null,
    unwind: async () => {
      const left = approvalLeft.current;
      approvalLeft.current = null;
      if (!left) return null;
      const after = await putBack(left.token, left.prior, left.amount, left.since);
      return cleanUpLeg(after, format('approval.legBack', { amount: allowanceFigure(left.prior, left.token, meta, copy) }));
    },
    measure: async (receipt, at) => (review ? measure(review, receipt.logs, at) : []),
    // After a repayment that took effect: the approval it did not use is
    // put back, judged against what it should have left.
    release: async () => {
      const left = leftover.current;
      leftover.current = null;
      if (!left) return null;
      const after = await putBack(left.token, left.prior, left.expect, left.since);
      return cleanUpLeg(after, format('repay.legPutBack', { amount: allowanceFigure(left.prior, left.token, meta, copy) }));
    },
  });

  /** #4211 — the repayment from the vault: the vault's side read again now
   *  and judged by the one rule, then the dry run, then the one prompt. */
  const sendFromVault = async (r: RepayReview, say: (what: string) => void): Promise<Hex> => {
    const refuse = (reason: string): never => {
      throw stopped('RepayStopped', reason);
    };
    const live = await askThrough(own, (c) => readVaultPayLive(c, diamond, 'repay', loanId, account, r.payoff.now));
    if (live.kind === 'unreadable') return refuse(format('flow.unreadable', { reason: live.reason }));
    if (live.kind === 'reverted') return refuse(format('flow.unreadable', { reason: refusalFromError(live.error).reason }));
    const note = vaultPayNote(live.value, copy, (v) => tokenAmount(v, r.loan.principalAsset, meta, format));
    if (note !== null) return refuse(note);
    const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi: VAULT_REPAY_ABI, functionName: 'repayLoanFromVault', args: [loanId], account }));
    if (dry.kind === 'reverted') return refuse(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
    if (dry.kind === 'unreadable') return refuse(format('flow.unreadable', { reason: dry.reason }));
    say(text('repay.stepSend'));
    return sendWrite(config, { address: diamond, abi: VAULT_REPAY_ABI, functionName: 'repayLoanFromVault', args: [loanId], chainId: chain.chainId, account });
  };

  /** What the repayment left the loan as (its own log), and what left the
   *  wallet, or, from the vault, what left the vault (its own log). */
  const measure = async (r: RepayReview, logs: readonly Log[], at: AnchoredReader): Promise<LegOutcome[]> => {
    const asset = r.loan.principalAsset;
    const legs: LegOutcome[] = [];
    const repaidLabel = format('repay.legRepaid', { id: loanId.toString() });
    // The repayment's own log, not the status at the block: a claim by both
    // sides later in the same block settles the loan, after it was repaid.
    const status = repaidStatus(logs, diamond, loanId);
    legs.push(status === STATUS_REPAID ? { status: 'done', label: repaidLabel } : { status: 'not-done', label: repaidLabel, reason: text('repay.notRepaid') });
    if (r.source === 'vault') {
      const fromVault = repaidFromVault(logs, diamond, loanId, account);
      if (fromVault === null) {
        legs.push({ status: status === STATUS_REPAID ? 'unknown' : 'not-done', label: text('vaultPay.legPaidUnread'), reason: text('vaultPay.paidUnread') });
        return legs;
      }
      const label = format('vaultPay.legPaid', { amount: tokenAmount(fromVault.amount, asset, meta, format) });
      if (fromVault.amount >= r.payoff.now && fromVault.amount <= r.payoff.atBy) legs.push({ status: 'done', label });
      else legs.push({ status: 'unknown', label, reason: format('vaultPay.paidOther', { amount: exact(asset, fromVault.amount), now: exact(asset, r.payoff.now), by: exact(asset, r.payoff.atBy) }) });
      return legs;
    }
    // What left the wallet: the protocol takes the figure as of this block,
    // which lies between the two figures the review stated.
    const paid = moved(logs, asset, account, null);
    const left = approvalLeft.current;
    approvalLeft.current = null;
    if (left && paid <= left.amount) leftover.current = { token: left.token, prior: left.prior, expect: left.amount - paid, since: at.blockNumber };
    const paidLabel = format('repay.legPaid', { amount: tokenAmount(paid, asset, meta, format) });
    if (paid >= r.payoff.now && paid <= r.payoff.atBy) legs.push({ status: 'done', label: paidLabel });
    else
      legs.push({
        status: paid === 0n ? 'not-done' : 'unknown',
        label: paidLabel,
        reason: format('repay.paidOther', { amount: exact(asset, paid), now: exact(asset, r.payoff.now), by: exact(asset, r.payoff.atBy) }),
      });
    return legs;
  };

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readRepayReview(own, diamond, loanId, identity, copy, null, review?.source ?? 'wallet');
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const keepOf = (r: RepayReview) => ({ by: r.payoff.by, capped: r.capped });

  // RB-RAILS: read again each block while the review is on screen; the
  // payoff now updates in place, and only a change the review states
  // (changedBetween) reopens it.
  const onReview = tx.phase.kind === 'review' && review !== null && review.loanId === loanId;
  useReviewRefresh<RepayReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readRepayReview(own, diamond, before.loanId, before.identity, copy, keepOf(before), before.source),
    sameSubject: (a, b) => a.loanId === b.loanId && a.source === b.source,
    changed: (before, next) => changedBetween(before, next, copy),
    setReview,
    // No consent to clear: the review itself shows what changed.
    tx,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (review === null || review.loanId !== loanId || review.identity !== identity) {
      setReview(null);
      let live = true;
      readRepayReview(own, diamond, loanId, identity, copy).then(
        (next) => {
          if (!live) return;
          setLoadError(null);
          setReview(next);
        },
        (e: unknown) => {
          if (live) setLoadError(refusalFromError(e).reason);
        },
      );
      return () => {
        live = false;
      };
    }
    // Opened once per loan; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId]);

  const amountText = (asset: Hex) => (v: bigint) => tokenAmount(v, asset, meta, format);
  // Every blocker of a review: the protocol's and the wallet's (or the
  // vault's), then the payer's own (#3769: the holder this page named is
  // still the holder).
  const allBlockers = (r: RepayReview): string[] => {
    const base = reviewBlockers(r, account, copy, amountText(r.loan.principalAsset));
    const payer = payerHolderBlocker(r, account, namedHolder);
    if (payer === null) return base;
    const line =
      payer === 'unconfirmed' ? text('payer.unconfirmed') : r.borrowerHolder === null ? text('payer.holderChangedUnread') : format('payer.holderChanged', { holder: r.borrowerHolder });
    return [...base, line];
  };

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: RepayReview;
    try {
      next = await readRepayReview(own, diamond, loanId, review.identity, copy, keepOf(review), review.source);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = changedBetween(review, next, copy);
    if (what !== null) {
      if (current()) setReview(next);
      return { kind: 'changed', what };
    }
    if (current()) setReview(next);
    const blockers = allBlockers(next);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: next.verdict.refusals[0]?.code ?? 'RepayBlocked', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const blockers = review ? allBlockers(review) : [];
  /** #4211 — the payer's choice of source, kept on the review: the receipt,
   *  the blockers and the prompts all follow it. */
  const choose = (source: PaySource) => {
    if (review && review.source !== source) setReview({ ...review, source });
  };
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate">
            <PaySourceChoice
              name={flowKey}
              source={review.source}
              onChange={choose}
              availability={repayVaultAvailability(review, account)}
              spendableText={review.vault?.spendable != null ? tokenAmount(review.vault.spendable, review.loan.principalAsset, meta, format) : null}
              amountText={amountText(review.loan.principalAsset)}
            />
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            <GraceClock dates={{ maturity: review.maturity, graceEnd: review.graceEnd, chainNow: review.payoff.chainNow, chainReadAt: review.payoff.chainReadAt }} />
            {review.source === 'wallet' && <WhyLink summaryKey="repay.payoffSummary" detailKey="repay.payoffWhy" />}
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  const close = () => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid="repay-panel">
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        finishOptions={{ collapseReceipt: true }}
        tx={tx}
        publicQueue
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? repayReceipt(review, account, meta, copy, chain) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        after={(outcome) => showClaimLink && outcome.verdict === 'done' ? (
          <p className="repay-collect">{text('repay.collectNext')}</p>
        ) : null}
        next={showClaimLink ? { to: '/claims', label: text('repay.viewClaims') } : null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}

import { type FlowScope, flowKey, useFlowScope } from '../tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import { sendWrite } from '../tx/send';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { assetAmount } from '../positions/assetAmount';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useTxEntry, useStoredValue, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { shortAddress } from '../ui/format';
import { creditedTo } from '../protection/payout';
import { ClaimWithdraw, useClaimWithdrawBusy, useClearClaimWithdraw } from './ClaimWithdraw';
import { creditedPlan, loanClaimKnown, type ClaimMode, type ClaimWithdrawPlan } from './claimWithdraw';
import { measureLoanClaim, readClaimantVault, type OutcomeText } from './claimOutcome';
import type { ClaimSide } from './loanClaim';
import { loanClaimReceipt } from './loanClaimReceipt';
import { CLAIM, loanClaimBlockers, loanClaimChanged, readLoanClaimReview, readPaidIncentives, type LoanClaimReview } from './loanClaimReview';

type Hex = `0x${string}`;

/** The store key one side's claim keeps its state under: one per loan and
 *  side, so the loan page and the Claims page share it (RB-CLAIM: one flow,
 *  many entry points). */
export const LOAN_CLAIM_KEY_PREFIX = 'claim.loan.';
export function loanClaimKey(scope: FlowScope, loanId: bigint, side: ClaimSide): string {
  return flowKey(`${LOAN_CLAIM_KEY_PREFIX}${side}`, scope, loanId);
}

/** The claim a store key names, or null when it names anything else: a
 *  claim's own follow-on steps (its withdrawals, #3631) keep entries under
 *  the claim's key as a prefix, and are not claims. */
export function parseLoanClaimKey(key: string): { loanId: bigint; side: ClaimSide } | null {
  const m = /^claim\.loan\.(lender|borrower)\.(\d+)@[^:]+:[^:]+:[^:]+$/.exec(key);
  return m === null ? null : { side: m[1] as ClaimSide, loanId: BigInt(m[2]) };
}

/** Whether one side's claim is open or in flight, so a page keeps its panel
 *  on screen until the reader closes the finish card. */
export function useLoanClaimHeld(
  loanId: bigint,
  side: ClaimSide,
): { held: boolean; open: boolean; setOpen: (v: boolean | null) => void; start: (mode: ClaimMode) => void } {
  const flowScope = useFlowScope();
  const key = loanClaimKey(flowScope, loanId, side);
  const entry = useTxEntry(key);
  const [open, setOpen] = useStoredValue<boolean>(`${key}:open`);
  const [, setMode] = useStoredValue<ClaimMode>(`${key}:mode`);
  // #3631: opened as "claim and withdraw" or "claim to my vault".
  const start = (mode: ClaimMode) => {
    setMode(mode);
    setOpen(true);
  };
  return { held: open === true || holdsFlow(entry.phase), open: open === true, setOpen, start };
}

interface LoanClaimProps {
  loanId: bigint;
  side: ClaimSide;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}

/**
 * LN-48 / LN-49 — collect one side of a loan's claim, by that side's
 * position holder or the wallet that manages it. The review states every
 * payout the claim makes, what past
 * sellers take first, where the payment lands, and every consequence; it is
 * sent only after the protocol's dry run passes, and its outcome is measured
 * from the transaction's own logs: the claim record, what reached the wallet
 * (or the protected account's queue or vault), and whether the loan settled.
 * No approval is asked: nothing leaves the wallet.
 *
 * The wallet that replaced a position's holder collects through the same flow:
 * the review names the account it is for, everything is measured against that
 * account's vault, and no withdrawal follows.
 */
export function LoanClaim({ loanId, side, chain, own, meta, onClose }: LoanClaimProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = loanClaimKey(flowScope, loanId, side);
  const [review, setReview] = useStoredValue<LoanClaimReview>(`${flowKey}:review`);
  // Whether the claim credited the vault: the finish card then offers the
  // withdrawal.
  const [credited, setCredited] = useStoredValue<boolean>(`${flowKey}:credited`);
  // #3631: how the reader wants the payout (withdrawn after the claim, or
  // kept in the vault), and the withdrawals the claim left to make: what it
  // credited to the vault, measured from its logs.
  const [modeStored, setMode] = useStoredValue<ClaimMode>(`${flowKey}:mode`);
  // Collected for an account the reader manages, the payout stays in that
  // account's vault: the withdrawal step is the reader's own vault's only.
  const managed = review?.managed ?? null;
  const mode: ClaimMode = managed !== null ? 'keep' : (modeStored ?? 'withdraw');
  const [plan, setPlan] = useStoredValue<ClaimWithdrawPlan>(`${flowKey}:plan`);
  const withdrawing = useClaimWithdrawBusy(flowKey);
  const clearWithdraw = useClearClaimWithdraw(flowKey);
  const [loadError, setLoadError] = useState<string | null>(null);

  const setStep = useTxNote(flowKey);

  const words: OutcomeText = {
    copy,
    amount: (asset, v) => tokenAmount(v, asset, meta, format),
    exact: (asset, v) => exactTokenAmount(v, asset, meta, format),
    nft: (l) => assetAmount({ asset: l.asset, assetType: l.assetType, amount: 0n, tokenId: l.tokenId, quantity: l.amount }, meta, format),
  };

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no claim under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'ClaimStopped', reason, reopensAt: null, remedy: null });
      };
      // The dry run again, at send: the protocol's own verdict on this claim
      // now, which also screens the wallet.
      const functionName = review.call;
      const abi = CLAIM;
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, abi, functionName, args: [loanId], account }));
      if (dry.kind === 'reverted') return stop(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: '1', total: mode === 'withdraw' ? '2' : '1', what: text('loanClaim.stepSend') }));
      return sendWrite(config, { address: diamond, abi, functionName, args: [loanId], chainId: chain.chainId, account });
    },
    measure: async (receipt, at) => {
      if (!review) return [];
      const payee = review.managed ?? account;
      const vault = await readClaimantVault(at, diamond, payee);
      const legs = measureLoanClaim(review, receipt.logs, diamond, payee, vault, words, await readPaidIncentives(own, diamond, review, receipt.logs));
      if (review.managed !== null) return legs;
      setCredited(vault !== null && creditedTo(receipt.logs, diamond, vault));
      setPlan(vault === null ? null : creditedPlan(loanClaimKnown(review), receipt.logs, diamond, vault, [review.loanId], review.identity));
      return legs;
    },
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readLoanClaimReview(own, diamond, loanId, side, identity, copy);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && review !== null && review.loanId === loanId && review.side === side;
  useReviewRefresh<LoanClaimReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readLoanClaimReview(own, diamond, before.loanId, before.side, before.identity, copy),
    sameSubject: (a, b) => a.loanId === b.loanId && a.side === b.side,
    changed: (before, next) => loanClaimChanged(before, next, copy),
    setReview,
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
    if (review === null || review.loanId !== loanId || review.side !== side || review.identity !== identity) {
      setReview(null);
      let live = true;
      readLoanClaimReview(own, diamond, loanId, side, identity, copy).then(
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
    // Opened once per loan and side; the tracker and the stored review carry
    // the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, side]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: LoanClaimReview;
    try {
      next = await readLoanClaimReview(own, diamond, loanId, side, review.identity, copy);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = loanClaimChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = loanClaimBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.verdict.refusals[0]?.code ?? (next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'ClaimBlocked'),
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? loanClaimBlockers(review, copy) : [];
  const gate = review
    ? {
        ready: blockers.length === 0,
        node: (
          <div className="repay-gate">
            {blockers.map((b) => (
              <Notice key={b} tone="danger" tier="A">
                {b}
              </Notice>
            ))}
            <Notice tone="info" tier="A">
              {managed !== null
                ? format('claimWithdraw.reviewManaged', { address: shortAddress(managed) })
                : text(mode === 'withdraw' ? 'claimWithdraw.reviewWithdraw' : 'claimWithdraw.reviewKeep')}
            </Notice>
            <WhyLink summaryKey="loanClaim.whySummary" detailKey="loanClaim.why" />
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
    setPlan(null);
    setMode(null);
    clearWithdraw();
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid={`loan-claim-panel-${side}`}>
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
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? loanClaimReceipt(review, meta, copy) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={credited === true && (plan === null || plan.drafts.length === 0) ? { label: text('payout.withdrawNext'), to: '/vault' } : null}
        after={() => (plan !== null ? <ClaimWithdraw claimKey={flowKey} plan={plan} mode={mode} chain={chain} own={own} /> : null)}
        closeHeld={withdrawing ? text('claimWithdraw.closeHeld') : null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}

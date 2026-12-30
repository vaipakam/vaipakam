import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { refusalFromError, StatedRefusal } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import { ReadState } from '../../shared/positions/PositionSections';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import {
  measureStanding,
  readStanding,
  readStandingReview,
  skipText,
  standingBlockers,
  standingCall,
  standingChanged,
  standingOffers,
  standingReceipt,
  type Reader,
  type StandingOffer,
  type StandingReview,
  type StandingStep,
} from '../../shared/runYourself/standing';
import { OVERDUE_MARGIN_SEC } from '../../shared/runYourself/steps';
import { sendWrite } from '../../shared/tx/send';
import { askThrough } from '../../shared/tx/simulate';
import { useStoredValue, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { Notice } from '../../shared/ui/Notice';
import { formatSpan, shortAddress } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** The store key a plain step on one loan keeps its state under. */
export function standingKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.standingRun', scope, loanId);
}

/** The step a run under way was opened for, while it is open or in flight. */
export function useStandingHeld(loanId: bigint): StandingStep | null {
  const flowScope = useFlowScope();
  const [open] = useStoredValue<StandingStep>(`${standingKey(flowScope, loanId)}:open`);
  return open;
}

interface StandingStepsCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  /** Whether the reader holds either position of the loan. */
  party: boolean;
  /** The borrower position's holder, when read. */
  borrowerHolder: Hex | null;
}

const OFFER_KEY: Readonly<Record<Exclude<StandingOffer['step'], 'topUpSkipped' | 'topUpUnread'>, CopyKey>> = {
  payments: 'runYourself.overduePayments',
  deduct: 'runYourself.overdueDeduct',
  topUp: 'runYourself.topUpNow',
};

/**
 * #4428 part 2 — the plain steps anyone may send on a loan: the standing
 * instructions' payment walk and a rental's daily rent once the runner is
 * overdue, and the borrower's own collateral top-up as soon as the
 * protocol's plan would move collateral (never called late). The card shows
 * nothing while there is nothing to offer, and keeps a run through its
 * outcome.
 */
export function StandingStepsCard({ loanId, chain, own, meta, party, borrowerHolder }: StandingStepsCardProps) {
  const diamond = chain.diamondAddress as Hex;
  const read = useOwnRead(['position', 'standing', diamond, loanId.toString()], (c) => readStanding(c, diamond, loanId), { perBlock: true });
  const flowScope = useFlowScope();
  const [open, setOpen] = useStoredValue<StandingStep>(`${standingKey(flowScope, loanId)}:open`);
  const who: Reader = { account: own.account, party, borrowerHolder };
  const offers = read.data ? standingOffers(read.data, who) : [];
  // Nothing to say and nothing under way: no card. A failed read is said,
  // so an unread step is never shown as no step.
  if (open === null && read.state !== 'failed' && offers.length === 0) return null;
  return (
    <StandingSection>
      <ReadState read={read}>
        {() => <Offers offers={offers} canOpen={open === null} onOpen={(s) => setOpen(s)} />}
      </ReadState>
      {open !== null && <StandingFlow loanId={loanId} step={open} chain={chain} own={own} meta={meta} onClose={() => setOpen(null)} />}
    </StandingSection>
  );
}

function StandingSection({ children }: { children: React.ReactNode }) {
  const { text } = useCopy();
  return (
    <section className="home-section position-facts" aria-labelledby="position-standing-steps" data-testid="position-standing-steps">
      <h2 id="position-standing-steps">{text('runYourself.sectionTitle')}</h2>
      {children}
    </section>
  );
}

function Offers({ offers, canOpen, onOpen }: { offers: readonly StandingOffer[]; canOpen: boolean; onOpen: (s: StandingStep) => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  return (
    <>
      {offers.map((o) =>
        o.step === 'topUpUnread' ? (
          <p key={o.step} className="tier-a" data-testid="standing-topup-unread">
            {text('runYourself.topUpUnread')}
          </p>
        ) : o.step === 'topUpSkipped' ? (
          // A skip is the reason, with no button: a send would only record it.
          <p key={o.step} className="tier-a" data-testid="standing-topup-skipped" data-reason={o.reason}>
            {format('runYourself.topUpSkipped', { reason: skipText(o.reason, copy) })}
          </p>
        ) : (
          <div key={o.step} data-testid={`standing-offer-${o.step}`}>
            <p className="tier-a">{text(OFFER_KEY[o.step])}</p>
            {o.step === 'topUp' ? (
              <p className="tier-a">{text('runYourself.topUpOpen')}</p>
            ) : (
              <p className="tier-a">{format('runYourself.runnerNote', { margin: formatSpan(Number(OVERDUE_MARGIN_SEC)) })}</p>
            )}
            {canOpen && (
              <button type="button" className="btn" data-testid={`standing-open-${o.step}`} onClick={() => onOpen(o.step)}>
                {text('runYourself.reviewButton')}
              </button>
            )}
          </div>
        ),
      )}
      <WhyLink summaryKey="runYourself.whySummary" detailKey="runYourself.why" />
    </>
  );
}

/** The run: reviewed, re-read and dry-run right before sending, sent only
 *  while the plan still lists it, and measured from the transaction's own
 *  record. Nothing leaves the wallet but gas. */
function StandingFlow({ loanId, step, chain, own, meta, onClose }: { loanId: bigint; step: StandingStep; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = standingKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<StandingReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setNote = useTxNote(flowKey);
  const amount = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);
  const read = (who: string) => readStandingReview(own, diamond, loanId, step, who);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no step under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'StandingStepStopped', reason, reopensAt: null, remedy: null });
      };
      // Design ruling: read the plan again right before sending; a step no
      // longer due is said and nothing is sent.
      const fresh = await read(review.identity);
      // A changed plan is refused too: the walk would move amounts or loans
      // the reviewed receipt does not show.
      const moved = standingChanged(review, fresh, copy);
      if (moved !== null) return stop(moved);
      const call = standingCall(step, fresh.read);
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('runYourself.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setNote(format('flow.stepOf', { n: '1', total: '1', what: text('runYourself.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measureStanding(review, receipt.logs, diamond, amount, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await read(identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const onReview = tx.phase.kind === 'review' && review !== null && review.read.loanId === loanId && review.step === step;
  useReviewRefresh<StandingReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => a.read.loanId === b.read.loanId && a.step === b.step,
    changed: (before, next) => standingChanged(before, next, copy),
    setReview,
    tx,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const opening = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!opening) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (review === null || review.read.loanId !== loanId || review.step !== step || review.identity !== identity) {
      setReview(null);
      let live = true;
      read(identity).then(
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
    // Opened once per loan and step; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, step]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: StandingReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = standingChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = standingBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'StandingStepNotDue',
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? standingBlockers(review, copy) : [];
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
    setNote(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid={`standing-panel-${step}`}>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          <button type="button" className="btn" onClick={() => void load()}>
            {text('consent.retry')}
          </button>
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? standingReceipt(review, amount, copy) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
        publicQueue
      />
    </div>
  );
}

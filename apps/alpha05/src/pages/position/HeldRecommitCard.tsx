import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { refusalFromError, StatedRefusal } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import {
  measureRecommit,
  readRecommitReview,
  recommitBlockers,
  recommitCall,
  recommitChanged,
  recommitReceipt,
  recommitState,
  type RecommitReview,
} from '../../shared/positions/heldRecommit';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import { sendWrite } from '../../shared/tx/send';
import { askThrough } from '../../shared/tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { Notice } from '../../shared/ui/Notice';
import { shortAddress } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** The store key the step on one loan keeps its state under. */
export function recommitKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.heldRecommit', scope, loanId);
}

/** Whether the step on the loan is open or in flight: the page keeps the
 *  card through its outcome, though nothing is held by then. */
export function useHeldRecommitHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const entry = useTxEntry(recommitKey(flowScope, loanId));
  const [open] = useStoredValue<boolean>(`${recommitKey(flowScope, loanId)}:open`);
  return open === true || holdsFlow(entry.phase);
}

interface HeldRecommitCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  /** The token the held payments are in (the principal token, or a rental's
   *  prepay token). */
  asset: Hex;
}

/**
 * #3631 — the lender of a running loan from their own Auto-lend slot can put
 * what the loan already paid into their lending balance in that token,
 * which all their Auto-lend slots lending it share. Shown only when the
 * protocol's dry run says it can be done, or refuses it for a reason worth
 * saying; for any other loan the card stays away.
 */
export function HeldRecommitCard({ loanId, chain, own, meta, asset }: HeldRecommitCardProps) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const identity = reviewIdentity(own);
  const read = useOwnRead(['position', 'heldRecommit', diamond, loanId.toString()], () => readRecommitReview(own, diamond, loanId, identity), {
    perBlock: true,
  });
  const flowScope = useFlowScope();
  const [, setOpen] = useStoredValue<boolean>(`${recommitKey(flowScope, loanId)}:open`);
  const held = useHeldRecommitHeld(loanId);
  const amount = (v: bigint) => tokenAmount(v, asset, meta, format);
  const state = read.data ? recommitState(read.data) : null;
  // A failed check is stated, never taken as "this loan has no such step":
  // the page shows this card only while the loan holds a payment for you.
  const failed = read.state === 'failed' && state === null;
  if (!held && !failed && (state === null || state.kind === 'none')) return null;
  return (
    <section className="home-section" aria-labelledby="position-held-recommit" data-testid="position-held-recommit" data-state={state?.kind ?? (failed ? 'failed' : 'held')}>
      <h2 id="position-held-recommit">{text('heldRecommit.sectionTitle')}</h2>
      {state?.kind === 'open' && <p className="tier-a">{format('heldRecommit.open', { amount: amount(state.held) })}</p>}
      {state?.kind === 'refused' && (
        <p className="tier-a" data-testid="held-recommit-refused" data-code={state.refusal.code}>
          {format('heldRecommit.refused', { amount: amount(state.held), reason: state.refusal.reason })}
        </p>
      )}
      {state?.kind === 'unread' && <p className="tier-a">{text('heldRecommit.unread')}</p>}
      {failed && (
        <p className="tier-a" data-testid="held-recommit-failed">
          {format('heldRecommit.readFailed', { reason: read.error ?? text('flow.reading') })}{' '}
          <button type="button" className="btn" onClick={() => read.refetch()}>
            {text('heldRecommit.retry')}
          </button>
        </p>
      )}
      {state !== null && state.kind !== 'unread' && <p className="tier-a">{text('heldRecommit.keeper')}</p>}
      {state?.kind === 'open' && !held && (
        <button type="button" className="btn" data-testid="held-recommit-open" onClick={() => setOpen(true)}>
          {text('heldRecommit.button')}
        </button>
      )}
      <WhyLink summaryKey="heldRecommit.whySummary" detailKey="heldRecommit.why" />
      {held && <RecommitFlow loanId={loanId} chain={chain} own={own} meta={meta} asset={asset} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** The step: reviewed, sent only after the protocol's dry run passes, and
 *  measured from the transaction's own record. Nothing leaves the vault. */
function RecommitFlow({ loanId, chain, own, meta, asset, onClose }: HeldRecommitCardProps & { onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = recommitKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<RecommitReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const amount = (v: bigint) => tokenAmount(v, asset, meta, format);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no step under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'HeldRecommitStopped', reason, reopensAt: null, remedy: null });
      };
      const call = recommitCall(loanId);
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('flow.stepOf', { n: '1', total: '1', what: text('heldRecommit.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measureRecommit(review, receipt.logs, diamond, amount, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string) => readRecommitReview(own, diamond, loanId, who);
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

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && review !== null && review.loanId === loanId;
  useReviewRefresh<RecommitReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity),
    sameSubject: (a, b) => a.loanId === b.loanId,
    changed: (before, next) => recommitChanged(before, next, copy),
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
    if (review === null || review.loanId !== loanId || review.identity !== identity) {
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
    // Opened once per loan; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: RecommitReview;
    try {
      next = await read(review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = recommitChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = recommitBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'HeldRecommitNotOpen',
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? recommitBlockers(review, copy) : [];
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
    setStep(null);
    reviewOpened.current = false;
    onClose();
  };

  return (
    <div className="repay-loan" data-testid={`held-recommit-panel-${loanId.toString()}`}>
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
        receipt={review ? recommitReceipt(review, amount, copy) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={close}
      />
    </div>
  );
}

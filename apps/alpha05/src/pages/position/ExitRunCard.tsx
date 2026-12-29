import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../../shared/copy/useCopy';
import { refusalFromError, StatedRefusal } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import { ReadState } from '../../shared/positions/PositionSections';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import {
  exitBlockers,
  exitCall,
  exitChanged,
  exitInstructionSet,
  exitOffer,
  exitReceipt,
  measureExit,
  readExit,
  readExitReview,
  type ExitOffer,
  type ExitReview,
} from '../../shared/runYourself/exit';
import type { FrozenState } from '../../shared/sanctions/posture';
import { senderBar, senderBarText, type SenderBar } from '../../shared/runYourself/sender';
import { skipText } from '../../shared/runYourself/standing';
import { RunnerPostureLine } from './RunnerPostureLine';
import { sendWrite } from '../../shared/tx/send';
import { askThrough } from '../../shared/tx/simulate';
import { useStoredValue, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { Notice } from '../../shared/ui/Notice';
import { formatUtc, shortAddress } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** The store key the exit run keeps its state under. */
export function exitKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.exitRun', scope, loanId);
}

/** The form a run under way was opened for, while it is open or in flight. */
export function useExitHeld(loanId: bigint): number | null {
  const flowScope = useFlowScope();
  const [open] = useStoredValue<number>(`${exitKey(flowScope, loanId)}:open`);
  return open;
}

interface ExitRunCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  /** The borrower position's holder, when read. */
  borrowerHolder: Hex | null;
  /** The reader's own standing with the sanctions screen, when read. */
  frozen: FrozenState | undefined;
}

/**
 * #4428 part 3 — the borrower's own exit instruction, run by the borrower
 * as soon as the protocol's preview has it due (never called late). The
 * card shows nothing while there is nothing to say, and keeps a run through
 * its outcome.
 */
export function ExitRunCard({ loanId, chain, own, meta, borrowerHolder, frozen }: ExitRunCardProps) {
  const diamond = chain.diamondAddress as Hex;
  const read = useOwnRead(['position', 'exit', diamond, loanId.toString()], (c) => readExit(c, diamond, loanId), { perBlock: true });
  const flowScope = useFlowScope();
  const [open, setOpen] = useStoredValue<number>(`${exitKey(flowScope, loanId)}:open`);
  const offer = read.data ? exitOffer(read.data, { account: own.account, borrowerHolder }) : null;
  const set = read.data ? exitInstructionSet(read.data) : false;
  // A live instruction shows the runner's posture even before the run is
  // due, so the borrower can judge it before relying on it (#4582).
  if (open === null && read.state !== 'failed' && offer === null && !set) return null;
  return (
    <ExitSection>
      <ReadState read={read}>{() => (offer ? <Offer offer={offer} bar={senderBar(frozen)} canOpen={open === null} onOpen={(f) => setOpen(f)} /> : null)}</ReadState>
      {open !== null && <ExitFlow loanId={loanId} form={open} chain={chain} own={own} meta={meta} onClose={() => setOpen(null)} />}
    </ExitSection>
  );
}

function ExitSection({ children }: { children: React.ReactNode }) {
  const { text } = useCopy();
  return (
    <section className="home-section position-facts" aria-labelledby="position-exit-run" data-testid="position-exit-run">
      <h2 id="position-exit-run">{text('runYourself.sectionTitle')}</h2>
      <RunnerPostureLine pass="exitRunner" />
      {children}
    </section>
  );
}

function Offer({ offer, bar, canOpen, onOpen }: { offer: ExitOffer; bar: SenderBar; canOpen: boolean; onOpen: (form: number) => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  if (offer.step === 'exitSkipped')
    return (
      <p className="tier-a" data-testid="exit-skipped" data-reason={offer.reason}>
        {format('runYourself.exitSkipped', { reason: skipText(offer.reason, copy) })}
      </p>
    );
  if (offer.step === 'exitWaiting')
    return (
      <p className="tier-a" data-testid="exit-waiting">
        {format('runYourself.exitWaiting', { at: formatUtc(Number(offer.notBefore)) })}
      </p>
    );
  if (offer.step === 'exitRefused')
    return (
      <p className="tier-a" data-testid="exit-refused" data-code={offer.refusal.code}>
        {format('runYourself.exitRefused', { reason: offer.refusal.reason })}
      </p>
    );
  if (offer.step === 'exitBasket')
    return (
      <p className="tier-a" data-testid="exit-basket">
        {text('runYourself.exitBasket')}
      </p>
    );
  if (offer.step === 'exitNotSwappable')
    return (
      <p className="tier-a" data-testid="exit-not-swappable">
        {text('runYourself.exitNotSwappable')}
      </p>
    );
  if (bar !== null)
    return (
      <div data-testid="exit-barred" data-bar={bar}>
        <p className="tier-a">{text('runYourself.exitNow')}</p>
        <Notice tone="warn" tier="A">
          {senderBarText(bar, copy)}
        </Notice>
      </div>
    );
  return (
    <div data-testid="exit-offer">
      <p className="tier-a">{text('runYourself.exitNow')}</p>
      <p className="tier-a">{text('runYourself.exitOpen')}</p>
      {canOpen && (
        <button type="button" className="btn" data-testid="exit-open" onClick={() => onOpen(offer.form)}>
          {text('runYourself.reviewButton')}
        </button>
      )}
      <WhyLink summaryKey="runYourself.whySummary" detailKey="runYourself.why" />
    </div>
  );
}

/** The run: quoted once for the amount the preview sells, re-read and
 *  dry-run every block and right before sending, sent only while the
 *  preview still has it due for the same amount, and measured from the
 *  transaction's own record. Nothing leaves the wallet but gas. */
function ExitFlow({ loanId, form, chain, own, meta, onClose }: { loanId: bigint; form: number; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = exitKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<ExitReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setNote = useTxNote(flowKey);
  const amount = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);
  const read = (who: string, prior: ExitReview | null) => readExitReview(own, diamond, loanId, form, who, prior?.quote ?? null);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no run under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'ExitRunStopped', reason, reopensAt: null, remedy: null });
      };
      // Read the preview again right before sending: a run no longer due,
      // is said
      // and nothing is sent; a new amount takes a new route in the same read.
      const fresh = await read(review.identity, review);
      const moved = exitChanged(review, fresh, copy);
      if (moved !== null) return stop(moved);
      const blockers = exitBlockers(fresh, copy);
      if (blockers.length > 0) return stop(blockers[0]!);
      const call = exitCall(fresh);
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('runYourself.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setNote(format('flow.stepOf', { n: '1', total: '1', what: text('runYourself.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measureExit(review, receipt.logs, diamond, amount, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await read(identity, null);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const onReview = tx.phase.kind === 'review' && review !== null && review.read.loanId === loanId && review.form === form;
  useReviewRefresh<ExitReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity, before),
    sameSubject: (a, b) => a.read.loanId === b.read.loanId && a.form === b.form,
    changed: (before, next) => exitChanged(before, next, copy),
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
    if (review === null || review.read.loanId !== loanId || review.form !== form || review.identity !== identity) {
      setReview(null);
      let live = true;
      read(identity, null).then(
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
    // Opened once per loan and form; the tracker and the stored review carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, form]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: ExitReview;
    try {
      next = await read(review.identity, review);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = exitChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = exitBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'ExitRunNotDue',
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? exitBlockers(review, copy) : [];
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
    <div className="repay-loan" data-testid="exit-panel">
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
        receipt={review ? exitReceipt(review, copy) : null}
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

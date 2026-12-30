import { type FlowScope, flowKey, useFlowScope } from '../tx/flowKey';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { refusalFromError, StatedRefusal, stoppedSend } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { ReadState } from '../positions/PositionSections';
import type { LoanDetails } from '../positions/loanView';
import { FarRateConfirm } from '../post/FarRateConfirm';
import { readCommitVault, type VaultProof } from '../post/vaultCommit';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { readValidUntil } from '../tx/deadline';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { signTypedDataFor } from '../tx/walletGuard';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { Notice } from '../ui/Notice';
import { formatUtc, shortAddress } from '../ui/format';
import { ChangeForm, type ChangeInput } from './ChangeTerms';
import { proveChange } from './commit';
import { otherSide, readChangeCard, readyToRun, sameTerms, standsOpen, type ChangeSide, type ChangeTerms, type SideAgreement } from './read';
import { changePrompts, changeReceipt, measureChange, termsLine } from './receipt';
import { agreementOf, changeCall, changeMoved, changeRefusalText, changeStops, daysLeft, isFar, readChangeReview, type ChangeReview, type ChangeStep } from './review';

type Hex = `0x${string}`;

/** The store key a change of one loan's terms keeps its state under. */
export function changeKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.changeTerms', scope, loanId);
}

/** What the reader opened: new terms to name, or the other side's to agree
 *  to as they are. */
interface OpenForm {
  side: ChangeSide;
  accept: ChangeTerms | null;
}

/** Whether a step on the loan is open or in flight, so the page keeps the
 *  card on screen until the reader closes the finish card. */
export function useChangeHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const key = changeKey(flowScope, loanId);
  const entry = useTxEntry(key);
  const [form] = useStoredValue<OpenForm>(`${key}:open`);
  const [step] = useStoredValue<ChangeStep>(`${key}:step`);
  return form !== null || step !== null || holdsFlow(entry.phase);
}

interface ChangeCardProps {
  loanId: bigint;
  loan: LoanDetails;
  /** The sides this wallet holds. */
  sides: readonly ChangeSide[];
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
}

const SIDE_KEY: Readonly<Record<ChangeSide, CopyKey>> = { borrower: 'changeTerms.sideBorrower', lender: 'changeTerms.sideLender' };

/**
 * #4192 — change a running loan's terms by agreement. To the holder of
 * either side it states both sides' agreements as the chain has them now,
 * then offers the step that fits: name new terms, agree to the other side's,
 * complete a change both agreed to, or take an agreement back. Taking one
 * back stays offered while the loan takes no change.
 */
export function ChangeCard({ loanId, loan, sides, chain, own, meta }: ChangeCardProps) {
  const copy = useCopy();
  const { text } = copy;
  const diamond = chain.diamondAddress as Hex;
  const flowScope = useFlowScope();
  const key = changeKey(flowScope, loanId);
  const read = useOwnRead(['position', 'changeTerms', diamond, loanId.toString()], (c) => readChangeCard(c, diamond, loanId, loan.interestRateBps), { perBlock: true });
  const [form, setForm] = useStoredValue<OpenForm>(`${key}:open`);
  const [step, setStep] = useStoredValue<ChangeStep>(`${key}:step`);
  const [, setInput] = useStoredValue<ChangeInput>(`${key}:input`);
  const identity = reviewIdentity(own);

  const close = () => {
    setStep(null);
    setForm(null);
    setInput(null);
  };

  return (
    <section className="home-section position-facts" aria-labelledby="position-change-terms" data-testid="position-change-terms">
      <h2 id="position-change-terms">{text('changeTerms.cardTitle')}</h2>
      <p className="tier-b">{text('changeTerms.lead')}</p>
      {step !== null ? (
        <ChangeFlow loanId={loanId} chain={chain} own={own} meta={meta} step={step} onChange={() => setStep(null)} onClose={close} />
      ) : form !== null ? (
        <ChangeForm
          flowKey={key}
          identity={identity}
          loanId={loanId}
          loan={loan}
          side={form.side}
          accept={form.accept}
          own={own}
          diamond={diamond}
          meta={meta}
          onReview={setStep}
          onCancel={close}
        />
      ) : (
        <ReadState read={read}>
          {(data) => (
            <>
              <dl className="facts">
                {(['borrower', 'lender'] as const).map((s) => (
                  <AgreementFact key={s} side={s} agreement={data.agreements[s]} mine={sides.includes(s)} />
                ))}
              </dl>
              {(standsOpen(data.agreements.borrower) || standsOpen(data.agreements.lender)) && <p className="tier-a">{text('changeTerms.endsOnMove')}</p>}
              {data.closed !== null && (
                <p className="tier-a" data-testid="change-closed" data-code={data.closed.code}>
                  {changeRefusalText(data.closed, sides[0] ?? 'borrower', copy)}
                </p>
              )}
              {sides.map((side) => (
                <SideSteps
                  key={side}
                  mine={data.agreements[side]}
                  other={data.agreements[otherSide(side)]}
                  ready={readyToRun(data.agreements)}
                  open={data.closed === null}
                  onName={() => setForm({ side, accept: null })}
                  onAccept={(accept) => setForm({ side, accept })}
                  onRun={() => setStep({ action: 'run', side })}
                  onWithdraw={() => setStep({ action: 'withdraw', side })}
                />
              ))}
            </>
          )}
        </ReadState>
      )}
      <WhyLink summaryKey="changeTerms.whySummary" detailKey="changeTerms.why" />
    </section>
  );
}

const STANDING_KEY: Readonly<Record<SideAgreement['standing'], CopyKey>> = {
  none: 'changeTerms.standingNone',
  waiting: 'changeTerms.standingWaiting',
  counts: 'changeTerms.standingCounts',
  ended: 'changeTerms.standingEnded',
  unknown: 'changeTerms.standingUnknown',
};

function AgreementFact({ side, agreement, mine }: { side: ChangeSide; agreement: SideAgreement | null; mine: boolean }) {
  const copy = useCopy();
  const { text, format } = copy;
  return (
    <>
      <dt>{format(mine ? 'changeTerms.agreementYours' : 'changeTerms.agreementTheirs', { side: text(SIDE_KEY[side]) })}</dt>
      <dd data-testid={`change-agreement-${side}`} data-standing={agreement?.standing ?? 'none'}>
        {agreement === null
          ? text('changeTerms.standingNone')
          : standsOpen(agreement)
            ? `${termsLine(agreement, copy)} ${format(STANDING_KEY[agreement.standing], { from: formatUtc(agreement.countsFrom), until: formatUtc(agreement.until) })}`
            : text(STANDING_KEY[agreement.standing])}
      </dd>
    </>
  );
}

/** The steps open to one side now. */
function SideSteps({
  mine,
  other,
  ready,
  open,
  onName,
  onAccept,
  onRun,
  onWithdraw,
}: {
  mine: SideAgreement | null;
  other: SideAgreement | null;
  ready: boolean;
  open: boolean;
  onName: () => void;
  onAccept: (t: ChangeTerms) => void;
  onRun: () => void;
  onWithdraw: () => void;
}) {
  const { text } = useCopy();
  const stands = standsOpen(mine);
  const offered = standsOpen(other) && !(stands && sameTerms(mine, other)) ? { rateBps: other.rateBps, addedDays: other.addedDays } : null;
  return (
    <div className="position-action-row">
      {open && ready && (
        <button type="button" className="btn btn-primary" onClick={onRun} data-testid="change-run">
          {text('changeTerms.run')}
        </button>
      )}
      {open && offered !== null && (
        <button type="button" className="btn btn-primary" onClick={() => onAccept(offered)} data-testid="change-accept">
          {text('changeTerms.accept')}
        </button>
      )}
      {open && (
        <button type="button" className="btn" onClick={onName} data-testid="change-open">
          {text(stands || offered !== null ? 'changeTerms.nameOther' : 'changeTerms.name')}
        </button>
      )}
      {stands && (
        <button type="button" className="btn" onClick={onWithdraw} data-testid="change-withdraw">
          {text('changeTerms.withdraw')}
        </button>
      )}
    </div>
  );
}

const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const keyOf = (s: ChangeStep) => JSON.stringify(s, big);

/** The review and the transaction of one step. */
function ChangeFlow({ loanId, chain, own, meta, step, onChange, onClose }: { loanId: bigint; chain: SupportedChain; own: OwnStateClient; meta: TokenMetaMap | null; step: ChangeStep; onChange: () => void; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = changeKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<ChangeReview>(`${flowKey}:review`);
  const [far, setFar] = useStoredValue<boolean>(`${flowKey}:far`);
  const farConfirmed = far === true;
  const [loadError, setLoadError] = useState<string | null>(null);
  const setNote = useTxNote(flowKey);
  const same = (r: ChangeReview | null) => r !== null && r.loanId === loanId && keyOf(r.step) === keyOf(step);
  const amountOf = (r: ChangeReview) => (v: bigint, exact?: boolean) =>
    exact ? exactTokenAmount(v, r.loan.principalAsset, meta, format) : tokenAmount(v, r.loan.principalAsset, meta, format);
  const read = (s: ChangeStep, id: string) => readChangeReview(own, diamond, loanId, s, id);
  const stopped = (reason: string): never => {
    throw new StatedRefusal({ code: 'ChangeTermsStopped', reason, reopensAt: null, remedy: null });
  };

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no change under review');
      const r = review;
      const total = changePrompts(r);
      let n = 0;
      const say = (what: string) => setNote(format('flow.stepOf', { n: String(++n), total: String(total), what }));
      let proof: VaultProof | null = null;
      if (r.step.action === 'agree') {
        // The side signs exactly the reviewed terms and limits, in its own
        // vault's domain; the signature moves nothing.
        let deadline: bigint;
        try {
          deadline = await readValidUntil(own, 'agreeLoanChange');
        } catch (e) {
          return stopped(format('flow.unreadable', { reason: refusalFromError(e).reason }));
        }
        const proved = await proveChange(
          {
            chainId: chain.chainId,
            readVault: async () => (await own.read((c) => readCommitVault(c, diamond, account))).value,
            say: () => say(text('vaultCommit.stepSign')),
            sign: (typed) => signTypedDataFor(config, chain.chainId, { account, ...typed }),
          },
          agreementOf(r, farConfirmed),
          deadline,
        );
        if (proved.kind === 'no-vault') return stopped(format('vaultCommit.noVault', { reason: refusalFromError(proved.error).reason }));
        if (proved.kind === 'not-signed') return stopped(format('changeTerms.notSent', { reason: refusalFromError(proved.error).reason }));
        proof = proved.proof;
      }
      const call = changeCall(r, farConfirmed, proof);
      // The dry run: the protocol's own verdict on exactly this call, now.
      const dry = await askThrough(own, async (c) => (await c.simulateContract({ address: diamond, ...call, account } as never)) as { result: unknown });
      if (dry.kind === 'reverted') return stopped(format('changeTerms.dryRunRefused', { reason: changeRefusalText(refusalFromError(dry.error), r.step.side, copy) }));
      if (dry.kind === 'unreadable') return stopped(format('flow.unreadable', { reason: dry.reason }));
      // Whether the step changes the loan at once is part of what was
      // reviewed: an answer that differs goes back to the review unsent.
      if (r.step.action === 'agree' && r.dryRun.kind === 'passes' && dry.value.result !== r.dryRun.changes) return stopped(text('changeTerms.movedWhen'));
      say(text('changeTerms.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account } as never);
      } catch (e) {
        throw stoppedSend('ChangeTermsStopped', e, (reason) => format('changeTerms.notSent', { reason }));
      }
    },
    unwind: async () => null,
    measure: async (receipt) => (review ? measureChange(review, receipt.logs, diamond, amountOf(review), copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await read(step, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      if (mounted.current) setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  useReviewRefresh<ChangeReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && same(review),
    review,
    read: (before) => read(before.step, before.identity),
    sameSubject: (a, b) => a.loanId === b.loanId && keyOf(a.step) === keyOf(b.step),
    changed: (before, next) => changeMoved(before, next, copy),
    setReview,
    tx,
    // A confirmation of a far rate was given on figures that have moved.
    clearConsent: setFar,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (!same(review) || review?.identity !== identity) {
      setReview(null);
      setFar(null);
      let live = true;
      read(step, identity).then(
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
    // Opened once per loan and step; the tracker and the stored review carry
    // the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, keyOf(step)]);

  const stopsOf = (r: ChangeReview) => changeStops(r, account, farConfirmed, (v) => amountOf(r)(v), copy);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: ChangeReview;
    try {
      next = await read(review.step, review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = changeMoved(review, next, copy);
    if (current()) {
      setReview(next);
      if (what !== null) setFar(null);
    }
    if (what !== null) return { kind: 'changed', what };
    const stops = stopsOf(next);
    if (stops.length > 0) return { kind: 'refused', refusal: { code: stops[0]!.code, reason: stops[0]!.reason, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const leave = (then: () => void) => {
    setReview(null);
    setFar(null);
    setNote(null);
    reviewOpened.current = false;
    then();
  };

  const stops = review ? stopsOf(review) : [];
  const gate = review
    ? {
        ready: stops.length === 0,
        node: (
          <div className="repay-gate" data-testid="change-gate">
            {review.step.action === 'agree' && review.band !== null && review.preview !== null && (
              <FarRateConfirm
                band={review.band}
                side={review.step.side}
                asset={meta?.[review.loan.principalAsset.toLowerCase()]?.symbol ?? shortAddress(review.loan.principalAsset)}
                durationDays={Number(daysLeft(review.preview.dueAfter, review.now))}
                confirmed={farConfirmed}
                onConfirm={(yes) => setFar(yes ? true : null)}
                act="change"
              />
            )}
            {/* The confirmation above already says that it is still needed. */}
            {stops.filter((s) => s.code !== 'ChangeTerms:rateFar').map((s) => (
              <Notice key={s.code} tone="danger" tier="A">
                <span data-testid="change-stop" data-code={s.code}>
                  {s.reason}
                </span>
              </Notice>
            ))}
            <button
              type="button"
              className="btn btn-link"
              onClick={() => {
                tx.reset();
                leave(review.step.action === 'agree' ? onChange : onClose);
              }}
              data-testid="change-back"
            >
              {text(review.step.action === 'agree' ? 'changeTerms.backToForm' : 'changeTerms.backToCard')}
            </button>
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? shortAddress(a), decimals: m.decimals } : null;
  };

  return (
    <div className="repay-loan" data-testid="change-panel" data-far={review ? String(isFar(review)) : undefined}>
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
        receipt={review ? changeReceipt(review, amountOf(review), copy) : null}
        recheck={recheck}
        describeAsset={describeAsset}
        explorer={chain.blockExplorer}
        next={null}
        gate={gate}
        onClose={() => leave(onClose)}
      />
    </div>
  );
}

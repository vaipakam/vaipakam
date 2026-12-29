import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useConfig } from 'wagmi';
import { Link } from 'react-router-dom';
import { erc20Abi } from 'viem';
import { formatHealthFactor, parseHealthFactor, topUpSteps, type TopUpSteps } from '@vaipakam/lib/basketTopUp';
import { readBasketTopUp, type BasketTopUpRead } from '@vaipakam/lib/basketTopUpRead';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import {
  blockerCode,
  closedText,
  measureTopUp,
  readTopUpReview,
  reviewFund,
  runNowText,
  sameBorrowingNow,
  topUpBlockers,
  topUpCall,
  topUpChanged,
  topUpPromptCount,
  topUpReceipt,
  type TopUpAction,
  type TopUpChoice,
  type TopUpReview,
  type TopUpWords,
} from '../../shared/basketTopUp/review';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import { proveReserve } from '../../shared/basketTopUp/reserveCommit';
import { parseAmount } from '../../shared/post/postModel';
import { readCommitVault, type VaultProof } from '../../shared/post/vaultCommit';
import { ReadState } from '../../shared/positions/PositionSections';
import { exactTokenAmount, tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { allowanceFigure } from '../../shared/repay/approvalCap';
import { allowanceSteps } from '../../shared/tx/approval';
import { allowanceMoved, approvalFlow } from '../../shared/tx/approvalFlow';
import { cleanUpLeg } from '../../shared/tx/cleanUp';
import { readValidUntil } from '../../shared/tx/deadline';
import { sendWrite } from '../../shared/tx/send';
import { askAfter } from '../../shared/tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { signTypedDataFor } from '../../shared/tx/walletGuard';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { FormField } from '../../shared/ui/FormField';
import { Notice } from '../../shared/ui/Notice';
import { shortAddress } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** The store key the basket top-up on one loan keeps its state under. */
export function basketTopUpKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.basketTopUp', scope, loanId);
}

/** Whether a step on the loan is chosen or in flight, so the page keeps the
 *  card on screen until the reader closes the finish card. */
export function useBasketTopUpHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const key = basketTopUpKey(flowScope, loanId);
  const entry = useTxEntry(key);
  const [action] = useStoredValue<TopUpAction>(`${key}:action`);
  return action !== null || holdsFlow(entry.phase);
}

interface BasketTopUpCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  /** The borrower position's holder, as the page read it. */
  borrowerHolder: Hex | null;
  /** The loan is open (status Active). */
  active: boolean;
  lendingAsset: Hex;
}

/** The order the steps are offered in: the order an owner takes them. */
const ACTIONS: readonly TopUpAction[] = ['leg', 'fund', 'arm', 'clear', 'withdraw'];

const ACTION_KEY: Readonly<Record<TopUpAction, CopyKey>> = {
  leg: 'basketTopUp.actionLeg',
  fund: 'basketTopUp.actionFund',
  arm: 'basketTopUp.actionArm',
  clear: 'basketTopUp.actionClear',
  withdraw: 'basketTopUp.actionWithdraw',
};

function words(meta: TokenMetaMap | null, format: ReturnType<typeof useCopy>['format']): TopUpWords {
  return {
    amount: (asset, v, exact) => (exact ? exactTokenAmount(v, asset, meta, format) : tokenAmount(v, asset, meta, format)),
    symbol: (asset) => meta?.[asset.toLowerCase()]?.symbol ?? shortAddress(asset),
  };
}

/**
 * #4537 A4 — the standing collateral top-up on a basket loan. It states, as
 * read at one block, the loan's assets (and which the protocol prices), the
 * asset its collateral reserve holds, what is reserved, the top-up levels
 * and what a top-up run now would move. The owner then takes one step at a
 * time, one decision per screen: choose the step, choose its one input,
 * review, sign. Every step is dry-run before the wallet opens and measured
 * from the transaction's own record. A loan with one collateral asset shows
 * nothing here.
 */
export function BasketTopUpCard({ loanId, chain, own, borrowerHolder, active, lendingAsset }: BasketTopUpCardProps) {
  const { text } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const flowScope = useFlowScope();
  const key = basketTopUpKey(flowScope, loanId);
  const wallet = own.account;
  const holds = borrowerHolder !== null && borrowerHolder.toLowerCase() === wallet.toLowerCase();
  const read = useOwnRead(
    ['position', 'basketTopUp', diamond, loanId.toString(), holds, active],
    (c) => readBasketTopUp({ client: c, diamond }, { loanId, wallet, holdsBorrowerPosition: holds, active, lendingAsset }),
    { perBlock: true },
  );
  const legs = (read.data?.facts.legs ?? []).map((l) => l.asset as Hex);
  const meta = useTokenMeta(legs).data ?? null;
  const [action, setAction] = useStoredValue<TopUpAction>(`${key}:action`);
  const [choice, setChoice] = useStoredValue<TopUpChoice>(`${key}:choice`);
  const entry = useTxEntry(key);
  const held = action !== null || holdsFlow(entry.phase);
  // A single-collateral loan: no card, unless a step is still under way.
  if (!held && read.state === 'ready' && read.data === null) return null;
  // Nothing the reader could do and nothing reserved for them: no card.
  if (!held && read.data !== null && !holds && read.data.facts.reserved === 0n) return null;
  if (!held && read.state !== 'failed' && read.data === null) return null;

  const close = () => {
    setChoice(null);
    setAction(null);
  };

  return (
    <section className="home-section position-facts" aria-labelledby="position-basket-topup" data-testid="position-basket-topup">
      <h2 id="position-basket-topup">{text('basketTopUp.sectionTitle')}</h2>
      <ReadState read={read}>
        {(data) => (data === null ? null : <Facts data={data} meta={meta} />)}
      </ReadState>
      {read.data && read.data.facts.borrowingId === 0n && (
        // The borrowing is read through the loan, which names it only while the
        // loan counts in it; the claims list finds the reserve whatever the
        // loan's state (#4537 A4).
        <p className="tier-b" data-testid="basket-topup-reserves-in-claims">
          {text('basketTopUp.reservesInClaims')} <Link to="/claims">{text('basketTopUp.reservesInClaimsLink')}</Link>
        </p>
      )}
      {read.data && action === null && <Chooser steps={topUpSteps(read.data.facts, wallet)} onChoose={(a) => (a === 'clear' || a === 'withdraw' ? (setChoice({ action: a }), setAction(a)) : setAction(a))} />}
      {read.data && action !== null && choice === null && (
        <StepInput action={action} data={read.data} steps={topUpSteps(read.data.facts, wallet)} meta={meta} own={own} onChosen={setChoice} onCancel={close} />
      )}
      {action !== null && choice !== null && (
        <TopUpFlow loanId={loanId} chain={chain} own={own} meta={meta} choice={choice} onChange={() => (choice.action === 'clear' || choice.action === 'withdraw' ? close() : setChoice(null))} onClose={close} />
      )}
      <WhyLink summaryKey="basketTopUp.whySummary" detailKey="basketTopUp.why" />
    </section>
  );
}

/** What the card states, read at one block. */
function Facts({ data, meta }: { data: BasketTopUpRead; meta: TokenMetaMap | null }) {
  const copy = useCopy();
  const { text, format } = copy;
  const f = data.facts;
  const w = words(meta, format);
  const leg = f.reserveLeg as Hex | null;
  const runNow = runNowText(data, leg, w, copy);
  return (
    <dl className="facts" data-testid="basket-topup-facts">
      <dt>{text('basketTopUp.factLegs')}</dt>
      <dd>
        <ul>
          {f.legs.map((l) => (
            <li key={l.asset} data-testid="basket-topup-leg" data-priced={String(l.priced)}>
              {format('basketTopUp.legLine', {
                amount: w.amount(l.asset as Hex, l.amount, false),
                priced: text(l.priced === true ? 'basketTopUp.priced' : l.priced === false ? 'basketTopUp.unpriced' : 'basketTopUp.pricedUnread'),
              })}
            </li>
          ))}
        </ul>
      </dd>
      <dt>{text('basketTopUp.rowBorrowing')}</dt>
      <dd>{f.borrowingId === 0n ? text('basketTopUp.noBorrowing') : format('basketTopUp.borrowingId', { id: f.borrowingId.toString() })}</dd>
      <dt>{text('basketTopUp.rowLeg')}</dt>
      <dd>{leg === null ? text('basketTopUp.noLegNamed') : w.symbol(leg)}</dd>
      <dt>{text('basketTopUp.rowReserved')}</dt>
      <dd data-testid="basket-topup-reserved">{leg === null ? text('basketTopUp.nothingReserved') : w.amount(leg, f.reserved, false)}</dd>
      <dt>{text('basketTopUp.rowLevelsNow')}</dt>
      <dd>{f.triggerHf === 0n ? text('basketTopUp.levelsOff') : format('basketTopUp.levels', { trigger: formatHealthFactor(f.triggerHf), target: formatHealthFactor(f.targetHf) })}</dd>
      {runNow !== null && (
        <>
          <dt>{text('basketTopUp.rowRunNow')}</dt>
          <dd data-testid="basket-topup-run-now">{runNow}</dd>
        </>
      )}
    </dl>
  );
}

/** Step one: which step to take. A closed step says why and is not offered. */
function Chooser({ steps, onChoose }: { steps: TopUpSteps; onChoose: (a: TopUpAction) => void }) {
  const copy = useCopy();
  const { text } = copy;
  return (
    <div data-testid="basket-topup-chooser">
      {ACTIONS.map((a) => {
        const s = steps[a];
        return s.open ? (
          <button key={a} type="button" className="btn" onClick={() => onChoose(a)} data-testid={`basket-topup-open-${a}`}>
            {text(ACTION_KEY[a])}
          </button>
        ) : (
          <p key={a} className="tier-b" data-testid={`basket-topup-closed-${a}`} data-why={s.why}>
            {text(ACTION_KEY[a])}: {closedText(s.why, copy)}
          </p>
        );
      })}
    </div>
  );
}

/** Step two: the step's one input. */
function StepInput({
  action,
  data,
  steps,
  meta,
  own,
  onChosen,
  onCancel,
}: {
  action: TopUpAction;
  data: BasketTopUpRead;
  steps: TopUpSteps;
  meta: TokenMetaMap | null;
  own: OwnStateClient;
  onChosen: (c: TopUpChoice) => void;
  onCancel: () => void;
}) {
  const { text, format } = useCopy();
  const [asked, setAsked] = useState(false);
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [balance, setBalance] = useState<bigint | null | undefined>(undefined);
  const leg = data.facts.reserveLeg as Hex | null;
  const w = words(meta, format);
  useEffect(() => {
    if (action !== 'fund' || leg === null) return;
    let live = true;
    own
      .read((c) => c.readContract({ address: leg, abi: erc20Abi, functionName: 'balanceOf', args: [own.account] }) as Promise<bigint>)
      .then(
        (x) => live && setBalance(x.value),
        () => live && setBalance(null),
      );
    return () => {
      live = false;
    };
  }, [own, leg, action]);

  const decimals = leg === null ? null : (meta?.[leg.toLowerCase()]?.decimals ?? null);
  let error: string | null = null;
  let picked: TopUpChoice | null = null;
  if (action === 'leg') {
    const choice = steps.legChoices.find((l) => l.asset.toLowerCase() === first.toLowerCase());
    if (choice) picked = { action: 'leg', asset: choice.asset as Hex };
    else error = text('basketTopUp.pickLeg');
  } else if (action === 'fund') {
    if (decimals === null) error = text('addColl.decimalsUnread');
    else {
      const p = parseAmount(first, decimals);
      if (!p.ok) error = p.error === 'empty' || p.error === 'zero' ? text('basketTopUp.amountZero') : text('request.errInvalid');
      else if (typeof balance === 'bigint' && p.value > balance) error = format('addColl.amountOver', { balance: w.amount(leg!, balance, false) });
      else picked = { action: 'fund', amount: p.value };
    }
  } else if (action === 'arm') {
    const trigger = parseHealthFactor(first);
    const target = parseHealthFactor(second);
    if (trigger === null || target === null) error = text('basketTopUp.levelsInvalid');
    else picked = { action: 'arm', trigger, target };
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAsked(true);
    if (picked !== null) onChosen(picked);
  };

  const b = data.bounds;
  return (
    <form className="partial-form" onSubmit={submit} noValidate data-testid={`basket-topup-form-${action}`}>
      <h3>{text(ACTION_KEY[action])}</h3>
      {action === 'leg' && (
        <fieldset className="choice-group">
          <legend>{text('basketTopUp.pickLegLabel')}</legend>
          {steps.legChoices.map((l) => (
            <label className="choice" key={l.asset}>
              <input type="radio" name="basket-topup-leg" checked={first.toLowerCase() === l.asset.toLowerCase()} onChange={() => setFirst(l.asset)} data-testid="basket-topup-leg-choice" />
              <span>{w.symbol(l.asset as Hex)}</span>
            </label>
          ))}
          <p className="tier-b">{text('basketTopUp.pickLegHint')}</p>
          {asked && error !== null && <p className="tier-b notice-warn">{error}</p>}
        </fieldset>
      )}
      {action === 'fund' && leg !== null && (
        <FormField
          label={format('basketTopUp.amountLabel', { symbol: w.symbol(leg) })}
          hint={typeof balance === 'bigint' ? format('addColl.amountHint', { balance: w.amount(leg, balance, false) }) : text('addColl.amountHintUnread')}
          error={asked || (first !== '' && error !== text('basketTopUp.amountZero')) ? error : null}
        >
          {({ id, describedBy, invalid }) => (
            <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={first} onChange={(e) => setFirst(e.target.value)} data-testid="basket-topup-amount" />
          )}
        </FormField>
      )}
      {action === 'arm' && (
        <>
          <FormField label={text('basketTopUp.rowTrigger')} hint={format('basketTopUp.triggerHint', { min: formatHealthFactor(b.triggerMinHf), max: formatHealthFactor(b.triggerMaxHf) })} error={asked ? error : null}>
            {({ id, describedBy, invalid }) => (
              <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={first} onChange={(e) => setFirst(e.target.value)} data-testid="basket-topup-trigger" />
            )}
          </FormField>
          <FormField label={text('basketTopUp.rowTarget')} hint={format('basketTopUp.targetHint', { margin: formatHealthFactor(b.minMarginHf), max: formatHealthFactor(b.targetMaxHf) })}>
            {({ id, describedBy, invalid }) => (
              <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={second} onChange={(e) => setSecond(e.target.value)} data-testid="basket-topup-target" />
            )}
          </FormField>
        </>
      )}
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={action === 'fund' && balance === undefined} data-testid="basket-topup-review">
          {text('addColl.review')}
        </button>
        <button type="button" className="btn" onClick={onCancel} data-testid="basket-topup-cancel">
          {text('flow.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Step three: the review and the transaction, for one chosen step. */
function TopUpFlow({
  loanId,
  chain,
  own,
  meta,
  choice,
  onChange,
  onClose,
}: {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  choice: TopUpChoice;
  onChange: () => void;
  onClose: () => void;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = basketTopUpKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<TopUpReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const w = words(meta, format);
  /** The approval this flow made and has not yet seen used or put back. */
  const approvalLeft = useRef<{ token: Hex; prior: bigint; amount: bigint; since: bigint | null } | null>(null);
  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const { readAllowance, allowanceIo, approveExactly, putBack } = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });
  const same = (r: TopUpReview | null) => r !== null && r.loanId === loanId && JSON.stringify(r.choice, big) === JSON.stringify(choice, big);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no top-up step under review');
      const r = review;
      const total = topUpPromptCount(r);
      let n = 0;
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++n), total: String(total), what }));
      approvalLeft.current = null;
      let approved = false;
      let since: bigint | null = null;
      let prior = 0n;
      const asset = r.read?.facts.reserveLeg as Hex | null | undefined;
      if (r.choice.action === 'fund') {
        if (!asset) throw new Error('no reserve asset under review');
        const amount = r.choice.amount;
        const io = allowanceIo(asset, (v, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('basketTopUp.stepApprove', { amount: exact(asset, v) })));
        // The allowance is read again now: it is what a stop puts back and
        // what the review stated.
        prior = await readAllowance(asset);
        if (prior !== r.allowance) throw allowanceMoved(copy);
        const steps = prior >= amount ? [] : await allowanceSteps(io, prior, amount);
        if (steps.length !== r.approvalSteps) throw allowanceMoved(copy);
        approved = steps.length > 0;
        if (approved) {
          since = await approveExactly(io, asset, amount, prior);
          approvalLeft.current = { token: asset, prior, amount, since };
        }
      }
      // What was approved is put back by the tracker, on every ending.
      const stop = (reason: string): never => {
        throw stopped('BasketTopUpStopped', reason);
      };
      // The step acts on the borrowing the review names, so the loan's place
      // in it is asked again before the wallet signs or sends anything on it.
      let sameBorrowing: boolean;
      try {
        sameBorrowing = (await own.read((c) => sameBorrowingNow(c, diamond, r))).value;
      } catch (e) {
        return stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));
      }
      if (!sameBorrowing) return stop(text('basketTopUp.borrowingMoved'));
      // Adding carries the owner's `Reserve` commitment (#3379 B3 part
      // 2c-3a): the wallet signs exactly the named token and amount, in its
      // vault's own domain, good until the deadline and once. It moves
      // nothing.
      let proof: VaultProof | null = null;
      const fund = reviewFund(r);
      if (fund !== null) {
        let deadline: bigint;
        try {
          deadline = await readValidUntil(own, 'fundReserve');
        } catch (e) {
          return stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));
        }
        const proved = await proveReserve(
          {
            chainId: chain.chainId,
            readVault: async () => (await own.read((c) => readCommitVault(c, diamond, account))).value,
            say: () => say(text('vaultCommit.stepSign')),
            sign: (typed) => signTypedDataFor(config, chain.chainId, { account, ...typed }),
          },
          fund,
          deadline,
        );
        if (proved.kind === 'no-vault') return stop(format('vaultCommit.noVault', { reason: refusalFromError(proved.error).reason }));
        if (proved.kind === 'not-signed') return stop(format('basketTopUp.notSent', { reason: refusalFromError(proved.error).reason }));
        proof = proved.proof;
      }
      const call = topUpCall(r, account, proof);
      // The dry run: the protocol's own verdict on this step, now.
      const dry = await askAfter(own, since, (c, blockNumber) => c.simulateContract({ address: diamond, ...call, account, blockNumber } as never));
      if (dry.kind === 'reverted') return stop(format('basketTopUp.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      say(text('basketTopUp.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account } as never);
      } catch (e) {
        throw stoppedSend('BasketTopUpStopped', e, (reason) => format('basketTopUp.notSent', { reason }));
      }
    },
    // A sent step that did not take effect used none of the approval.
    approvalStands: () => approvalLeft.current !== null,
    unwind: async () => {
      const left = approvalLeft.current;
      approvalLeft.current = null;
      if (!left) return null;
      const after = await putBack(left.token, left.prior, left.amount, left.since);
      return cleanUpLeg(after, format('approval.legBack', { amount: allowanceFigure(left.prior, left.token, meta, copy) }));
    },
    measure: async (receipt) => {
      // A step that took effect used the whole approval it made.
      approvalLeft.current = null;
      return review ? measureTopUp(review, receipt.logs, diamond, account, w, copy) : [];
    },
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readTopUpReview(own, diamond, loanId, choice, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && same(review);
  useReviewRefresh<TopUpReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => readTopUpReview(own, diamond, before.loanId, before.choice, before.identity),
    sameSubject: (a, b) => a.loanId === b.loanId && JSON.stringify(a.choice, big) === JSON.stringify(b.choice, big),
    changed: (before, next) => topUpChanged(before, next, copy),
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
    if (!same(review) || review?.identity !== identity) {
      setReview(null);
      let live = true;
      readTopUpReview(own, diamond, loanId, choice, identity).then(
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
  }, [loanId, JSON.stringify(choice, big)]);

  const shortText = (r: TopUpReview) => (short: bigint) => {
    const asset = r.read?.facts.reserveLeg as Hex | null | undefined;
    return asset ? format('addColl.short', { amount: tokenAmount(short, asset, meta, format) }) : text('basketTopUp.balanceUnread');
  };

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: TopUpReview;
    try {
      next = await readTopUpReview(own, diamond, loanId, review.choice, review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = topUpChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = topUpBlockers(next, shortText(next), copy);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: blockerCode(next), reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const change = () => {
    tx.reset();
    setReview(null);
    setStep(null);
    onChange();
  };

  const blockers = review ? topUpBlockers(review, shortText(review), copy) : [];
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
            <button type="button" className="btn btn-link" onClick={change} data-testid="basket-topup-change">
              {text('basketTopUp.changeStep')}
            </button>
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
    <div className="repay-loan" data-testid="basket-topup-panel">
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
        publicQueue
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? topUpReceipt(review, w, copy) : null}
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

const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

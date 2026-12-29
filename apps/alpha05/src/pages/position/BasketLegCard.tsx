import { type FlowScope, flowKey, useFlowScope } from '../../shared/tx/flowKey';
import { Fragment, useEffect, useRef, useState, type FormEvent } from 'react';
import { erc20Abi } from 'viem';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import {
  amountReason,
  checkLegAmount,
  closedReason,
  legBlockers,
  legCall,
  legChanged,
  legPromptCount,
  legReceipt,
  measureLeg,
  readBasketLegs,
  readLegReview,
  readVaultSpendable,
  stepClosed,
  type BasketLegsRead,
  type LegAction,
  type LegChoice,
  type LegReview,
} from '../../shared/collateral/basketLeg';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import { ReadState } from '../../shared/positions/PositionSections';
import { parseAmount } from '../../shared/post/postModel';
import { exactTokenAmount, tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { allowanceFigure } from '../../shared/repay/approvalCap';
import { allowanceSteps } from '../../shared/tx/approval';
import { allowanceMoved, approvalFlow } from '../../shared/tx/approvalFlow';
import { cleanUpLeg } from '../../shared/tx/cleanUp';
import { sendWrite } from '../../shared/tx/send';
import { askAfter } from '../../shared/tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { FormField } from '../../shared/ui/FormField';
import { Notice } from '../../shared/ui/Notice';
import { formatScaled, shortAddress } from '../../shared/ui/format';

type Hex = `0x${string}`;

/** The store key a basket loan's add or take-back keeps its state under. */
export function basketLegKey(scope: FlowScope, loanId: bigint): string {
  return flowKey('position.basketLeg', scope, loanId);
}

/** Whether a step is chosen or in flight, so the page keeps the card on
 *  screen until the reader closes the finish card. */
export function useBasketLegHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const key = basketLegKey(flowScope, loanId);
  const entry = useTxEntry(key);
  const [action] = useStoredValue<LegAction>(`${key}:action`);
  return action !== null || holdsFlow(entry.phase);
}

const ACTIONS: readonly LegAction[] = ['wallet', 'vault', 'back'];
const ACTION_KEY: Readonly<Record<LegAction, CopyKey>> = { wallet: 'basketLeg.actionWallet', vault: 'basketLeg.actionVault', back: 'basketLeg.actionBack' };

interface BasketLegCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
}

/**
 * #4537 — the collateral of a basket loan, for the holder of its borrower
 * position: what the loan holds of each asset and the most of it that can be
 * taken back now, then one step at a time, one decision per screen: what to
 * do, which asset, how much, review, sign. Every step is dry-run before the
 * wallet opens and measured from the transaction's own record.
 */
export function BasketLegCard({ loanId, chain, own }: BasketLegCardProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const diamond = chain.diamondAddress as Hex;
  const flowScope = useFlowScope();
  const key = basketLegKey(flowScope, loanId);
  const read = useOwnRead(['position', 'basketLegs', diamond, loanId.toString()], (c) => readBasketLegs(c, diamond, loanId), { perBlock: true });
  const meta = useTokenMeta((read.data?.legs ?? []).map((l) => l.asset)).data ?? null;
  const [action, setAction] = useStoredValue<LegAction>(`${key}:action`);
  const [asset, setAsset] = useStoredValue<Hex>(`${key}:asset`);
  const [amount, setAmount] = useStoredValue<bigint>(`${key}:amount`);
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  const amountOf = (a: Hex, v: bigint) => tokenAmount(v, a, meta, format);
  const close = () => {
    setAmount(null);
    setAsset(null);
    setAction(null);
  };

  return (
    <section className="home-section position-facts" aria-labelledby="position-basket-legs" data-testid="position-basket-legs">
      <h2 id="position-basket-legs">{text('basketLeg.sectionTitle')}</h2>
      <ReadState read={read}>
        {(data) =>
          data === null ? null : (
            <dl className="facts" data-testid="basket-legs-facts">
              {data.legs.map((l) => (
                <Fragment key={l.asset}>
                  <dt>{symbol(l.asset)}</dt>
                  <dd data-testid="basket-leg">{format(l.max === null ? 'basketLeg.legHeldUnread' : 'basketLeg.legHeld', { amount: amountOf(l.asset, l.amount), max: l.max === null ? '' : amountOf(l.asset, l.max) })}</dd>
                </Fragment>
              ))}
              <dt>{text('addColl.rowHfNow')}</dt>
              <dd>{data.healthFactor === null ? text('receipt.unknown') : formatScaled(data.healthFactor)}</dd>
            </dl>
          )
        }
      </ReadState>
      {read.data && action === null && <Chooser data={read.data} wallet={own.account} onChoose={setAction} />}
      {read.data && action !== null && asset === null && amount === null && (
        <PickAsset action={action} data={read.data} symbol={symbol} amountOf={amountOf} onChosen={setAsset} onCancel={close} />
      )}
      {read.data && action !== null && asset !== null && amount === null && (
        <PickAmount action={action} asset={asset} data={read.data} meta={meta} own={own} diamond={diamond} onChosen={setAmount} onBack={() => setAsset(null)} onCancel={close} />
      )}
      {action !== null && asset !== null && amount !== null && (
        <LegFlow loanId={loanId} chain={chain} own={own} meta={meta} choice={{ action, asset, amount }} onChange={() => setAmount(null)} onClose={close} />
      )}
      <WhyLink summaryKey="basketLeg.whySummary" detailKey="basketLeg.why" />
    </section>
  );
}

/** Step one: what to do. A closed step says why and is not offered; one
 *  reason both ways of adding share is said once. */
function Chooser({ data, wallet, onChoose }: { data: BasketLegsRead; wallet: Hex; onChoose: (a: LegAction) => void }) {
  const copy = useCopy();
  const steps = ACTIONS.map((a) => ({ a, why: stepClosed(data, a, wallet) }));
  const reasons = [...new Set(steps.flatMap(({ a, why }) => (why === null ? [] : [closedReason(why, a, data, copy)])))];
  return (
    <div data-testid="basket-leg-chooser">
      {steps.some((s) => s.why === null) && (
        <div className="position-action-row">
          {steps.map(({ a, why }) =>
            why === null ? (
              <button key={a} type="button" className="btn" onClick={() => onChoose(a)} data-testid={`basket-leg-open-${a}`}>
                {copy.text(ACTION_KEY[a])}
              </button>
            ) : null,
          )}
        </div>
      )}
      {reasons.map((r) => (
        <p key={r} className="tier-b" data-testid="basket-leg-closed">
          {r}
        </p>
      ))}
    </div>
  );
}

/** Step two: which of the loan's own assets. */
function PickAsset({
  action,
  data,
  symbol,
  amountOf,
  onChosen,
  onCancel,
}: {
  action: LegAction;
  data: BasketLegsRead;
  symbol: (a: Hex) => string;
  amountOf: (a: Hex, v: bigint) => string;
  onChosen: (a: Hex) => void;
  onCancel: () => void;
}) {
  const { text, format } = useCopy();
  const [picked, setPicked] = useState<Hex | null>(null);
  const [asked, setAsked] = useState(false);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAsked(true);
    if (picked !== null) onChosen(picked);
  };
  return (
    <form className="partial-form" onSubmit={submit} noValidate data-testid="basket-leg-form-asset">
      <h3>{text(ACTION_KEY[action])}</h3>
      <fieldset className="choice-group">
        <legend>{text(action === 'back' ? 'basketLeg.pickBack' : 'basketLeg.pickAdd')}</legend>
        {data.legs.map((l) => (
          <label className="choice" key={l.asset}>
            <input type="radio" name="basket-leg-asset" checked={picked === l.asset} onChange={() => setPicked(l.asset)} data-testid="basket-leg-choice" />
            <span>{format('basketLeg.choice', { symbol: symbol(l.asset), amount: amountOf(l.asset, l.amount) })}</span>
          </label>
        ))}
        {asked && picked === null && <p className="tier-b notice-warn">{text('basketLeg.pickOne')}</p>}
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" data-testid="basket-leg-next">
          {text('basketLeg.next')}
        </button>
        <button type="button" className="btn" onClick={onCancel} data-testid="basket-leg-cancel">
          {text('flow.cancel')}
        </button>
      </div>
    </form>
  );
}

/** Step three: how much, checked as it is typed against what the wallet or
 *  the vault has, or against the most the protocol lets go. */
function PickAmount({
  action,
  asset,
  data,
  meta,
  own,
  diamond,
  onChosen,
  onBack,
  onCancel,
}: {
  action: LegAction;
  asset: Hex;
  data: BasketLegsRead;
  meta: TokenMetaMap | null;
  own: OwnStateClient;
  diamond: Hex;
  onChosen: (v: bigint) => void;
  onBack: () => void;
  onCancel: () => void;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const [typed, setTyped] = useState('');
  const [asked, setAsked] = useState(false);
  const [funds, setFunds] = useState<bigint | null | undefined>(undefined);
  const m = meta?.[asset.toLowerCase()];
  const decimals = m?.decimals ?? null;
  const symbol = m?.symbol ?? shortAddress(asset);
  const amountText = (v: bigint) => tokenAmount(v, asset, meta, format);
  useEffect(() => {
    if (action === 'back') return;
    let live = true;
    own
      .read((c) => (action === 'vault' ? readVaultSpendable(c, diamond, own.account, asset) : (c.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [own.account] }) as Promise<bigint>)))
      .then(
        (x) => live && setFunds(x.value),
        () => live && setFunds(null),
      );
    return () => {
      live = false;
    };
  }, [own, action, asset, diamond]);
  const leg = data.legs.find((l) => l.asset.toLowerCase() === asset.toLowerCase());
  const limit = action === 'back' ? (leg?.max ?? null) : funds;

  const parsed = decimals === null ? null : parseAmount(typed, decimals);
  let error: string | null = null;
  let empty = false;
  if (parsed === null) error = text(action === 'back' ? 'takeBack.decimalsUnread' : 'addColl.decimalsUnread');
  else if (!parsed.ok) {
    empty = parsed.error === 'empty';
    error =
      parsed.error === 'empty' || parsed.error === 'zero'
        ? amountReason(action, { code: 'zero' }, amountText, copy)
        : parsed.error === 'invalid'
          ? text('request.errInvalid')
          : format('request.errDecimals', { symbol, decimals: String(decimals) });
  } else if (typeof limit === 'bigint') {
    // A limit that could not be read is checked again by the review.
    const why = checkLegAmount(action, parsed.value, limit, leg?.hold ?? null);
    if (why !== null) error = amountReason(action, why, amountText, copy);
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setAsked(true);
    if (error === null && parsed?.ok) onChosen(parsed.value);
  };
  const hint =
    typeof limit !== 'bigint'
      ? text(action === 'back' ? 'takeBack.amountHintUnread' : 'basketLeg.hintUnread')
      : action === 'back'
        ? format('takeBack.amountHint', { max: amountText(limit) })
        : format(action === 'wallet' ? 'addColl.amountHint' : 'basketLeg.vaultHint', { balance: amountText(limit) });
  return (
    <form className="partial-form" onSubmit={submit} noValidate data-testid="basket-leg-form-amount">
      <h3>{text(action === 'back' ? 'takeBack.formTitle' : 'addColl.formTitle')}</h3>
      <FormField label={format(action === 'back' ? 'takeBack.amountLabel' : 'addColl.amountLabel', { symbol })} hint={hint} error={parsed === null || asked || !empty ? error : null}>
        {({ id, describedBy, invalid }) => (
          <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={typed} disabled={decimals === null} onChange={(e) => setTyped(e.target.value)} data-testid="basket-leg-amount" />
        )}
      </FormField>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={decimals === null || limit === undefined} data-testid="basket-leg-review">
          {text('addColl.review')}
        </button>
        <button type="button" className="btn" onClick={onBack} data-testid="basket-leg-back">
          {text('basketLeg.changeAsset')}
        </button>
        <button type="button" className="btn" onClick={onCancel} data-testid="basket-leg-cancel">
          {text('flow.cancel')}
        </button>
      </div>
    </form>
  );
}

/** The review and the transaction, for one chosen step. */
function LegFlow({
  loanId,
  chain,
  own,
  meta,
  choice,
  onChange,
  onClose,
}: BasketLegCardProps & { meta: TokenMetaMap | null; choice: LegChoice; onChange: () => void; onClose: () => void }) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress as Hex;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowScope = useFlowScope();
  const flowKey = basketLegKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<LegReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const amountOf = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);
  const symbol = (a: Hex) => meta?.[a.toLowerCase()]?.symbol ?? shortAddress(a);
  /** The approval this flow made and has not yet seen used or put back. */
  const approvalLeft = useRef<{ token: Hex; prior: bigint; amount: bigint; since: bigint | null } | null>(null);
  const { readAllowance, allowanceIo, approveExactly, putBack } = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });
  const sameChoice = (a: LegChoice, b: LegChoice) => a.action === b.action && a.amount === b.amount && a.asset.toLowerCase() === b.asset.toLowerCase();
  const mine = (r: LegReview | null) => r !== null && r.loanId === loanId && sameChoice(r.choice, choice);

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no step under review');
      const r = review;
      const { action, asset, amount } = r.choice;
      const total = legPromptCount(r);
      let n = 0;
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++n), total: String(total), what }));
      approvalLeft.current = null;
      let since: bigint | null = null;
      if (action === 'wallet') {
        const io = allowanceIo(asset, (v, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('addColl.stepApprove', { amount: exact(asset, v) })));
        // The allowance is read again now: it is what a stop puts back and
        // what the review stated.
        const prior = await readAllowance(asset);
        if (prior !== r.allowance) throw allowanceMoved(copy);
        const steps = prior >= amount ? [] : await allowanceSteps(io, prior, amount);
        if (steps.length !== r.approvalSteps) throw allowanceMoved(copy);
        if (steps.length > 0) {
          since = await approveExactly(io, asset, amount, prior);
          approvalLeft.current = { token: asset, prior, amount, since };
        }
      }
      // What was approved is put back by the tracker, on every ending.
      const stop = (reason: string): never => {
        throw stopped('BasketLegStopped', reason);
      };
      const call = legCall(loanId, r.choice);
      // The dry run: the protocol's own verdict on this step, now.
      const dry = await askAfter(own, since, (c, blockNumber) => c.simulateContract({ address: diamond, ...call, account, blockNumber } as never));
      if (dry.kind === 'reverted') return stop(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      say(text(action === 'back' ? 'takeBack.stepSend' : 'addColl.stepSend'));
      try {
        return await sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account } as never);
      } catch (e) {
        throw stoppedSend('BasketLegStopped', e, (reason) => format('basketTopUp.notSent', { reason }));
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
      return review ? measureLeg(review, receipt.logs, diamond, account, { amount: amountOf, exact }, copy) : [];
    },
    release: async () => null,
  });

  const mounted = useMounted();
  const load = async () => {
    try {
      const next = await readLegReview(own, diamond, loanId, choice, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      if (mounted.current) setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  useReviewRefresh<LegReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && mine(review),
    review,
    read: (before) => readLegReview(own, diamond, before.loanId, before.choice, before.identity),
    sameSubject: (a, b) => a.loanId === b.loanId && sameChoice(a.choice, b.choice),
    changed: (before, next) => legChanged(before, next, copy) !== null,
    setReview,
    onChanged: () => undefined,
  });

  const reviewOpened = useRef(false);
  useEffect(() => {
    if (tx.phase.kind !== 'idle' && tx.phase.kind !== 'review') return;
    if (tx.phase.kind === 'idle' && !reviewOpened.current) {
      reviewOpened.current = true;
      tx.review();
    }
    if (mine(review) && review?.identity === identity) return;
    setReview(null);
    let live = true;
    readLegReview(own, diamond, loanId, choice, identity).then(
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
    // Opened once per loan and step; the tracker and the stored review carry
    // the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, choice.action, choice.asset, choice.amount]);

  const blockersOf = (r: LegReview) => legBlockers(r, account, (v) => amountOf(r.choice.asset, v), copy);
  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: LegReview;
    try {
      next = await readLegReview(own, diamond, loanId, review.choice, review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = legChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = blockersOf(next);
    if (blockers.length === 0) return { kind: 'ok' };
    const code = next.dryRun !== null && typeof next.dryRun === 'object' ? next.dryRun.code : 'BasketLegBlocked';
    return { kind: 'refused', refusal: { code, reason: blockers[0]!, reopensAt: null, remedy: null } };
  };

  const change = () => {
    tx.reset();
    setReview(null);
    setStep(null);
    onChange();
  };
  const blockers = review ? blockersOf(review) : [];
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
            <button type="button" className="btn btn-link" onClick={change} data-testid="basket-leg-change">
              {text('addColl.changeAmount')}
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
    <div className="repay-loan" data-testid="basket-leg-panel">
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
        publicQueue={choice.action !== 'back'}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? legReceipt(review, { symbol, amount: amountOf }, copy) : null}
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

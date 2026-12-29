import { flowKey, type FlowScope, useFlowScope } from '../../shared/tx/flowKey';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useConfig } from 'wagmi';
import { refillLive, refillStatus, type RefillFacts } from '@vaipakam/lib/reserveRefillView';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { localToday } from '../../shared/autolend/autoLend';
import { useCopy } from '../../shared/copy/useCopy';
import { refusalFromError, StatedRefusal } from '../../shared/eligibility/refusal';
import { WhyLink } from '../../shared/help/WhyLink';
import { readCommitVault, type VaultProof } from '../../shared/post/vaultCommit';
import { ReadState } from '../../shared/positions/PositionSections';
import { exactTokenAmount, tokenAmount, useTokenMeta, type TokenMetaMap } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import {
  EMPTY_REFILL,
  hfText,
  inputFromRule,
  measureRefill,
  parseRefill,
  proveRefill,
  readRefill,
  readRefillReview,
  refillBlockers,
  refillCall,
  refillChanged,
  refillNowText,
  refillPrompts,
  refillReceipt,
  refillSet,
  refillShown,
  refusalText,
  REFILL_STEPS,
  ruleOpenings,
  statusText,
  type RefillChoice,
  type RefillField,
  type RefillInput,
  type RefillReview,
} from '../../shared/reserveRefill/refill';
import { readValidUntil } from '../../shared/tx/deadline';
import { sendWrite } from '../../shared/tx/send';
import { askThrough } from '../../shared/tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../../shared/tx/txStore';
import { useMounted, useReviewRefresh } from '../../shared/tx/useReviewRefresh';
import { useTrackedTx } from '../../shared/tx/useTrackedTx';
import { signTypedDataFor } from '../../shared/tx/walletGuard';
import { ActionFlow, reviewIdentity, type Recheck } from '../../shared/ui/ActionFlow';
import { FormField } from '../../shared/ui/FormField';
import { Notice } from '../../shared/ui/Notice';
import { formatSpan, formatUtc, shortAddress } from '../../shared/ui/format';
import { useWizard } from '../../shared/wizard/useWizard';
import type { WizardState } from '../../shared/wizard/wizardModel';
import { WizardButtons, WizardProgress, WizardStep } from '../../shared/wizard/WizardParts';

type Hex = `0x${string}`;

const cardKey = (scope: FlowScope, loanId: bigint) => flowKey('position.refillRule', scope, loanId);

/** Whether a step here is chosen or in flight, so the page keeps the card on
 *  screen until the reader closes the finish card. */
export function useRefillHeld(loanId: bigint): boolean {
  const flowScope = useFlowScope();
  const key = cardKey(flowScope, loanId);
  const entry = useTxEntry(key);
  const [choice] = useStoredValue<RefillChoice>(`${key}:choice`);
  return choice !== null || holdsFlow(entry.phase);
}

interface RefillRuleCardProps {
  loanId: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
}

/**
 * #4534 step 3b — the owner's refill rule on a borrowing's collateral
 * reserve. It states, as read at one block, whether the network runs
 * refills, the rule on record and its state, what is left of its limits, and
 * what a refill would do now. The owner sets or replaces the rule through
 * one signature and one transaction, and ends it with one transaction on
 * their own vault, whatever the network's switch says. Only the wallet that
 * may do one of those sees it, on a loan whose borrowing has a top-up or a
 * rule on record.
 */
export function RefillRuleCard({ loanId, chain, own }: RefillRuleCardProps) {
  const { text } = useCopy();
  const diamond = chain.diamondAddress as Hex;
  const flowScope = useFlowScope();
  const key = cardKey(flowScope, loanId);
  const read = useOwnRead(['position', 'refillRule', diamond, loanId.toString()], (c) => readRefill(c, diamond, loanId), { perBlock: true });
  const [choice, setChoice] = useStoredValue<RefillChoice>(`${key}:choice`);
  const [input, setInput] = useStoredValue<RefillInput>(`${key}:input`);
  // The form's step is cleared with its values, so it always reopens at the first.
  const [, setWizard] = useStoredValue<WizardState>(`${key}:wizard`);
  const held = useRefillHeld(loanId);
  const facts = refillShown(read.data, own.account) ? read.data : null;
  const assets = facts === null ? [] : ([facts.asset, facts.room.rule?.asset ?? null].filter((x) => x !== null) as Hex[]);
  const meta = useTokenMeta(assets).data ?? null;
  // Nothing for this wallet here. A read that failed is said, not hidden.
  if (!held && facts === null && (read.state !== 'failed' || read.data !== null)) return null;

  const close = () => {
    setChoice(null);
    setInput(null);
    setWizard(null);
  };

  return (
    <section className="home-section position-facts" aria-labelledby="position-refill-rule" data-testid="position-refill-rule">
      <h2 id="position-refill-rule">{text('refill.sectionTitle')}</h2>
      <p className="tier-b">{text('refill.lead')}</p>
      <ReadState read={read}>{() => (facts === null ? null : <Facts f={facts} meta={meta} />)}</ReadState>
      {choice !== null ? (
        <RefillFlow loanId={loanId} chain={chain} own={own} meta={meta} choice={choice} onChange={() => setChoice(null)} onClose={close} />
      ) : (
        facts !== null &&
        (input !== null ? (
          <RuleForm flowKey={key} identity={reviewIdentity(own)} f={facts} meta={meta} input={input} setInput={setInput} onReview={(rule) => setChoice({ action: 'set', rule })} onCancel={close} />
        ) : (
          <Actions f={facts} wallet={own.account} meta={meta} onSet={setInput} onEnd={() => setChoice({ action: 'end' })} />
        ))
      )}
      <WhyLink summaryKey="refill.whySummary" detailKey="refill.why" />
    </section>
  );
}

/** What the card states, read at one block. */
function Facts({ f, meta }: { f: RefillFacts; meta: TokenMetaMap | null }) {
  const copy = useCopy();
  const { text, format } = copy;
  const amount = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);
  const rule = f.room.rule;
  const live = refillLive(refillStatus(f));
  const now = refillNowText(f, amount, copy);
  return (
    <>
      {!f.enabled && (
        <Notice tone="info" tier="A">
          <span data-testid="refill-switch-off">
            {text('refill.switchOff')} {live ? text('refill.switchOffKeeps') : ''}
          </span>
        </Notice>
      )}
      <dl className="facts" data-testid="refill-facts">
        <dt>{text('refill.factState')}</dt>
        <dd data-testid="refill-status" data-kind={refillStatus(f).kind}>
          {statusText(f, copy)}
        </dd>
        {rule !== null && live && (
          <>
            <dt>{text('refill.rowLevels')}</dt>
            <dd>{format('refill.levels', { trigger: hfText(rule.triggerHf), target: hfText(rule.targetHf) })}</dd>
            <dt>{text('refill.rowFloor')}</dt>
            <dd>{amount(rule.asset, rule.floor)}</dd>
            <dt>{text('refill.rowPerRefill')}</dt>
            <dd>{amount(rule.asset, rule.maxPerRefill)}</dd>
            <dt>{text('refill.rowPerDay')}</dt>
            <dd>{format('refill.perDayLeft', { amount: amount(rule.asset, rule.maxPerWindow), left: amount(rule.asset, f.room.windowLeft) })}</dd>
            <dt>{text('refill.rowEnds')}</dt>
            <dd>{formatUtc(rule.endsAt)}</dd>
          </>
        )}
        {f.asset !== null && (
          <>
            <dt>{text('refill.rowReserved')}</dt>
            <dd>{amount(f.asset, f.reserved)}</dd>
            <dt>{text('refill.rowFree')}</dt>
            <dd>{f.free === null ? text('refill.freeUnread') : amount(f.asset, f.free)}</dd>
          </>
        )}
        {now !== null && (
          <>
            <dt>{text('refill.rowNow')}</dt>
            <dd data-testid="refill-now">{now}</dd>
          </>
        )}
      </dl>
      {f.basket && live && (
        <p className="tier-b" data-testid="refill-basket-leg">
          {text('refill.basketLeg')}
        </p>
      )}
    </>
  );
}

/** Which step to take. A closed step says why. */
function Actions({ f, wallet, meta, onSet, onEnd }: { f: RefillFacts; wallet: Hex; meta: TokenMetaMap | null; onSet: (i: RefillInput) => void; onEnd: () => void }) {
  const copy = useCopy();
  const { text } = copy;
  const live = refillLive(refillStatus(f));
  const closed = ruleOpenings(f, wallet);
  const decimals = f.asset === null ? null : (meta?.[f.asset.toLowerCase()]?.decimals ?? null);
  const why = closed.length > 0 ? closed.map((r) => refusalText(r, copy)) : decimals === null ? [text('refill.decimalsUnread')] : [];
  // The switch is already said above; it is not repeated here.
  const reasons = f.enabled ? why : [];
  return (
    <div className="form-actions" data-testid="refill-actions">
      {why.length === 0 && (
        <button type="button" className="btn" onClick={() => onSet(live ? inputFromRule(f, decimals!) : EMPTY_REFILL)} data-testid="refill-open-set">
          {text(live ? 'refill.actionReplace' : 'refill.actionSet')}
        </button>
      )}
      {reasons.map((r) => (
        <p key={r} className="tier-b" data-testid="refill-set-closed">
          {text('refill.closedSet')} {r}
        </p>
      ))}
      {live && f.ender.toLowerCase() === wallet.toLowerCase() && (
        <button type="button" className="btn" onClick={onEnd} data-testid="refill-open-end">
          {text('refill.actionEnd')}
        </button>
      )}
    </div>
  );
}

/** The rule's form, one decision per step. */
function RuleForm({
  flowKey,
  identity,
  f,
  meta,
  input,
  setInput,
  onReview,
  onCancel,
}: {
  flowKey: string;
  identity: string;
  f: RefillFacts;
  meta: TokenMetaMap | null;
  input: RefillInput;
  setInput: (i: RefillInput | null) => void;
  onReview: (rule: Extract<RefillChoice, { action: 'set' }>['rule']) => void;
  onCancel: () => void;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const [asked, setAsked] = useState<readonly RefillField[]>([]);
  const wizard = useWizard({ flowKey, identity, count: REFILL_STEPS.length, fresh: Object.values(input).every((v) => v === ''), onCleared: () => setInput(EMPTY_REFILL) });
  const steps = REFILL_STEPS.map((s) => ({ id: s.id, name: s.name }));
  const token = f.asset === null ? null : (meta?.[f.asset.toLowerCase()] ?? null);
  const symbol = f.asset === null ? '' : (token?.symbol ?? shortAddress(f.asset));
  const today = localToday();
  if (token === null || token.decimals === null) return <p className="tier-a">{text('refill.decimalsUnread')}</p>;
  const parsed = parseRefill(input, token.decimals, today, f, copy);

  const review = () => {
    setAsked(REFILL_STEPS.flatMap((s) => s.fields));
    if (parsed.rule !== null) {
      wizard.markReviewed();
      onReview(parsed.rule);
      return;
    }
    const at = REFILL_STEPS.findIndex((s) => s.fields.some((x) => parsed.errors[x]));
    if (!wizard.onePage && at >= 0) wizard.goTo(at);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (wizard.last) return review();
    const fields = REFILL_STEPS[wizard.step]!.fields;
    setAsked((a) => [...a, ...fields]);
    if (!fields.some((x) => parsed.errors[x])) wizard.next();
  };

  const field = (name: RefillField, label: string, hint: string) => (
    <FormField label={label} hint={hint} error={asked.includes(name) ? (parsed.errors[name] ?? null) : null}>
      {({ id, describedBy, invalid }) => (
        <input
          id={id}
          type={name === 'until' ? 'date' : 'text'}
          min={name === 'until' ? today : undefined}
          inputMode={name === 'until' ? undefined : 'decimal'}
          autoComplete="off"
          aria-describedby={describedBy}
          aria-invalid={invalid}
          value={input[name]}
          onChange={(e) => setInput({ ...input, [name]: e.target.value })}
          data-testid={`refill-${name}`}
        />
      )}
    </FormField>
  );
  const free = f.free === null || f.asset === null ? text('refill.freeUnread') : tokenAmount(f.free, f.asset, meta, format);

  return (
    <form className="partial-form" onSubmit={submit} noValidate data-testid="refill-form">
      {wizard.cleared && (
        <Notice tone="warn" tier="A">
          {text('wizard.cleared')}
        </Notice>
      )}
      <WizardProgress wizard={wizard} steps={steps} />
      <WizardStep wizard={wizard} index={0} steps={steps} summaryKey="refill.levelsSummary" whyKey="refill.levelsWhy">
        <p className="tier-b">{format('refill.topUpNow', { trigger: hfText(f.topUpTriggerHf), target: hfText(f.topUpTargetHf) })}</p>
        {field('trigger', text('refill.labelTrigger'), text('refill.hintTrigger'))}
        {field('target', text('refill.labelTarget'), format('refill.hintTarget', { max: hfText(f.targetMaxHf) }))}
      </WizardStep>
      <WizardStep wizard={wizard} index={1} steps={steps} summaryKey="refill.limitsSummary" whyKey="refill.limitsWhy">
        {field('floor', format('refill.labelFloor', { symbol }), format('refill.hintFloor', { free }))}
        {field('perRefill', format('refill.labelPerRefill', { symbol }), format('refill.hintPerRefill', { gap: formatSpan(Number(f.room.spacing)) }))}
        {field('perDay', format('refill.labelPerDay', { symbol }), text('refill.hintPerDay'))}
      </WizardStep>
      <WizardStep wizard={wizard} index={2} steps={steps} summaryKey="refill.endSummary" whyKey="refill.endWhy">
        {field('until', text('refill.labelUntil'), text('refill.hintUntil'))}
      </WizardStep>
      <WizardButtons wizard={wizard} reviewLabel={text('addColl.review')} reviewDisabled={false} onBackToReview={review} cancelLabel={text('flow.cancel')} onCancel={onCancel} />
    </form>
  );
}

/** The review and the transaction, for one choice. */
function RefillFlow({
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
  choice: RefillChoice;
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
  const flowKey = cardKey(flowScope, loanId);
  const [review, setReview] = useStoredValue<RefillReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setStep = useTxNote(flowKey);
  const amount = (asset: Hex, v: bigint, exact: boolean) => (exact ? exactTokenAmount(v, asset, meta, format) : tokenAmount(v, asset, meta, format));
  const symbol = (asset: Hex) => meta?.[asset.toLowerCase()]?.symbol ?? shortAddress(asset);
  const wanted = JSON.stringify(choice, big);
  const same = (r: RefillReview | null) => r !== null && r.loanId === loanId && JSON.stringify(r.choice, big) === wanted;

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no refill step under review');
      const r = review;
      let n = 0;
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++n), total: String(refillPrompts(r.choice)), what }));
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'RefillStopped', reason, reopensAt: null, remedy: null });
      };
      // A rule carries the owner's `ReserveRefill` commitment: exactly the
      // reviewed borrowing, token and limits, in their vault's own domain,
      // good until the deadline and once. It moves nothing.
      let proof: VaultProof | null = null;
      if (r.choice.action === 'set') {
        let deadline: bigint;
        try {
          deadline = await readValidUntil(own, 'setRefillRule');
        } catch (e) {
          return stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));
        }
        const proved = await proveRefill(
          {
            chainId: chain.chainId,
            readVault: async () => (await own.read((c) => readCommitVault(c, diamond, account))).value,
            say: () => say(text('vaultCommit.stepSign')),
            sign: (typed) => signTypedDataFor(config, chain.chainId, { account, ...typed }),
          },
          refillSet(r),
          deadline,
        );
        if (proved.kind === 'no-vault') return stop(format('vaultCommit.noVault', { reason: refusalFromError(proved.error).reason }));
        if (proved.kind === 'not-signed') return stop(format('basketTopUp.notSent', { reason: refusalFromError(proved.error).reason }));
        proof = proved.proof;
      }
      const call = refillCall(r, diamond, proof);
      // The dry run: the contract's own verdict on this step, now.
      const dry = await askThrough(own, (c) => c.simulateContract({ ...call, account } as never));
      if (dry.kind === 'reverted') return stop(format('basketTopUp.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      say(text('basketTopUp.stepSend'));
      try {
        return await sendWrite(config, { ...call, chainId: chain.chainId, account } as never);
      } catch (e) {
        return stop(format('basketTopUp.notSent', { reason: refusalFromError(e).reason }));
      }
    },
    measure: async (receipt) => (review ? measureRefill(review, receipt.logs, diamond, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const readNow = (c: RefillChoice, id: string) => readRefillReview(own, diamond, loanId, c, id, copy);
  const load = async () => {
    try {
      const next = await readNow(choice, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      if (mounted.current) setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  useReviewRefresh<RefillReview>({
    chainId: chain.chainId,
    active: tx.phase.kind === 'review' && same(review),
    review,
    read: (before) => readNow(before.choice, before.identity),
    sameSubject: (a, b) => a.loanId === b.loanId && JSON.stringify(a.choice, big) === JSON.stringify(b.choice, big),
    changed: (before, next) => refillChanged(before, next, copy) !== null,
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
    if (!same(review) || review?.identity !== identity) {
      setReview(null);
      let live = true;
      readNow(choice, identity).then(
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
    // Opened once per loan and choice; the tracker and the stored review
    // carry the rest.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanId, wanted]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: RefillReview;
    try {
      next = await readNow(review.choice, review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = refillChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = refillBlockers(next, copy);
    if (blockers.length > 0) return { kind: 'refused', refusal: { code: 'RefillRefused', reason: blockers[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const leave = (then: () => void) => {
    setReview(null);
    setStep(null);
    reviewOpened.current = false;
    then();
  };

  const blockers = review ? refillBlockers(review, copy) : [];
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
            <button
              type="button"
              className="btn btn-link"
              onClick={() => {
                tx.reset();
                leave(onChange);
              }}
              data-testid="refill-change"
            >
              {text(choice.action === 'set' ? 'refill.changeRule' : 'refill.keepRule')}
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
    <div className="repay-loan" data-testid="refill-panel">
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
        receipt={review ? refillReceipt(review, amount, symbol, copy) : null}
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

const big = (_k: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

import type { CopyKey } from '../copy/useCopy';
import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, stopped, stoppedSend } from '../eligibility/refusal';
import { legVerdict, moved } from '../offers/acceptOutcome';
import { readVault } from '../offers/reads';
import { parseAmount } from '../post/postModel';
import { escapeRecovery, withdrawPayee } from '../protection/ownWithdrawal';
import { payoutOutcomes, type PayoutOutcome } from '../protection/payout';
import { payoutLegs } from '../protection/payoutCopy';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { allowanceSteps } from '../tx/approval';
import { allowanceMoved, approvalFlow } from '../tx/approvalFlow';
import { addSplit } from '../vault/spendable';
import { ArrivesShort } from '../vault/ArrivesShort';
import { expectedArrival } from '../vault/arrives';
import { cleanUpLeg } from '../tx/cleanUp';
import { missing, type LegOutcome } from '../tx/outcome';
import { sendWrite } from '../tx/send';
import { askAfter } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { WhyLink } from '../help/WhyLink';
import { manageCall, manageLogs, type ManageDraft, type ManageKind, type ManagePair } from './manage';
import { manageBlockers, manageKey, manageReceipt, manageRouteChanged, readManageReview, type ManageReview } from './manageReview';
import { fundingMeasured, localToday } from './autoLend';
import { proveLendingBalance } from './balanceCommit';
import { parseRenewal, type RenewalError, type RenewalField } from './renewal';
import { readCommitVault, type VaultProof } from '../post/vaultCommit';
import { readValidUntil } from '../tx/deadline';
import { signTypedDataFor } from '../tx/walletGuard';

type Hex = `0x${string}`;

/** The store key one Auto-lend's management lives under (the typed amount,
 *  the draft, the review and its tracker), so it outlives the page. With no
 *  setting, the asset's lending balance alone (#4096). */
export function manageKeyFor(lending: Hex, pair: ManagePair | null): string {
  const of = pair === null ? 'balance' : `${pair.collateral.toLowerCase()}.${pair.slot}`;
  return `autolend.manage.${lending.toLowerCase()}.${of}`;
}

/** Which step a pair's (or a balance's) panel is open on, or null; held
 *  while a step is in flight, so a refreshed list keeps the panel on screen. */
export function useManageOpen(
  lending: Hex,
  pair: ManagePair | null,
  opener?: { who: string; unlent: bigint },
): { kind: ManageKind | null; held: boolean; open: (k: ManageKind | null) => void } {
  const key = manageKeyFor(lending, pair);
  const entry = useTxEntry(key);
  const [kind, setKind] = useStoredValue<ManageKind>(`${key}:kind`);
  const [, setOpen] = useStoredValue<readonly OpenManage[]>(OPEN_INDEX);
  const open = (k: ManageKind | null) => {
    setKind(k);
    setOpen((cur) => {
      const rest = (cur ?? []).filter((e) => manageKeyFor(e.lending, e.pair) !== key);
      return k === null || opener === undefined ? rest : [...rest, { who: opener.who, lending, pair, unlent: opener.unlent }];
    });
  };
  return { kind, held: kind !== null || holdsFlow(entry.phase), open };
}

/** A pair (or a balance) whose management panel is open, recorded with the
 *  panel and not with the list: a stop that takes back every coin drops the
 *  Auto-lend from the wallet's list, as taking back a whole balance drops the
 *  balance, and its open step (the finish card, or a tracker still waiting)
 *  must stay reachable, even when Positions mounts again after it. */
export interface OpenManage {
  /** The wallet and network it was opened under (`chainId:account`). */
  who: string;
  lending: Hex;
  /** The setting; null for a balance with no setting. */
  pair: ManagePair | null;
  /** Set aside and not lent, as the list read it when the panel opened. */
  unlent: bigint;
}

const OPEN_INDEX = 'autolend.manage.open';

/** Every open management panel, from the store. */
export function useOpenManages(): readonly OpenManage[] {
  return useStoredValue<readonly OpenManage[]>(OPEN_INDEX)[0] ?? [];
}

interface AutoLendManageProps {
  kind: ManageKind;
  lending: Hex;
  /** The setting acted on; null for a step on the asset's lending balance
   *  alone (stopping needs a setting). */
  pair: ManagePair | null;
  /** Set aside and not lent, as the list read it: the default a stop takes
   *  back, and the figure a take-back is checked against before the review
   *  reads it again. */
  unlent: bigint;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}

const LABEL: Record<ManageKind, CopyKey> = { add: 'autoLend.mAddLabel', takeBack: 'autoLend.mTakeBackLabel', stop: 'autoLend.mStopLabel' };

/**
 * #3624 part 2 — one management step on one Auto-lend: add money, take back
 * money that is not lent, or stop it (taking the money not lent back in the
 * same transaction, unless the reader keeps it set aside). The amount is
 * parsed exactly; the review is the protocol's own dry run from this wallet
 * with every figure it binds, where taken-back money goes under protected
 * mode, and what stays lent. Adding asks the wallet to approve exactly the
 * amount, and puts the approval back if the step does not go through. The
 * outcome is measured from the transaction's own logs.
 */
export function AutoLendManage({ kind, lending, pair, unlent, chain, own, meta, onClose }: AutoLendManageProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const key = manageKeyFor(lending, pair);
  const [typed, setTyped] = useStoredValue<string>(`${key}:amount`);
  const [keepSetAside, setKeepSetAside] = useStoredValue<boolean>(`${key}:keep`);
  // #3379 B3 part 2c-3a — the renewal terms an addition is signed under, as
  // the owner typed them; never pre-filled, not even from the last terms.
  const [renewCeiling, setRenewCeiling] = useStoredValue<string>(`${key}:renewCeiling`);
  const [renewInterest, setRenewInterest] = useStoredValue<boolean>(`${key}:renewInterest`);
  const [renewUntil, setRenewUntil] = useStoredValue<string>(`${key}:renewUntil`);
  const [draft, setDraft] = useStoredValue<ManageDraft>(`${key}:draft`);
  const [review, setReview] = useStoredValue<ManageReview>(`${key}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const setStep = useTxNote(key);
  /** The approval this flow made and has not yet seen used or put back. */
  const approvalLeft = useRef<{ prior: bigint; amount: bigint; since: bigint | null } | null>(null);

  const decimals = meta?.[lending.toLowerCase()]?.decimals ?? null;
  const exact = (asset: Hex, v: bigint) => exactTokenAmount(v, asset, meta, format);
  const amt = (v: bigint) => tokenAmount(v, lending, meta, format);
  const { readAllowance, allowanceIo, approveExactly, putBack } = approvalFlow({ own, config, chainId: chain.chainId, diamond, copy, exactAmount: exact, setStep });

  const tx = useTrackedTx({
    key,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review) throw new Error('no step under review');
      const d = review.draft;
      approvalLeft.current = null;
      // The block the approval landed in: the dry run is asked at or after it.
      let approvedAt: bigint | null = null;
      let n = 0;
      // The approvals, the commitment's signature when adding, the send.
      const total = review.approvalSteps + (d.kind === 'add' ? 2 : 1);
      const say = (what: string) => setStep(format('flow.stepOf', { n: String(++n), total: String(total), what }));
      if (d.kind === 'add') {
        // The approval, when needed: exactly the wallet's part of the amount
        // added (the vault's spendable money pays first, #3811), read again
        // first, so a change since the review stops before any prompt.
        const walletPart = addSplit(d.amount, review.facts.vaultSpendable).fromWallet;
        const io = allowanceIo(lending, (a, i, of) => say(of === 2 && i === 0 ? text('approval.stepZero') : format('approval.step', { amount: exact(lending, a) })));
        const prior = await readAllowance(lending);
        const steps = prior < walletPart ? await allowanceSteps(io, prior, walletPart) : [];
        if (steps.length !== review.approvalSteps) throw allowanceMoved(copy);
        if (steps.length > 0) {
          const since = await approveExactly(io, lending, walletPart, prior);
          approvedAt = since;
          approvalLeft.current = { prior, amount: walletPart, since };
        }
      }
      // What was approved is put back by the tracker, on every ending.
      const stop = (reason: string): never => {
        throw stopped('ManageStopped', reason);
      };
      // An addition carries the owner's LendingBalance commitment (#3379 B3
      // part 2c-3a): the wallet signs exactly the amount and the renewal
      // terms, in its vault's own domain, good until the deadline and once.
      // It moves nothing.
      let proof: VaultProof | null = null;
      if (d.kind === 'add') {
        let deadline: bigint;
        try {
          deadline = await readValidUntil(own, 'autoLendSetup');
        } catch (e) {
          return stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));
        }
        const proved = await proveLendingBalance(
          {
            chainId: chain.chainId,
            readVault: async () => (await own.read((c) => readCommitVault(c, diamond, account))).value,
            say: () => say(text('vaultCommit.stepSign')),
            sign: (typed) => signTypedDataFor(config, chain.chainId, { account, ...typed }),
          },
          { lendingAsset: d.lending, amount: d.amount, renewal: d.renewal },
          deadline,
        );
        if (proved.kind === 'no-vault') return stop(format('vaultCommit.noVault', { reason: refusalFromError(proved.error).reason }));
        if (proved.kind === 'not-signed') return stop(format('autoLend.stoppedAfterApproval', { reason: refusalFromError(proved.error).reason }));
        proof = proved.proof;
      }
      const call = manageCall(d, account, proof, withdrawPayee(review.facts.exit, account));
      let dry: Awaited<ReturnType<typeof askAfter>>;
      try {
        dry = await askAfter(own, approvedAt, (c, blockNumber) => c.simulateContract({ address: diamond, ...call, account, blockNumber }));
      } catch (e) {
        return stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));
      }
      if (dry.kind === 'reverted') return stop(format('autoLend.mDryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      say(text(d.kind === 'add' ? 'autoLend.mStepAdd' : d.kind === 'takeBack' ? 'autoLend.mStepTakeBack' : 'autoLend.mStepStop'));
      try {
        return await sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
      } catch (e) {
        throw stoppedSend('ManageStopped', e, (reason) => format('autoLend.stoppedAfterApproval', { reason }));
      }
    },
    approvalStands: () => approvalLeft.current !== null,
    unwind: async () => {
      const left = approvalLeft.current;
      approvalLeft.current = null;
      if (!left) return null;
      const after = await putBack(lending, left.prior, left.amount, left.since);
      return cleanUpLeg(after, format('approval.legBack', { amount: exact(lending, left.prior) }));
    },
    measure: async (receipt, at) => {
      if (!review) return [];
      approvalLeft.current = null;
      const d = review.draft;
      const logs = manageLogs(receipt.logs, diamond, account, lending, review.draft.pair);
      const legs: LegOutcome[] = [];
      let vault: Hex | null = null;
      try {
        vault = await at.read((c, b) => readVault(c, diamond, account, b));
      } catch {
        vault = null;
      }
      if (d.kind === 'stop') {
        legs.push(
          logs.stopped
            ? { status: 'done', label: text('autoLend.mLegStopped') }
            : missing(text('autoLend.mLegStopped'), text('autoLend.mNotStopped')),
        );
      }
      if (d.kind === 'add') {
        const label = format('autoLend.legFunded', { amount: amt(d.amount) });
        // What the protocol recorded as set aside must be the amount, and the
        // part it says came from the wallet must be what the token's own
        // Transfer logs show moving into the vault (money already free in
        // the vault moves no token).
        const into = vault === null ? null : moved(receipt.logs, lending, account, vault);
        if (into === null) legs.push({ status: 'unknown', label, reason: text('accept.vaultUnknown') });
        else {
          const measured = fundingMeasured(logs.funded, logs.fromWallet, into);
          const lv = legVerdict(measured, d.amount);
          legs.push(
            lv === 'done'
              ? { status: 'done', label }
              : { status: lv, label, reason: format('autoLend.fundedOther', { amount: exact(lending, measured), expected: exact(lending, d.amount) }) },
          );
        }
      } else if (d.amount > 0n) {
        const released = logs.withdrawn ?? 0n;
        if (released !== d.amount) {
          legs.push({
            status: 'unknown',
            label: format('autoLend.mLegReleased', { amount: amt(d.amount) }),
            reason: format('autoLend.mReleasedOther', { amount: exact(lending, released), expected: exact(lending, d.amount) }),
          });
        }
        // Paid by the protocol's one Withdraw: to the wallet (or the recovery
        // address the escape pays), or queued. Measured from the token's own
        // transfer and the protocol's routing records, as the vault's own
        // Withdraw is; what a locked account's vault kept is the event's own
        // word, since no other record states it.
        const outcomes: PayoutOutcome[] = payoutOutcomes(receipt.logs, diamond, account, lending);
        if (logs.kept > 0n) outcomes.push({ kind: 'held', amount: logs.kept });
        const recovery = review.route === 'recovery' && review.facts.exit !== null ? escapeRecovery(review.facts.exit) : null;
        const routedTotal = outcomes.reduce((t, o) => t + o.amount, 0n);
        // Without the vault's address the wallet part cannot be measured, so
        // unless the routing records account for the whole amount the
        // payment stays unknown rather than read as nothing received.
        if (vault === null && routedTotal !== d.amount) {
          legs.push({ status: 'unknown', label: format('autoLend.mLegReceived', { what: amt(d.amount) }), reason: text('accept.vaultUnknown') });
          return legs;
        }
        const arrived = vault === null ? 0n : moved(receipt.logs, lending, vault, recovery ?? account);
        legs.push(
          ...payoutLegs(
            {
              outcomes,
              wallet: arrived,
              expected: outcomes.length > 0 ? d.amount : expectedArrival(d.amount, d.least, arrived),
              protection: review.facts.protection,
              what: amt,
              exact: (v) => exact(lending, v),
              walletLeg: (what) => format(recovery === null ? 'autoLend.mLegReceived' : 'payout.legRecovery', { what }),
              walletOther: (got, expected) => format('autoLend.mReceivedOther', { amount: got, expected }),
            },
            copy,
          ),
        );
      }
      return legs;
    },
  });

  const mounted = useMounted();
  const read = (d: ManageDraft, who: string) => readManageReview(own, diamond, d, who);
  const load = async () => {
    if (!draft) return;
    try {
      const next = await read(draft, identity);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  // RB-RAILS: read again each block while the review is on screen.
  const onReview = tx.phase.kind === 'review' && review !== null && draft !== null && review.draft === draft;
  useReviewRefresh<ManageReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.draft, before.identity),
    sameSubject: (a, b) => a.draft === b.draft,
    changed: (before, next) => (manageKey(before) !== manageKey(next) || manageRouteChanged(before, next) ? text('autoLend.changed') : null),
    setReview,
    tx,
  });

  // Open the review once a draft is confirmed.
  const opened = useRef<ManageDraft | null>(null);
  useEffect(() => {
    if (draft === null) return;
    const open = tx.phase.kind === 'idle' || tx.phase.kind === 'review';
    if (!open) return;
    if (tx.phase.kind === 'idle' && opened.current !== draft) {
      opened.current = draft;
      tx.review();
    }
    if (review === null || review.draft !== draft || review.identity !== identity) {
      setReview(null);
      let live = true;
      read(draft, identity).then(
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: ManageReview;
    try {
      next = await read(review.draft, review.identity);
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    if (manageKey(review) !== manageKey(next) || manageRouteChanged(review, next)) {
      if (current()) setReview(next);
      return { kind: 'changed', what: text('autoLend.changed') };
    }
    const b = manageBlockers(next, meta, copy);
    if (b.length > 0) return { kind: 'refused', refusal: { code: 'ManageBlocked', reason: b[0]!, reopensAt: null, remedy: null } };
    return { kind: 'ok' };
  };

  const clear = () => {
    setReview(null);
    setDraft(null);
    setStep(null);
    opened.current = null;
  };
  const close = () => {
    clear();
    setTyped(null);
    setKeepSetAside(null);
    setRenewCeiling(null);
    setRenewInterest(null);
    setRenewUntil(null);
    onClose();
  };
  const back = () => {
    tx.reset();
    clear();
  };

  // The amount: typed for adding or taking back; for a stop, all the money
  // not lent, unless the reader keeps it set aside.
  const parsed = kind === 'stop' || decimals === null ? null : parseAmount(typed ?? '', decimals);
  const amountError =
    parsed === null || parsed.ok || !asked
      ? null
      : parsed.error === 'decimals'
        ? format('autoLend.errDecimals', { symbol: meta?.[lending.toLowerCase()]?.symbol ?? '', decimals: String(decimals ?? 0) })
        : text(parsed.error === 'empty' ? 'autoLend.errEmpty' : parsed.error === 'zero' ? 'autoLend.errZero' : 'autoLend.errInvalid');
  // The renewal terms, for an addition only.
  const today = localToday();
  const renewal = kind !== 'add' || decimals === null ? null : parseRenewal({ renewCeiling: renewCeiling ?? '', renewInterest: renewInterest === true, renewUntil: renewUntil ?? '' }, decimals, today);
  const renewErrors: Partial<Record<RenewalField, RenewalError>> = renewal !== null && !renewal.ok && asked ? renewal.errors : {};
  const renewErrorText = (e: RenewalError | undefined): string | null => {
    if (e === undefined) return null;
    if (e === 'decimals') return format('autoLend.errDecimals', { symbol: meta?.[lending.toLowerCase()]?.symbol ?? '', decimals: String(decimals ?? 0) });
    if (e === 'date') return text('autoLend.errDate');
    if (e === 'past') return text('autoLend.errPast');
    return text(e === 'empty' ? 'autoLend.errEmpty' : 'autoLend.errInvalid');
  };
  const renews = !/^\s*0*\.?0*\s*$/.test(renewCeiling ?? '');
  // Stopping acts on a setting; adding and taking back act on the balance.
  const draftOf = (amount: bigint): ManageDraft | null => {
    if (kind === 'takeBack') return { kind, lending, pair, amount };
    if (kind === 'stop') return pair === null ? null : { kind, lending, pair, amount };
    return renewal !== null && renewal.ok ? { kind, lending, pair, amount, renewal: renewal.terms } : null;
  };
  const confirm = () => {
    setAsked(true);
    if (kind === 'stop') {
      setDraft(draftOf(keepSetAside === true ? 0n : unlent));
      return;
    }
    if (parsed === null || !parsed.ok) return;
    if (kind === 'add' && (renewal === null || !renewal.ok)) return;
    setDraft(draftOf(parsed.value));
  };

  if (draft === null) {
    return (
      <form
        className="offer-form autolend-manage"
        data-testid={`autolend-manage-${kind}`}
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <h4>{text(LABEL[kind])}</h4>
        {kind === 'stop' ? (
          <>
            <p className="tier-b">{text('autoLend.mStopLead')}</p>
            {unlent > 0n && (
              <div className="field field-check">
                <label>
                  <input type="checkbox" checked={keepSetAside !== true} onChange={(e) => setKeepSetAside(!e.target.checked)} data-testid="autolend-stop-takeback" />
                  <span>{format('autoLend.mStopTakeBack', { amount: amt(unlent) })}</span>
                </label>
              </div>
            )}
          </>
        ) : (
          <FormField
            label={format(kind === 'add' ? 'autoLend.mAddAmountLabel' : 'autoLend.mTakeBackAmountLabel', { symbol: meta?.[lending.toLowerCase()]?.symbol ?? '' })}
            hint={kind === 'takeBack' ? format('autoLend.mTakeBackHint', { amount: amt(unlent) }) : text('autoLend.mAddHint')}
            error={amountError}
          >
            {({ id, describedBy, invalid }) => (
              <input
                id={id}
                inputMode="decimal"
                autoComplete="off"
                aria-describedby={describedBy}
                aria-invalid={invalid}
                value={typed ?? ''}
                onChange={(e) => setTyped(e.target.value)}
                onBlur={() => setAsked(true)}
                data-testid="autolend-manage-amount"
              />
            )}
          </FormField>
        )}
        {kind === 'add' && (
          <fieldset className="advanced-set" data-testid="autolend-renewal">
            <legend>{text('autoLend.renewTitle')}</legend>
            <FormField
              label={format('autoLend.renewCeilingLabel', { symbol: meta?.[lending.toLowerCase()]?.symbol ?? '' })}
              hint={text('autoLend.renewCeilingHint')}
              error={renewErrorText(renewErrors.renewCeiling)}
            >
              {({ id, describedBy, invalid }) => (
                <input
                  id={id}
                  inputMode="decimal"
                  autoComplete="off"
                  aria-describedby={describedBy}
                  aria-invalid={invalid}
                  value={renewCeiling ?? ''}
                  onChange={(e) => setRenewCeiling(e.target.value)}
                  onBlur={() => setAsked(true)}
                  data-testid="autolend-renewCeiling"
                />
              )}
            </FormField>
            {renews && (
              <>
                <div className="field field-check">
                  <label>
                    <input type="checkbox" checked={renewInterest === true} onChange={(e) => setRenewInterest(e.target.checked)} data-testid="autolend-renewInterest" />
                    <span>{text('autoLend.renewInterestLabel')}</span>
                  </label>
                </div>
                <FormField label={text('autoLend.renewUntilLabel')} hint={text('autoLend.renewUntilHint')} error={renewErrorText(renewErrors.renewUntil)}>
                  {({ id, describedBy, invalid }) => (
                    <input
                      id={id}
                      type="date"
                      min={today}
                      aria-describedby={describedBy}
                      aria-invalid={invalid}
                      value={renewUntil ?? ''}
                      onChange={(e) => setRenewUntil(e.target.value)}
                      data-testid="autolend-renewUntil"
                    />
                  )}
                </FormField>
              </>
            )}
          </fieldset>
        )}
        <p className="actions">
          <button type="submit" className="btn btn-primary" disabled={kind !== 'stop' && decimals === null} data-testid="autolend-manage-review">
            {text('autoLend.review')}
          </button>
          <button type="button" className="btn" onClick={close}>
            {text('autoLend.cancel')}
          </button>
        </p>
      </form>
    );
  }

  const blockers = review ? manageBlockers(review, meta, copy) : [];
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
            {review.short !== null && tx.phase.kind === 'review' && draft.kind !== 'add' && (
              <ArrivesShort arrives={review.short} exact={(v) => exact(lending, v)} onAccept={(least) => setDraft({ ...draft, least })} />
            )}
            <WhyLink summaryKey="autoLend.mWhySummary" detailKey="autoLend.mWhy" />
            {tx.phase.kind === 'review' && (
              <p>
                <button type="button" className="btn btn-link" onClick={back} data-testid="autolend-manage-edit">
                  {text('autoLend.edit')}
                </button>
              </p>
            )}
          </div>
        ),
      }
    : undefined;

  const describeAsset = (a: Hex) => {
    const m = meta?.[a.toLowerCase()];
    return m && m.decimals !== null ? { symbol: m.symbol ?? a, decimals: m.decimals } : null;
  };

  return (
    <div className="repay-loan autolend-manage" data-testid={`autolend-manage-${kind}`}>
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
        publicQueue={kind !== 'add'}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? manageReceipt(review, meta, copy) : null}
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

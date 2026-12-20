import { useEffect, useRef, useState } from 'react';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { refusalFromError, StatedRefusal } from '../eligibility/refusal';
import { WhyLink } from '../help/WhyLink';
import { parseAmount } from '../post/postModel';
import { readCommitVault } from '../post/vaultCommit';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { readValidUntil } from '../tx/deadline';
import { sendWrite } from '../tx/send';
import { askThrough } from '../tx/simulate';
import { holdsFlow, useStoredValue, useTxEntry, useTxNote } from '../tx/txStore';
import { useMounted, useReviewRefresh } from '../tx/useReviewRefresh';
import { useTrackedTx } from '../tx/useTrackedTx';
import { signTypedDataFor } from '../tx/walletGuard';
import { ActionFlow, reviewIdentity, type Recheck } from '../ui/ActionFlow';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { shortAddress } from '../ui/format';
import type { CollateralReserve } from './reserve';
import { moveCall, proveMove } from './reserveMove';
import { measureMove, moveBlockers, moveChanged, moveReceipt, readMoveReview, type MoveReview, type MoveWords } from './reserveMoveReview';

type Hex = `0x${string}`;

/** The store key a move out of one borrowing keeps its state under. */
export const RESERVE_MOVE_KEY_PREFIX = 'claim.collateralReserveMove.';
export function reserveMoveKey(from: bigint): string {
  return `${RESERVE_MOVE_KEY_PREFIX}${from.toString()}`;
}

/** Whether the move out of a borrowing is open or in flight, so a page keeps
 *  its panel on screen until the reader closes the finish card. */
export function useReserveMoveHeld(from: bigint): { held: boolean; setOpen: (v: boolean | null) => void } {
  const key = reserveMoveKey(from);
  const entry = useTxEntry(key);
  const [open, setOpen] = useStoredValue<boolean>(`${key}:open`);
  return { held: open === true || holdsFlow(entry.phase), setOpen };
}

interface Draft {
  to: bigint;
  amount: bigint;
}

interface ReserveMoveProps {
  from: bigint;
  /** The source reserve as the list read it, for the form's hint only; the
   *  review reads it again. */
  source: CollateralReserve;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}

/**
 * #4534 — move part or all of a collateral reserve from one of this wallet's
 * borrowings to another of its borrowings on the same collateral token. The
 * reader names the other borrowing and the amount (nothing is pre-filled);
 * the review states both reserves, the amount and what changes; the send
 * asks for one signature naming the amount and the other borrowing, then
 * sends one transaction of two steps, only after the protocol's dry run
 * passes. Nothing leaves the vault and no approval is asked.
 */
export function ReserveMove({ from, source, chain, own, meta, onClose }: ReserveMoveProps) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const account = own.account;
  const identity = reviewIdentity(own);
  const flowKey = reserveMoveKey(from);
  const [draft, setDraft] = useStoredValue<Draft>(`${flowKey}:draft`);
  const [review, setReview] = useStoredValue<MoveReview>(`${flowKey}:review`);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toText, setToText] = useState('');
  const [amountText, setAmountText] = useState('');
  const setStep = useTxNote(flowKey);
  const decimals = meta?.[source.asset.toLowerCase()]?.decimals ?? null;
  const words: MoveWords = { amount: (asset, v, exact) => (exact ? exactTokenAmount(v, asset, meta, format) : tokenAmount(v, asset, meta, format)) };

  const tx = useTrackedTx({
    key: flowKey,
    chainId: chain.chainId,
    account,
    sources: own.sources,
    send: async () => {
      if (!review || review.source === null) throw new Error('no reserve move under review');
      const stop = (reason: string): never => {
        throw new StatedRefusal({ code: 'ReserveMoveStopped', reason, reopensAt: null, remedy: null });
      };
      let deadline: bigint;
      try {
        deadline = await readValidUntil(own, 'reserveMove');
      } catch (e) {
        return stop(format('flow.unreadable', { reason: refusalFromError(e).reason }));
      }
      // The commitment names the token, the amount and the borrowing the
      // reader confirmed, good once and until the transaction's deadline.
      const proved = await proveMove(
        {
          chainId: chain.chainId,
          readVault: async () => (await own.read((c) => readCommitVault(c, diamond, account))).value,
          say: () => setStep(format('accept.stepOf', { n: '1', total: '2', what: text('reserveMove.stepSign') })),
          sign: (typed) => signTypedDataFor(config, chain.chainId, { account, ...typed }),
        },
        review.source.asset,
        review.to,
        review.amount,
        deadline,
      );
      if (proved.kind === 'no-vault') return stop(format('vaultCommit.noVault', { reason: refusalFromError(proved.error).reason }));
      if (proved.kind === 'not-signed') return stop(format('reserveMove.notSigned', { reason: refusalFromError(proved.error).reason }));
      const call = moveCall(account, review.from, review.to, review.amount, proved.proof);
      const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...call, account }));
      if (dry.kind === 'reverted') return stop(format('repay.dryRunRefused', { reason: refusalFromError(dry.error).reason }));
      if (dry.kind === 'unreadable') return stop(format('flow.unreadable', { reason: dry.reason }));
      setStep(format('accept.stepOf', { n: '2', total: '2', what: text('reserveMove.stepSend') }));
      return sendWrite(config, { address: diamond, ...call, chainId: chain.chainId, account });
    },
    measure: async (receipt) => (review ? measureMove(review, receipt.logs, diamond, account, words, copy) : []),
    release: async () => null,
  });

  const mounted = useMounted();
  const read = (who: string, d: Draft) => readMoveReview(own, diamond, from, d.to, d.amount, who, copy);
  const load = async (d: Draft) => {
    try {
      const next = await read(identity, d);
      if (!mounted.current) return;
      setLoadError(null);
      setReview(next);
    } catch (e) {
      setLoadError(refusalFromError(e).reason);
    }
  };

  const onReview = tx.phase.kind === 'review' && review !== null && review.from === from;
  useReviewRefresh<MoveReview>({
    chainId: chain.chainId,
    active: onReview,
    review,
    read: (before) => read(before.identity, { to: before.to, amount: before.amount }),
    sameSubject: (a, b) => a.from === b.from && a.to === b.to && a.amount === b.amount,
    changed: (before, next) => moveChanged(before, next, copy) !== null,
    setReview,
    onChanged: () => undefined,
  });

  // A stored review from another wallet is dropped, so it is never shown
  // under this one.
  const checked = useRef(false);
  useEffect(() => {
    if (checked.current) return;
    checked.current = true;
    if (review !== null && (review.identity !== identity || review.from !== from)) {
      setReview(null);
      setDraft(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toParsed = /^\d+$/.test(toText.trim()) && BigInt(toText.trim()) > 0n ? BigInt(toText.trim()) : null;
  const amountParsed = decimals === null ? null : parseAmount(amountText, decimals);
  const toError = toText.trim() !== '' && toParsed === null ? text('reserveMove.toInvalid') : null;
  const amountError =
    decimals === null
      ? text('reserveMove.decimalsUnread')
      : amountText.trim() !== '' && amountParsed !== null && !amountParsed.ok
        ? text(amountParsed.error === 'decimals' ? 'reserveMove.tooManyDecimals' : amountParsed.error === 'zero' ? 'reserveMove.zero' : 'reserveMove.amountInvalid')
        : null;
  const canReview = toParsed !== null && amountParsed !== null && amountParsed.ok;

  const startReview = () => {
    if (!canReview || toParsed === null || amountParsed === null || !amountParsed.ok) return;
    const d = { to: toParsed, amount: amountParsed.value };
    setDraft(d);
    setReview(null);
    tx.review();
    void load(d);
  };

  const recheck = async (current: () => boolean): Promise<Recheck> => {
    if (!review) return { kind: 'unreadable', reason: text('flow.reading') };
    let next: MoveReview;
    try {
      next = await read(review.identity, { to: review.to, amount: review.amount });
    } catch (e) {
      return { kind: 'unreadable', reason: refusalFromError(e).reason };
    }
    const what = moveChanged(review, next, copy);
    if (current()) setReview(next);
    if (what !== null) return { kind: 'changed', what };
    const blockers = moveBlockers(next, copy);
    if (blockers.length > 0)
      return {
        kind: 'refused',
        refusal: {
          code: next.verdict.refusals[0]?.code ?? (next.dryRun !== null && next.dryRun !== 'unread' ? next.dryRun.code : 'ReserveMoveBlocked'),
          reason: blockers[0]!,
          reopensAt: null,
          remedy: null,
        },
      };
    return { kind: 'ok' };
  };

  const blockers = review ? moveBlockers(review, copy) : [];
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
            <WhyLink summaryKey="reserveMove.whySummary" detailKey="reserveMove.why" />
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
    setDraft(null);
    setStep(null);
    onClose();
  };

  const id = from.toString();
  if (draft === null && tx.phase.kind === 'idle') {
    return (
      <div className="repay-loan" data-testid={`reserve-move-panel-${id}`}>
        <p className="tier-b">{format('reserveMove.formIntro', { id, amount: words.amount(source.asset, source.reserved, false) })}</p>
        <FormField label={text('reserveMove.toLabel')} hint={text('reserveMove.toHint')} error={toError}>
          {(f) => (
            <input
              id={f.id}
              aria-describedby={f.describedBy}
              aria-invalid={f.invalid}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              value={toText}
              onChange={(e) => setToText(e.target.value)}
              data-testid={`reserve-move-to-${id}`}
            />
          )}
        </FormField>
        <FormField label={text('reserveMove.amountLabel')} hint={format('reserveMove.amountHint', { amount: words.amount(source.asset, source.reserved, true) })} error={amountError}>
          {(f) => (
            <input
              id={f.id}
              aria-describedby={f.describedBy}
              aria-invalid={f.invalid}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              value={amountText}
              onChange={(e) => setAmountText(e.target.value)}
              data-testid={`reserve-move-amount-${id}`}
            />
          )}
        </FormField>
        <div className="form-actions">
          <button type="button" className="btn btn-primary" disabled={!canReview} onClick={startReview} data-testid={`reserve-move-review-${id}`}>
            {text('reserveMove.review')}
          </button>
          <button type="button" className="btn" onClick={close}>
            {text('reserveMove.cancel')}
          </button>
        </div>
        <WhyLink summaryKey="reserveMove.whySummary" detailKey="reserveMove.why" />
      </div>
    );
  }

  return (
    <div className="repay-loan" data-testid={`reserve-move-panel-${id}`}>
      {loadError !== null && (
        <Notice tone="warn" tier="A">
          {format('flow.unreadable', { reason: loadError })}{' '}
          {draft !== null && (
            <button type="button" className="btn" onClick={() => void load(draft)}>
              {text('consent.retry')}
            </button>
          )}
        </Notice>
      )}
      <ActionFlow
        tx={tx}
        identity={identity}
        reviewedFor={review?.identity ?? tx.frozen?.identity ?? identity}
        receipt={review ? moveReceipt(review, copy) : null}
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

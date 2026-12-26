import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../../shared/copy/useCopy';
import { refusalFromError } from '../../shared/eligibility/refusal';
import type { KeptPrivateOffer } from '../../shared/desk/privateOffers';
import {
  bookStep,
  publicationTypedData,
  readPublication,
  scheduleOnBook,
  withdrawPublication,
  type ScheduleAnswer,
  type UnlistedReason,
  type WithdrawAnswer,
} from '../../shared/desk/publication';
import { openToAllTime, opensToAll } from '../../shared/desk/signNew';
import { worldKey } from '../../shared/reads/identityKey';
import { useWorldRail } from '../../shared/reads/world/WorldRailContext';
import { signTypedDataFor } from '../../shared/tx/walletGuard';
import { formatUtc } from '../../shared/ui/format';
import { Notice } from '../../shared/ui/Notice';
import { ServiceReference } from '../../shared/ui/ServiceReference';
import { ScheduleResult } from './SignOrder';

type Hex = `0x${string}`;

const STATUS_POLL_MS = 60_000;

/** What the maker is doing now. Back to `idle` as soon as a step's answer
 *  is in, so the controls the book's status allows come back (Codex #4884
 *  r4): a schedule that failed can be tried again, and a scheduled order can
 *  be taken off. */
type Op = 'idle' | 'scheduling' | 'confirm-withdraw' | 'withdrawing';

/** The answer of the last step, shown until the next step starts. Kept apart
 *  from `Op` so showing a result never holds the controls back. */
type Shown =
  | { kind: 'none' }
  /** The status read again just before signing no longer allowed the step. */
  | { kind: 'changed' }
  | { kind: 'scheduled'; answer: ScheduleAnswer }
  | { kind: 'withdrawn'; answer: WithdrawAnswer | { kind: 'not-signed'; reason: string } };

/** Why the book will not list an order it keeps. No step is offered: no one
 *  can take the order, so there is no listing to remove. */
const UNLISTED = {
  closed: 'privateLink.bookClosed',
  expired: 'privateLink.bookExpired',
  'earlier-format': 'privateLink.bookEarlierFormat',
  'term-too-short': 'privateLink.bookTermTooShort',
} as const satisfies Record<UnlistedReason, string>;

/**
 * #4810 — where the offer book stands on one private order that opens to any
 * wallet, read by the order's hash: not kept, kept until it opens, listed, or
 * taken off for good. The maker can schedule a kept order that the book does
 * not hold (one more signature, the consent), or take a scheduled or listed
 * one off the book, which is final and removes the listing only: whoever
 * already holds the order can still take it until it lapses or is cancelled
 * on the chain, as the note beside the step says.
 *
 * An order that never opens to any wallet is never on the book, so this
 * shows nothing for it. Book steps are offered only while the order is still
 * takeable on the chain (`takeable`).
 */
export function PrivatePublication({
  offer,
  diamond,
  own,
  takeable,
  copy,
}: {
  offer: KeptPrivateOffer;
  diamond: Hex;
  own: OwnStateClient;
  takeable: boolean;
  copy: CopyAccess;
}) {
  const { text, format } = copy;
  const world = useWorldRail();
  const config = useConfig();
  const queryClient = useQueryClient();
  const [op, setOp] = useState<Op>('idle');
  const [shown, setShown] = useState<Shown>({ kind: 'none' });
  const opens = opensToAll(offer.order);
  const noBook = world.indexer.origin === null;
  const key = worldKey(offer.chainId, 'privatePublication', offer.orderHash);
  const status = useQuery({
    queryKey: key,
    queryFn: () => readPublication(world.indexer, offer.chainId, offer.orderHash),
    enabled: opens && !noBook && world.chainId === offer.chainId,
    refetchInterval: STATUS_POLL_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
  if (!opens) return null;
  const at = openToAllTime(offer.order);
  const reasonOf = (e: unknown) => refusalFromError(e).reason;
  const refresh = () => queryClient.invalidateQueries({ queryKey: key });

  // A signature is asked for only on a status read just before it.
  // Each step ends back at `idle` whatever happens (a `finally`), so no
  // answer, and no throw, can leave the controls hidden.
  const stillOpen = async (step: 'schedule' | 'withdraw') => {
    const now = await status.refetch();
    if (!now.isError && bookStep(now.data) === step) return true;
    setShown({ kind: 'changed' });
    return false;
  };

  const schedule = async () => {
    setOp('scheduling');
    setShown({ kind: 'none' });
    try {
      if (!(await stillOpen('schedule'))) return;
      const answer = await scheduleOnBook(
        world.indexer,
        offer,
        diamond,
        (typed) => signTypedDataFor(config, offer.chainId, { account: own.account, ...typed }),
        reasonOf,
      );
      setShown({ kind: 'scheduled', answer });
    } finally {
      setOp('idle');
    }
    await refresh();
  };

  const withdraw = async () => {
    setOp('withdrawing');
    setShown({ kind: 'none' });
    try {
      if (!(await stillOpen('withdraw'))) return;
      let signature: Hex;
      try {
        signature = await signTypedDataFor(config, offer.chainId, {
          account: own.account,
          ...publicationTypedData('WithdrawSignedOfferPublication', offer.chainId, diamond, offer.orderHash),
        });
      } catch (e) {
        setShown({ kind: 'withdrawn', answer: { kind: 'not-signed', reason: reasonOf(e) } });
        return;
      }
      const answer = await withdrawPublication(world.indexer, offer.chainId, offer.orderHash, signature);
      setShown({ kind: 'withdrawn', answer });
    } finally {
      setOp('idle');
    }
    await refresh();
  };

  // Everything below rests on one status the book answered with: a failed
  // refresh keeps the earlier answer in the cache, and no step rests on it.
  const p = status.isError ? undefined : status.data;
  const step = takeable ? bookStep(p) : null;
  if (op === 'confirm-withdraw' && step !== 'withdraw') setOp('idle');
  const busy = op === 'scheduling' || op === 'withdrawing';
  return (
    <div data-testid="desk-private-publication" data-publication={p?.kind ?? (status.isError ? 'failed' : 'reading')}>
      {noBook ? null : status.isError ? (
        <p className="tier-a">{format('privateLink.bookFailed', { reason: (status.error as Error).message })}</p>
      ) : p === undefined ? (
        <p className="tier-b">{text('privateLink.bookReading')}</p>
      ) : (
        <p className="tier-b">
          {p.kind === 'not-held' && text('privateLink.bookNotHeld')}
          {p.kind === 'scheduled' &&
            (p.from === null ? text('privateLink.bookScheduledNoTime') : format('privateLink.bookScheduled', { at: formatUtc(p.from) }))}
          {p.kind === 'listed' && format('privateLink.bookListed', { at: formatUtc(p.since) })}
          {p.kind === 'withdrawn' && format('privateLink.bookWithdrawn', { at: formatUtc(p.at) })}
          {p.kind === 'rechecking' && text('privateLink.bookRechecking')}
          {p.kind === 'not-listed' && text(UNLISTED[p.reason])}
        </p>
      )}
      {step === 'schedule' && op === 'idle' && (
        <>
          <p className="tier-a">{format('privateLink.scheduleNote', { at: formatUtc(at) })}</p>
          <p className="actions">
            <button type="button" className="btn" onClick={() => void schedule()} data-testid="desk-private-schedule-start">
              {text('privateLink.schedule')}
            </button>
          </p>
        </>
      )}
      {step === 'withdraw' && op === 'idle' && (
        <p className="actions">
          <button type="button" className="btn" onClick={() => {
              setShown({ kind: 'none' });
              setOp('confirm-withdraw');
            }} data-testid="desk-private-withdraw">
            {text('privateLink.withdraw')}
          </button>
        </p>
      )}
      {step === 'withdraw' && op === 'confirm-withdraw' && (
        <>
          <Notice tone="warn" tier="A">
            {text('privateLink.withdrawNote')}
          </Notice>
          <p className="actions">
            <button type="button" className="btn" onClick={() => void withdraw()} data-testid="desk-private-withdraw-confirm">
              {text('privateLink.withdrawConfirm')}
            </button>
            <button type="button" className="btn" onClick={() => setOp('idle')}>
              {text('privateLink.withdrawBack')}
            </button>
          </p>
        </>
      )}
      {busy && <p className="tier-b">{text(op === 'scheduling' ? 'privateLink.scheduling' : 'privateLink.withdrawing')}</p>}
      {shown.kind === 'changed' && (
        <div data-testid="desk-private-book-changed">
          <Notice tone="warn" tier="A">
            {text('privateLink.bookChanged')}
          </Notice>
        </div>
      )}
      {shown.kind === 'scheduled' && <ScheduleResult answer={shown.answer} opensAt={at} copy={copy} />}
      {shown.kind === 'withdrawn' && <WithdrawResult answer={shown.answer} copy={copy} />}
    </div>
  );
}

function WithdrawResult({ answer, copy }: { answer: WithdrawAnswer | { kind: 'not-signed'; reason: string }; copy: CopyAccess }) {
  const { format } = copy;
  return (
    <div data-testid="desk-private-withdraw-result" data-kind={answer.kind}>
      {answer.kind === 'withdrawn' && (
        <Notice tone="ok" tier="A">
          {format('privateLink.withdrawDone', { at: formatUtc(answer.at) })}
        </Notice>
      )}
      {answer.kind === 'not-signed' && (
        <Notice tone="warn" tier="A">
          {format('privateLink.withdrawNotSigned', { reason: answer.reason })}
        </Notice>
      )}
      {answer.kind === 'refused' && (
        <Notice tone="warn" tier="A">
          {format('privateLink.withdrawRefused', { code: answer.code })}
        </Notice>
      )}
      {answer.kind === 'unknown' && (
        <Notice tone="warn" tier="A">
          {format('privateLink.withdrawUnknown', { reason: answer.reason })}
          <ServiceReference reference={answer.reference} />
        </Notice>
      )}
    </div>
  );
}

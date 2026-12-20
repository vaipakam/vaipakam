import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useConfig } from 'wagmi';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../../shared/copy/useCopy';
import { refusalFromError } from '../../shared/eligibility/refusal';
import type { KeptPrivateOffer } from '../../shared/desk/privateOffers';
import {
  publicationTypedData,
  readPublication,
  scheduleOnBook,
  withdrawPublication,
  type ScheduleAnswer,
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

type Step =
  | { kind: 'idle' }
  | { kind: 'scheduling' }
  | { kind: 'scheduled'; answer: ScheduleAnswer }
  | { kind: 'confirm-withdraw' }
  | { kind: 'withdrawing' }
  | { kind: 'withdrawn'; answer: WithdrawAnswer | { kind: 'not-signed'; reason: string } };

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
  const [step, setStep] = useState<Step>({ kind: 'idle' });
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

  const schedule = async () => {
    setStep({ kind: 'scheduling' });
    const answer = await scheduleOnBook(
      world.indexer,
      offer,
      diamond,
      (typed) => signTypedDataFor(config, offer.chainId, { account: own.account, ...typed }),
      reasonOf,
    );
    setStep({ kind: 'scheduled', answer });
    await refresh();
  };

  const withdraw = async () => {
    setStep({ kind: 'withdrawing' });
    let signature: Hex;
    try {
      signature = await signTypedDataFor(config, offer.chainId, {
        account: own.account,
        ...publicationTypedData('WithdrawSignedOfferPublication', offer.chainId, diamond, offer.orderHash),
      });
    } catch (e) {
      setStep({ kind: 'withdrawn', answer: { kind: 'not-signed', reason: reasonOf(e) } });
      return;
    }
    const answer = await withdrawPublication(world.indexer, offer.chainId, offer.orderHash, signature);
    setStep({ kind: 'withdrawn', answer });
    await refresh();
  };

  const p = status.data;
  const busy = step.kind === 'scheduling' || step.kind === 'withdrawing';
  return (
    <div data-testid="desk-private-publication" data-publication={p?.kind ?? (status.isError ? 'failed' : 'reading')}>
      <p className="tier-b">{format('privateLink.opensToAllAt', { at: formatUtc(at) })}</p>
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
        </p>
      )}
      {takeable && p?.kind === 'not-held' && step.kind === 'idle' && (
        <>
          <p className="tier-a">{format('privateLink.scheduleNote', { at: formatUtc(at) })}</p>
          <p className="actions">
            <button type="button" className="btn" onClick={() => void schedule()} data-testid="desk-private-schedule-start">
              {text('privateLink.schedule')}
            </button>
          </p>
        </>
      )}
      {takeable && (p?.kind === 'scheduled' || p?.kind === 'listed') && step.kind === 'idle' && (
        <p className="actions">
          <button type="button" className="btn" onClick={() => setStep({ kind: 'confirm-withdraw' })} data-testid="desk-private-withdraw">
            {text('privateLink.withdraw')}
          </button>
        </p>
      )}
      {step.kind === 'confirm-withdraw' && (
        <>
          <Notice tone="warn" tier="A">
            {text('privateLink.withdrawNote')}
          </Notice>
          <p className="actions">
            <button type="button" className="btn" onClick={() => void withdraw()} data-testid="desk-private-withdraw-confirm">
              {text('privateLink.withdrawConfirm')}
            </button>
            <button type="button" className="btn" onClick={() => setStep({ kind: 'idle' })}>
              {text('privateLink.withdrawBack')}
            </button>
          </p>
        </>
      )}
      {busy && <p className="tier-b">{text(step.kind === 'scheduling' ? 'privateLink.scheduling' : 'privateLink.withdrawing')}</p>}
      {step.kind === 'scheduled' && <ScheduleResult answer={step.answer} opensAt={at} copy={copy} />}
      {step.kind === 'withdrawn' && <WithdrawResult answer={step.answer} copy={copy} />}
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

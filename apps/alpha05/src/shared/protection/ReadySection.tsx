/**
 * #3345 part 2 — the Ready balance on the Protection page: the idle period
 * in force and any change still waiting, a form to change it, and each
 * asset holding a Ready balance with the steps open on it (move it back to
 * Protected, or cancel a top-up still waiting). Every change goes through
 * its own review; the page never moves a Ready balance by itself.
 *
 * Adding to a Ready balance is not offered here yet, and the page says so.
 */
import { useState } from 'react';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy, type CopyAccess } from '../copy/useCopy';
import { assetName, tokenAmount, useTokenMeta } from '../reads/tokens';
import type { OwnRead } from '../reads/useOwnRead';
import { formatSpan, formatUtc } from '../ui/format';
import { useNow } from '../ui/useNow';
import type { ReadyHeld, ReadyPosture } from './presetRead';
import { READY_KEY, ReadyActionFlow, useReadyHeld } from './ReadyAction';
import type { SafetyFacts } from './safety';

const DAY = 24 * 60 * 60;

interface Props {
  chain: SupportedChain;
  own: OwnStateClient;
  ready: OwnRead<ReadyPosture>;
  safety: OwnRead<SafetyFacts>;
}

export function ReadySection({ chain, own, ready, safety }: Props) {
  const copy = useCopy();
  const { text, format } = copy;
  const held = useReadyHeld(READY_KEY);
  const nowMs = useNow();
  const r = ready.data;
  const rows = r?.held ?? [];
  const meta = useTokenMeta(rows.map((h) => h.asset)).data;
  const mode = safety.data?.mode && safety.data.mode !== 'absent' ? safety.data.mode : null;
  const minDays = Math.max(1, Math.ceil((r?.bounds?.min ?? DAY) / DAY));
  const maxDays = Math.max(minDays, Math.floor((r?.bounds?.max ?? 30 * DAY) / DAY));
  const [expiry, setExpiry] = useState<'none' | 'days'>('days');
  const [days, setDays] = useState('7');
  const daysN = Number(days);
  const daysOk = Number.isInteger(daysN) && daysN >= minDays && daysN <= maxDays;

  const header = (
    <>
      <h2 id="ready-title">{text('ready.title')}</h2>
      <p className="tier-b">{text('ready.lead')}</p>
    </>
  );

  if (held.choice !== null) {
    return (
      <section className="home-section" aria-labelledby="ready-title" data-testid="ready">
        {header}
        <ReadyActionFlow
          chain={chain}
          own={own}
          storeKey={READY_KEY}
          choice={held.choice}
          onClose={() => {
            held.open(null);
            ready.refetch();
            safety.refetch();
          }}
        />
      </section>
    );
  }

  if (r === null) {
    return (
      <section className="home-section" aria-labelledby="ready-title" data-testid="ready">
        {header}
        {ready.state === 'failed' ? (
          <p className="tier-a" data-testid="ready-failed">
            {text('preset.readyUnread')}
          </p>
        ) : (
          <p className="tier-b">{text('ready.reading')}</p>
        )}
      </section>
    );
  }

  if (mode !== null && (!mode.enabled || mode.retired)) {
    return (
      <section className="home-section" aria-labelledby="ready-title" data-testid="ready">
        {header}
        <p className="tier-b" data-testid="ready-off">
          {text('ready.modeOff')}
        </p>
      </section>
    );
  }

  // The chain's clock, carried forward from the read's block: a top-up can
  // be cancelled until the block time passes its date, whatever the
  // browser's clock says.
  const nowSec = r.chainNow + Math.max(0, Math.floor((nowMs - r.readAt) / 1000));
  let idleLine: string;
  if (r.idle === null) idleLine = text('ready.idleUnread');
  else if (r.idle === 0) idleLine = text('ready.idleNoneLine');
  else idleLine = format('ready.idleLine', { span: formatSpan(r.idle) });

  return (
    <section className="home-section" aria-labelledby="ready-title" data-testid="ready">
      {header}
      <p className="row-head" data-testid="ready-idle" data-idle={r.idle === null ? '' : String(r.idle)}>
        {idleLine}
      </p>
      {r.idle !== null && r.idle !== 0 && <p className="tier-b">{text('ready.idleExtended')}</p>}
      {r.pendingIdle !== null && (
        <p className="tier-b" data-testid="ready-idle-waiting">
          {r.pendingIdle.seconds === 0
            ? format('ready.idleOffWaiting', { at: formatUtc(r.pendingIdle.at) })
            : format('ready.idleWaiting', { span: formatSpan(r.pendingIdle.seconds), at: formatUtc(r.pendingIdle.at) })}{' '}
          {nowSec < r.pendingIdle.at && (
            <button type="button" className="btn" onClick={() => held.open({ action: 'cancelIdle' })} data-testid="ready-idle-cancel">
              {text('ready.cancelIdleButton')}
            </button>
          )}
        </p>
      )}
      <fieldset className="preset-choice">
        <legend>{text('ready.idleLegend')}</legend>
        <label className="choice">
          <input type="radio" name="ready-expiry" checked={expiry === 'days'} onChange={() => setExpiry('days')} data-testid="ready-expiry-days" />
          <span>
            {text('ready.expiryAfter')}{' '}
            <input
              type="number"
              inputMode="numeric"
              min={minDays}
              max={maxDays}
              value={days}
              onChange={(e) => {
                setDays(e.target.value);
                setExpiry('days');
              }}
              aria-label={text('ready.daysLabel')}
              data-testid="ready-days"
              className="days-input"
            />{' '}
            {text('ready.days')}
          </span>
        </label>
        <label className="choice">
          <input type="radio" name="ready-expiry" checked={expiry === 'none'} onChange={() => setExpiry('none')} data-testid="ready-expiry-none" />
          <span>{text('ready.expiryNone')}</span>
        </label>
      </fieldset>
      {expiry === 'days' && !daysOk && (
        <p className="tier-a" data-testid="ready-days-bad">
          {format('ready.daysRange', { min: String(minDays), max: String(maxDays) })}
        </p>
      )}
      <p className="tier-b">{text('ready.idleRule')}</p>
      <button
        type="button"
        className="btn"
        disabled={expiry === 'days' && !daysOk}
        onClick={() => held.open({ action: 'setIdle', idle: expiry === 'none' ? 0 : daysN * DAY })}
        data-testid="ready-idle-review"
      >
        {text('ready.reviewIdle')}
      </button>

      <h3>{text('ready.heldTitle')}</h3>
      {!r.complete && <p className="tier-a">{text('preset.readyIncomplete')}</p>}
      {r.held === null ? (
        <p className="tier-a">{text('preset.readyUnread')}</p>
      ) : r.held.length === 0 ? (
        <p className="tier-b" data-testid="ready-none">
          {text('ready.none')}
        </p>
      ) : (
        <ul className="plain" data-testid="ready-held">
          {r.held.map((h) => {
            // The read keeps `pending` only for a top-up still waiting; a
            // matured one is already in `movable`. The clock decides when a
            // waiting one can no longer be cancelled.
            const waiting = h.pending > 0n && nowSec < h.pendingAt;
            const releasable = h.movable > 0n;
            const amount = (n: bigint) => tokenAmount(n, h.asset, meta ?? null, format);
            return (
              <li key={h.asset} data-testid="ready-asset" data-asset={h.asset} data-status={h.status ?? ''}>
                <p className="row-head">
                  {h.movable === 0n
                    ? format('ready.heldNothing', { token: assetName(h.asset, meta ?? null) })
                    : format(h.movableExact ? 'ready.heldLine' : 'ready.heldLineAtMost', { amount: amount(h.movable) })}
                </p>
                <p className="tier-b" data-testid="ready-counts">
                  {countsLine(h, amount, copy)}
                </p>
                {waiting && (
                  <p className="tier-b">
                    {format('ready.topUpLine', { amount: amount(h.pending), at: formatUtc(h.pendingAt) })}
                  </p>
                )}
                <p className="tier-b">
                  {releasable && (
                    <button type="button" className="btn" onClick={() => held.open({ action: 'release', asset: h.asset })} data-testid="ready-release">
                      {text('ready.releaseButton')}
                    </button>
                  )}{' '}
                  {waiting && (
                    <button type="button" className="btn" onClick={() => held.open({ action: 'cancelTopUp', asset: h.asset })} data-testid="ready-cancel">
                      {text('ready.cancelButton')}
                    </button>
                  )}
                </p>
              </li>
            );
          })}
        </ul>
      )}
      <p className="tier-b">{text('ready.addNotHere')}</p>
    </section>
  );
}

/**
 * Whether one asset's Ready counts now and until when, or why it counts
 * nothing (VLT-332): expired after its idle period, the account locked, off
 * or retired, voided by a change of mode, or no free balance behind it.
 */
function countsLine(h: ReadyHeld, amount: (n: bigint) => string, copy: Pick<CopyAccess, 'text' | 'format'>): string {
  const { text, format } = copy;
  if (h.amount > 0n && h.readyUntil > 0 && h.untilIsLatest) return format('ready.countsUntilLatest', { amount: amount(h.amount), at: formatUtc(h.readyUntil) });
  if (h.amount > 0n) return h.readyUntil > 0 ? format('ready.countsUntil', { amount: amount(h.amount), at: formatUtc(h.readyUntil) }) : format('ready.countsNoExpiry', { amount: amount(h.amount) });
  switch (h.status) {
    case 'expired':
      return h.readyUntil > 0 ? format('ready.nilExpired', { at: formatUtc(h.readyUntil) }) : text('ready.nilExpiredUndated');
    case 'locked':
      return text('ready.nilLocked');
    case 'notProtected':
      return text('ready.nilOff');
    case 'retired':
      return text('ready.nilRetired');
    case 'voided':
      return text('ready.nilVoided');
    case 'counts':
      // Counts, but nothing free behind it, or only a top-up still waiting.
      return h.movable > 0n ? text('ready.nilNoFree') : text('ready.nilWaiting');
    default:
      return text('ready.nilUnread');
  }
}

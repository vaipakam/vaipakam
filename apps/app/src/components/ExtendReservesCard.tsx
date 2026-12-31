/**
 * #2814 / #3808 — the Claims page's card for borrowing reserves: money a
 * wallet set aside in its vault for a borrowing (a group of its loans that
 * share reserves and standing instructions), for the loans' standing
 * instructions and automatic extensions. It is the depositor's own and
 * withdrawable at any time, so every reserve is listed here, by borrowing and
 * kind (payment or collateral), with what (if anything) can still draw it.
 */
import { useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { Address } from 'viem';
import { copy } from '../content/copy';
import { useTokenMeta } from '../contracts/erc20';
import { formatTokenAmount } from '../lib/format';
import { PAYMENT_RESERVE, reserveKey, useMyExtendReserves, useReserveOutcomes, type ReserveRow } from '../data/autoExtend';
import { ReserveWithdraw } from './AutoExtendCard';

function ReserveItem({ row }: { row: ReserveRow }) {
  const meta = useTokenMeta(row.asset as Address);
  const [busy, setBusy] = useState(false);
  const r = copy.autoExtend.reserve;
  const c = copy.autoExtend.claims;
  const amount = meta.data
    ? `${formatTokenAmount(row.reserved, meta.data.decimals)} ${meta.data.symbol}`
    : meta.isError
      ? copy.claims.row.amountUnreadableInline
      : copy.claims.row.amountLoadingInline;
  return (
    // `data-amount` says whether the amount is in the token's units yet
    // (loading, ready, or unavailable when the token could not be read); the
    // live drive judges the row's amount only once it is ready.
    <li
      className="item-row"
      style={{ alignItems: 'flex-start' }}
      data-amount={meta.data ? 'ready' : meta.isError ? 'unavailable' : 'loading'}
    >
      <span className="row-main">
        <span className="row-title">
          {c.rowTitle(row.borrowingId.toString())} · {row.kind === PAYMENT_RESERVE ? c.payment : c.collateral}
        </span>
        <span className="row-sub" style={{ display: 'block' }}>
          {r.leftover(amount)}
        </span>
        {row.loans.length > 0 ? (
          <span className="row-sub" style={{ display: 'block' }}>
            {c.loans}{' '}
            {row.loans.map((id, i) => (
              <span key={id.toString()}>
                {i > 0 ? ', ' : null}
                <Link to={`/positions/${id.toString()}`}>#{id.toString()}</Link>
              </span>
            ))}
          </span>
        ) : null}
        <span className="row-sub" style={{ display: 'block' }}>
          {row.use === 'kept' ? r.kept : row.use === 'ended' ? r.ended : r.notHolder}
        </span>
        <span style={{ display: 'block', marginTop: 8 }}>
          <ReserveWithdraw
            borrowingId={row.borrowingId}
            kind={row.kind}
            reserved={row.reserved}
            meta={meta.data}
            metaFailed={meta.isError}
            busy={busy}
            setBusy={setBusy}
          />
        </span>
      </span>
    </li>
  );
}

/**
 * Where reserve discovery stands, published for a reader of the page (the
 * live drive), the way the forced-close card publishes its state: `loading`
 * until the list and every row's chain read have answered, `empty` when they
 * answered with nothing, `unavailable` when the list could not be read, and
 * `listed` otherwise. `data-unread` names borrowings whose row could not be read
 * and `data-truncated` a list cut short, so a reader never takes a row
 * missing for one of those reasons as a reserve that is not there.
 */
function DiscoveryState({ state, unread = [], truncated = false }: { state: 'loading' | 'empty' | 'unavailable' | 'listed'; unread?: readonly bigint[]; truncated?: boolean }) {
  return (
    <span
      hidden
      data-testid="extend-reserves-state"
      data-state={state}
      data-unread={unread.join(',')}
      data-truncated={truncated ? 'true' : 'false'}
    />
  );
}

/** Renders nothing visible for a wallet with no extension reserve. */
export function ExtendReservesCard() {
  const reserves = useMyExtendReserves();
  const outcomes = useReserveOutcomes();
  const c = copy.autoExtend.claims;
  // A withdrawal this session clears its row, so its outcome is listed here
  // on its own rather than with the row.
  // Keyed `${borrowingId}:${kind}` (`reserveKey`).
  const outcomeList = Object.entries(outcomes).map(([key, text]) => (
    <div key={key} className="banner banner-info" role="status" style={{ marginTop: 12 }}>
      <span className="banner-body">
        <span style={{ display: 'block' }}>
          {c.rowTitle(key.split(':')[0] ?? '')} ·{' '}
          {key.endsWith(`:${PAYMENT_RESERVE}`) ? c.payment : c.collateral}
        </span>
        {text}
      </span>
    </div>
  ));
  // A failed read (or refresh: the hook drops a cached list behind one, as
  // it may already have been withdrawn or drawn) says it could not check.
  const data = reserves.isError ? null : reserves.data;
  if (data === undefined) return <DiscoveryState state="loading" />;
  const header = (
    <div className="card-title">
      <CalendarClock aria-hidden />
      <h2 style={{ margin: 0 }}>{c.title}</h2>
    </div>
  );
  if (data === null) {
    return (
      <section className="card" style={{ marginBottom: 16 }}>
        <DiscoveryState state="unavailable" />
        {header}
        <p className="muted">{c.unavailable}</p>
        {outcomeList}
      </section>
    );
  }
  const { rows, unread, truncated } = data;
  // A cut-short list with nothing in it has not shown there is nothing.
  if (rows.length === 0 && unread.length === 0 && !truncated && outcomeList.length === 0) {
    return <DiscoveryState state="empty" />;
  }
  return (
    <section className="card" style={{ marginBottom: 16 }} data-testid="extend-reserves">
      <DiscoveryState state="listed" unread={unread} truncated={truncated} />
      {header}
      <p className="muted">
        {c.lede} {copy.autoExtend.reserve.releaseRule}
      </p>
      <ul className="row-list" style={{ listStyle: 'none', padding: 0 }}>
        {rows.map((row) => (
          <ReserveItem key={reserveKey(row.borrowingId, row.kind)} row={row} />
        ))}
      </ul>
      {unread.map((id) => (
        <p key={id.toString()} className="muted">
          {c.unread(id.toString())}
        </p>
      ))}
      {truncated ? <p className="muted">{c.truncated}</p> : null}
      {outcomeList}
    </section>
  );
}

/** Whether the card shows anything: "Nothing to claim" must not sit under a
 *  listed reserve, a cut-short list, or a check that could not be made. */
export function useExtendReservesListed(): boolean {
  const q = useMyExtendReserves();
  const d = q.isError ? null : q.data;
  if (d === undefined) return false;
  if (d === null) return true;
  return d.rows.length > 0 || d.unread.length > 0 || d.truncated;
}

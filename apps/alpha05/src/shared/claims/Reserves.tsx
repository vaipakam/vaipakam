import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { useTokenMeta, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { worldKey } from '../reads/identityKey';
import { IndexerUnavailable } from '../reads/world/indexerClient';
import { useWorldRail } from '../reads/world/WorldRailContext';
import { indexMayMiss, indexWhole } from '../reads/world/ingestHealth';
import { IndexNote } from '../ui/IndexNote';
import { useTxEntries, useTxStore } from '../tx/txStore';
import { reviewIdentity } from '../ui/ActionFlow';
import { FormField } from '../ui/FormField';
import { OwnStamp } from '../ui/OwnStamp';
import { readPaused } from './sellerClaim';
import { ChainFindsNote, chainFindsNoteFacts, useChainFinds, useRememberShown } from './chainFinds';
import { discoverReserveBorrowings, readBorrowingOf, readReserveRows, reserveDrawable, reserveRowShown, reserveVerdict, type ReserveKind, type ReserveRow } from './reserve';
import { reserveCopyKey, type ReserveReview } from './reserveReview';
import type { FrozenState } from '../sanctions/posture';
import { RESERVE_KEY_PREFIX, ReserveWithdraw, reserveKey, reserveSuffix, reserveWords, useReserveHeld } from './ReserveWithdraw';

/** How often the index is asked again for the wallet's reserve borrowings. */
const DISCOVERY_POLL_MS = 60_000;

/**
 * Claims › Borrowing reserves (LN-62, #4537 A4): each reserve, payment or
 * collateral, that this wallet set aside for a borrowing and has some left.
 * This is where a reserve is taken back once its loans have ended: a loan
 * page reads only the borrowing its loan counts in now. The index names the
 * borrowings (a funding or withdrawal filed under this wallet); each is then
 * read from the chain as the withdrawal reads it, and only the chain decides
 * what is reserved, whether an extension can still draw on it and whether it
 * can be taken back now. A running loan can also be looked up by its number:
 * the chain names the borrowing it counts in (a loan that has ended counts in
 * none, so its borrowing is found through the list only). A withdrawal in
 * progress stays on screen until its finish card is closed, whatever the
 * latest list says.
 */
export function Reserves({ own, chain, frozen }: { own: OwnStateClient; chain: SupportedChain; frozen?: FrozenState }) {
  const { text, format } = useCopy();
  const world = useWorldRail();
  const wallet = own.account;
  const diamond = chain.diamondAddress;
  const configured = world.indexer.origin !== null;
  const discovery = useQuery({
    queryKey: worldKey(chain.chainId, 'reserveBorrowings', wallet.toLowerCase()),
    queryFn: () => discoverReserveBorrowings(world.indexerFor(chain.chainId), chain.chainId, wallet),
    enabled: configured,
    refetchInterval: DISCOVERY_POLL_MS,
    refetchIntervalInBackground: false,
    staleTime: DISCOVERY_POLL_MS / 2,
    retry: 1,
  });
  const [lookupText, setLookupText] = useState('');
  const lookup = /^\d+$/.test(lookupText.trim()) && BigInt(lookupText.trim()) > 0n ? BigInt(lookupText.trim()) : null;

  // The borrowing a looked-up loan counts in now (0: none).
  const lookedUp = useOwnRead(['reserveLookup', diamond, lookup?.toString() ?? ''], (c) => readBorrowingOf(c, diamond, lookup ?? 0n), { enabled: lookup !== null });
  const lookupBorrowing = lookup !== null && lookedUp.data !== null && lookedUp.data !== undefined && lookedUp.data > 0n ? lookedUp.data : null;
  // #4427: when the index cannot name every borrowing, the chain is read
  // too (the wallet's position tokens and the borrowings this browser showed it).
  // An index that is rebuilding cannot name them all either (#3733).
  const mayMiss = configured && indexMayMiss(world.freshnessFor(chain.chainId));
  const indexShort = !configured || mayMiss || discovery.status === 'error' || discovery.data?.complete === false;
  const chainFinds = useChainFinds('borrowing', own, chain, indexShort);
  const found = discovery.data?.borrowingIds ?? [];
  const ids = [...new Set([...found, ...chainFinds.ids, ...(lookupBorrowing !== null ? [lookupBorrowing] : [])].map((i) => i.toString()))].map((s) => BigInt(s)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rows = useOwnRead(
    ['reserve', diamond, ids.join(',')],
    async (c) => {
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [paused, list] = await Promise.all([readPaused(c, diamond, block), Promise.all(ids.map((id) => readReserveRows(c, diamond, id, wallet, block)))]);
      return { paused, list: list.flat() };
    },
    { enabled: ids.length > 0 },
  );
  const list = rows.data?.list ?? [];
  const shown = list.filter((r) => reserveRowShown(r));
  useRememberShown('borrowing', own, chain, [...new Set(shown.map((r) => r.borrowingId))]);
  const drawn = new Set(shown.map((r) => reserveSuffix(r.borrowingId, r.kind)));
  const held = useHeldReserveFlows(reviewIdentity(own)).filter((h) => !drawn.has(reserveSuffix(h.borrowingId, h.kind)));
  const assets = list.flatMap((r) => (r.reserve ? [r.reserve.asset] : []));
  const meta = useTokenMeta(assets).data;
  // A failed poll keeps the last list, so a failure is said whether or not a
  // list is cached, and nothing is said empty until discovery answers again.
  const discoveryFailed = !configured || discovery.status === 'error';
  const discoveryCached = discovery.data !== undefined;
  const failure = discovery.error;
  const discoveryReason = !configured
    ? text('sellerClaim.noIndex')
    : failure instanceof IndexerUnavailable
      ? text(
          failure.why === 'network'
            ? 'sellerClaim.indexNetwork'
            : failure.why === 'shape'
              ? 'sellerClaim.indexShape'
              : failure.why === 'status'
                ? 'sellerClaim.indexStatus'
                : 'sellerClaim.noIndex',
        )
      : ((failure as Error | null)?.message ?? '');
  const lookupRows = lookupBorrowing !== null ? list.filter((r) => r.borrowingId === lookupBorrowing) : [];
  // A looked-up loan that counts in no borrowing, or whose borrowing holds
  // nothing of this wallet's in either reserve, says so; an unread lookup
  // says that instead.
  const lookupNothing =
    lookup !== null && lookedUp.data !== null && lookedUp.data !== undefined && (lookedUp.data === 0n || (lookupRows.length > 0 && !lookupRows.some((r) => reserveRowShown(r))));
  const settled = configured && indexWhole(world.freshnessFor(chain.chainId)) && discovery.status === 'success' && discovery.data.complete && (ids.length === 0 || (rows.data !== null && rows.error === null));

  return (
    <section className="home-section" aria-labelledby="claims-reserves">
      <h2 id="claims-reserves">{text('reserve.sectionTitle')}</h2>
      {ids.length > 0 && <OwnStamp reads={[rows]} />}
      {configured && discovery.data === undefined && discovery.status !== 'error' && <p className="tier-b">{text('reserve.reading')}</p>}
      {discoveryFailed && (
        <p className="tier-a" data-testid="reserve-failed">
          {format(configured && discoveryCached ? 'reserve.discoveryStale' : 'reserve.discoveryFailed', { reason: discoveryReason })}
        </p>
      )}
      {discovery.data?.complete === false && <p className="tier-a">{text('reserve.discoveryIncomplete')}</p>}
      {configured && <IndexNote chainId={chain.chainId} />}
      <ChainFindsNote finds={chainFindsNoteFacts(chainFinds)} prefix="reserve" testId="reserve-chain" />
      {rows.state === 'failed' && rows.data === null && <p className="tier-a">{format('reserve.rowsFailed', { reason: rows.error ?? '' })}</p>}
      {shown.length + held.length > 0 && (
        <ul className="rows" data-testid="reserve-rows">
          {shown.map((r) => (
            <ReserveCard key={reserveSuffix(r.borrowingId, r.kind)} row={r} paused={rows.data?.paused ?? null} frozen={frozen} readAt={rows.readAt ?? 0} own={own} chain={chain} meta={meta} />
          ))}
          {held.map((h) => (
            <HeldReserveCard key={reserveSuffix(h.borrowingId, h.kind)} borrowingId={h.borrowingId} kind={h.kind} own={own} chain={chain} meta={meta} />
          ))}
        </ul>
      )}
      {settled && shown.length === 0 && held.length === 0 && lookup === null && (
        <p className="tier-b home-empty" data-testid="reserve-empty">
          {text('reserve.empty')}
        </p>
      )}
      <div className="queue-lookup">
        <FormField
          label={text('reserve.lookupLabel')}
          hint={text('reserve.lookupHint')}
          error={lookupText.trim() !== '' && lookup === null ? text('sellerClaim.lookupInvalid') : null}
        >
          {(f) => (
            <input
              id={f.id}
              aria-describedby={f.describedBy}
              aria-invalid={f.invalid}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="12"
              value={lookupText}
              onChange={(e) => setLookupText(e.target.value)}
              data-testid="reserve-lookup"
            />
          )}
        </FormField>
        {lookup !== null && lookedUp.state === 'failed' && lookedUp.data === null && <p className="tier-a">{text('reserve.lookupUnread')}</p>}
        {lookupNothing && (
          <p className="tier-b" data-testid="reserve-lookup-nothing">
            {format('reserve.lookupNothing', { id: lookup.toString() })}
          </p>
        )}
      </div>
      <WhyLink summaryKey="reserve.whySummary" detailKey="reserve.why" />
    </section>
  );
}

/** One reserve of one borrowing: its kind and token, its loans, what is
 *  reserved, whether a step can still draw on it, and the withdrawal when the
 *  rule opens it.
 *  An open withdrawal stays drawn whatever the latest read. */
function ReserveCard({
  row,
  paused,
  frozen,
  readAt,
  own,
  chain,
  meta,
}: {
  row: ReserveRow;
  paused: boolean | null;
  frozen: FrozenState | undefined;
  readAt: number;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
}) {
  const copy = useCopy();
  const { text, format } = copy;
  const flow = useReserveHeld(row.borrowingId, row.kind);
  const id = reserveSuffix(row.borrowingId, row.kind);
  const words = reserveWords(meta, format);
  const panel = flow.held ? <ReserveWithdraw borrowingId={row.borrowingId} kind={row.kind} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} /> : null;
  const head = (
    <>
      <p className="row-head">{format('reserve.borrowingHead', { id: row.borrowingId.toString() })}</p>
      <p className="tier-b" data-testid={`reserve-kind-${id}`}>
        {text(reserveCopyKey(row.kind, 'kind'))}
      </p>
      {row.loans === null ? (
        <p className="tier-a">{text('reserve.loansUnread')}</p>
      ) : (
        row.loans.length > 0 && (
          <p className="tier-b" data-testid={`reserve-loans-${id}`}>
            {text('reserve.loansLabel')}{' '}
            {row.loans.map((l, i) => (
              <span key={l.loanId.toString()}>
                {i > 0 && ', '}
                <Link to={`/positions/${l.loanId.toString()}`}>{format('sellerClaim.loanHead', { id: l.loanId.toString() })}</Link>
              </span>
            ))}
          </p>
        )
      )}
    </>
  );
  if (row.reserve === null) {
    return (
      <li className="card" data-reserve-row={id}>
        {head}
        <p className="tier-a">{text('reserve.rowUnread')}</p>
        {panel}
      </li>
    );
  }
  const f = row.reserve;
  const drawable = reserveDrawable(row, own.account);
  const verdict = reserveVerdict(row, paused, copy, readAt, frozen);
  return (
    <li className="card" data-reserve-row={id}>
      {head}
      <dl className="facts">
        <dt className="tier-b">{text('reserve.rowReserved')}</dt>
        <dd data-testid={`reserve-amount-${id}`}>{words.amount(f.asset, f.reserved, false)}</dd>
      </dl>
      <p className={drawable === null ? 'tier-a' : 'tier-b'} data-testid={`reserve-draw-${id}`} data-drawable={String(drawable)}>
        {text(reserveCopyKey(row.kind, drawable === true ? 'drawable' : drawable === false ? 'notDrawable' : 'drawUnread'))}
      </p>
      {panel ?? (
        <>
          {verdict.state === 'open' && (
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={() => flow.setOpen(true)} data-testid={`reserve-withdraw-${id}`}>
                {text('reserve.action')}
              </button>
            </div>
          )}
          {verdict.state !== 'open' && (
            <p className={verdict.state === 'unknown' ? 'tier-a' : 'tier-b'} data-code={verdict.refusals[0]?.code}>
              {verdict.refusals[0]?.reason}
            </p>
          )}
        </>
      )}
    </li>
  );
}

/** The reserve withdrawals the store holds for this wallet, from the review
 *  each stored, so a withdrawal outlives the row that started it. */
function useHeldReserveFlows(identity: string | null): { borrowingId: bigint; kind: ReserveKind }[] {
  const store = useTxStore();
  const entries = useTxEntries();
  if (identity === null) return [];
  return entries.flatMap(([key]) => {
    if (!key.startsWith(RESERVE_KEY_PREFIX)) return [];
    const review = store.value<ReserveReview>(`${key}:review`);
    if (!review || review.identity !== identity) return [];
    // A review stored before the kind was recorded is the payment reserve's.
    const kind: ReserveKind = review.kind ?? 0;
    if (reserveKey(review.borrowingId, kind) !== key) return [];
    return [{ borrowingId: review.borrowingId, kind }];
  });
}

/** A borrowing the list no longer shows, drawn while its withdrawal is held
 *  so the progress and the finish card stay reachable until the reader
 *  closes them. */
function HeldReserveCard({ borrowingId, kind, own, chain, meta }: { borrowingId: bigint; kind: ReserveKind; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const flow = useReserveHeld(borrowingId, kind);
  if (!flow.held) return null;
  return (
    <li className="card" data-reserve-row={reserveSuffix(borrowingId, kind)}>
      <p className="row-head">{format('reserve.borrowingHead', { id: borrowingId.toString() })}</p>
      <p className="tier-b">{text(reserveCopyKey(kind, 'kind'))}</p>
      <ReserveWithdraw borrowingId={borrowingId} kind={kind} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
    </li>
  );
}

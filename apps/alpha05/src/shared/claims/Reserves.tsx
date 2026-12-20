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
import { useTxEntries, useTxStore } from '../tx/txStore';
import { reviewIdentity } from '../ui/ActionFlow';
import { FormField } from '../ui/FormField';
import { OwnStamp } from '../ui/OwnStamp';
import { readPaused } from './sellerClaim';
import { ChainFindsNote, chainFindsNoteFacts, useChainFinds, useRememberShown } from './chainFinds';
import { discoverReserveBorrowings, readBorrowingOf, readReserveRow, reserveDrawable, reserveRowShown, reserveVerdict, type ReserveRow } from './reserve';
import type { ReserveReview } from './reserveReview';
import type { FrozenState } from '../sanctions/posture';
import { RESERVE_KEY_PREFIX, ReserveWithdraw, reserveKey, reserveWords, useReserveHeld } from './ReserveWithdraw';
import { RESERVE_MOVE_KEY_PREFIX, ReserveMove, reserveMoveKey, useReserveMoveHeld } from './ReserveMove';
import type { MoveReview } from './reserveMoveReview';

/** How often the index is asked again for the wallet's reserve borrowings. */
const DISCOVERY_POLL_MS = 60_000;

/**
 * Claims › Extension reserves (LN-62): each borrowing for which this wallet
 * set aside the lending token and has some left. The index names the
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
  const indexShort = !configured || discovery.status === 'error' || discovery.data?.complete === false;
  const chainFinds = useChainFinds('borrowing', own, chain, indexShort);
  const found = discovery.data?.borrowingIds ?? [];
  const ids = [...new Set([...found, ...chainFinds.ids, ...(lookupBorrowing !== null ? [lookupBorrowing] : [])].map((i) => i.toString()))].map((s) => BigInt(s)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const rows = useOwnRead(
    ['reserve', diamond, ids.join(',')],
    async (c) => {
      const block = await c.getBlockNumber({ cacheTime: 0 });
      const [paused, list] = await Promise.all([readPaused(c, diamond, block), Promise.all(ids.map((id) => readReserveRow(c, diamond, id, wallet, block)))]);
      return { paused, list };
    },
    { enabled: ids.length > 0 },
  );
  const list = rows.data?.list ?? [];
  const shown = list.filter((r) => reserveRowShown(r));
  useRememberShown('borrowing', own, chain, shown.map((r) => r.borrowingId));
  const drawn = new Set(shown.map((r) => r.borrowingId.toString()));
  const held = useHeldReserveFlows(reviewIdentity(own)).filter((h) => !drawn.has(h.borrowingId.toString()));
  // A move whose source reserve is now empty drops out of the list; it stays
  // drawn while held, so its progress and finish card stay reachable.
  const heldMoves = useHeldMoveFlows(reviewIdentity(own)).filter((h) => !shown.some((r) => r.borrowingId === h.from && (r.collateral?.reserved ?? 0n) > 0n));
  const assets = [
    ...list.flatMap((r) => [...(r.reserve ? [r.reserve.asset] : []), ...(r.collateral ? [r.collateral.asset] : [])]),
    ...heldMoves.flatMap((h) => (h.source ? [h.source.asset] : [])),
  ];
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
  const lookupRow = lookupBorrowing !== null ? (list.find((r) => r.borrowingId === lookupBorrowing) ?? null) : null;
  // A looked-up loan that counts in no borrowing, or whose borrowing holds
  // nothing of this wallet's, says so; an unread lookup says that instead.
  const lookupNothing = lookup !== null && lookedUp.data !== null && lookedUp.data !== undefined && (lookedUp.data === 0n || (lookupRow !== null && !reserveRowShown(lookupRow)));
  const settled = discovery.status === 'success' && discovery.data.complete && (ids.length === 0 || (rows.data !== null && rows.error === null));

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
      <ChainFindsNote finds={chainFindsNoteFacts(chainFinds)} prefix="reserve" testId="reserve-chain" />
      {rows.state === 'failed' && rows.data === null && <p className="tier-a">{format('reserve.rowsFailed', { reason: rows.error ?? '' })}</p>}
      {shown.length + held.length + heldMoves.length > 0 && (
        <ul className="rows" data-testid="reserve-rows">
          {shown.map((r) => (
            <ReserveCard key={r.borrowingId.toString()} row={r} paused={rows.data?.paused ?? null} frozen={frozen} readAt={rows.readAt ?? 0} own={own} chain={chain} meta={meta} />
          ))}
          {held.map((h) => (
            <HeldReserveCard key={h.borrowingId.toString()} borrowingId={h.borrowingId} own={own} chain={chain} meta={meta} />
          ))}
          {heldMoves.map((h) => (
            <HeldMoveCard key={`move-${h.from.toString()}`} from={h.from} source={h.source} own={own} chain={chain} meta={meta} />
          ))}
        </ul>
      )}
      {settled && shown.length === 0 && held.length === 0 && heldMoves.length === 0 && lookup === null && (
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

/** One borrowing's reserve: its loans, what is reserved, whether an
 *  extension can still draw on it, and the withdrawal when the rule opens it.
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
  const flow = useReserveHeld(row.borrowingId);
  const id = row.borrowingId.toString();
  const words = reserveWords(meta, format);
  const panel = flow.held ? <ReserveWithdraw borrowingId={row.borrowingId} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} /> : null;
  const head = (
    <>
      <p className="row-head">{format('reserve.borrowingHead', { id })}</p>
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
  const collateral = row.collateral !== null && row.collateral.reserved > 0n ? row.collateral : null;
  // #4534 — the collateral reserve, which can move to another of this
  // wallet's borrowings; shown only while something is reserved in it.
  const collateralPart = collateral && (
    <CollateralReservePart from={row.borrowingId} source={collateral} paused={paused} own={own} chain={chain} meta={meta} />
  );
  if (f.reserved === 0n && !flow.held) {
    return (
      <li className="card" data-reserve-row={id}>
        {head}
        {collateralPart}
      </li>
    );
  }
  return (
    <li className="card" data-reserve-row={id}>
      {head}
      <dl className="facts">
        <dt className="tier-b">{text('reserve.rowReserved')}</dt>
        <dd data-testid={`reserve-amount-${id}`}>{words.amount(f.asset, f.reserved, false)}</dd>
      </dl>
      <p className={drawable === null ? 'tier-a' : 'tier-b'} data-testid={`reserve-draw-${id}`} data-drawable={String(drawable)}>
        {text(drawable === true ? 'reserve.drawable' : drawable === false ? 'reserve.notDrawable' : 'reserve.drawUnread')}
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
      {collateralPart}
    </li>
  );
}

/** #4534 — one borrowing's collateral reserve and the move to another of
 *  this wallet's borrowings. The move's own review decides; the list only
 *  offers it while the protocol is not known to be paused. */
function CollateralReservePart({
  from,
  source,
  paused,
  own,
  chain,
  meta,
}: {
  from: bigint;
  source: NonNullable<ReserveRow['collateral']>;
  paused: boolean | null;
  own: OwnStateClient;
  chain: SupportedChain;
  meta: TokenMetaMap | null;
}) {
  const { text, format } = useCopy();
  const flow = useReserveMoveHeld(from);
  const words = reserveWords(meta, format);
  const id = from.toString();
  return (
    <div data-testid={`reserve-collateral-${id}`}>
      <dl className="facts">
        <dt className="tier-b">{text('reserveMove.rowReserved')}</dt>
        <dd data-testid={`reserve-collateral-amount-${id}`}>{words.amount(source.asset, source.reserved, false)}</dd>
      </dl>
      {flow.held ? (
        <ReserveMove from={from} source={source} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
      ) : paused === true ? (
        <p className="tier-b" data-code="EnforcedPause">
          {text('reserveMove.paused')}
        </p>
      ) : (
        <div className="form-actions">
          <button type="button" className="btn" onClick={() => flow.setOpen(true)} data-testid={`reserve-move-${id}`}>
            {text('reserveMove.action')}
          </button>
        </div>
      )}
    </div>
  );
}

/** The reserve withdrawals the store holds for this wallet, from the review
 *  each stored, so a withdrawal outlives the row that started it. */
function useHeldReserveFlows(identity: string | null): { borrowingId: bigint }[] {
  const store = useTxStore();
  const entries = useTxEntries();
  if (identity === null) return [];
  return entries.flatMap(([key]) => {
    if (!key.startsWith(RESERVE_KEY_PREFIX)) return [];
    const review = store.value<ReserveReview>(`${key}:review`);
    if (!review || review.identity !== identity || reserveKey(review.borrowingId) !== key) return [];
    return [{ borrowingId: review.borrowingId }];
  });
}

/** A borrowing the list no longer shows, drawn while its withdrawal is held
 *  so the progress and the finish card stay reachable until the reader
 *  closes them. */
function HeldReserveCard({ borrowingId, own, chain, meta }: { borrowingId: bigint; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { format } = useCopy();
  const flow = useReserveHeld(borrowingId);
  if (!flow.held) return null;
  return (
    <li className="card" data-reserve-row={borrowingId.toString()}>
      <p className="row-head">{format('reserve.borrowingHead', { id: borrowingId.toString() })}</p>
      <ReserveWithdraw borrowingId={borrowingId} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
    </li>
  );
}

/** The collateral reserve moves the store holds for this wallet. */
function useHeldMoveFlows(identity: string | null): { from: bigint; source: MoveReview['source'] }[] {
  const store = useTxStore();
  const entries = useTxEntries();
  if (identity === null) return [];
  return entries.flatMap(([key]) => {
    if (!key.startsWith(RESERVE_MOVE_KEY_PREFIX)) return [];
    const review = store.value<MoveReview>(`${key}:review`);
    if (!review || review.identity !== identity || reserveMoveKey(review.from) !== key) return [];
    return [{ from: review.from, source: review.source }];
  });
}

/** A move whose source no longer shows, drawn while it is held. */
function HeldMoveCard({ from, source, own, chain, meta }: { from: bigint; source: MoveReview['source']; own: OwnStateClient; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const { format } = useCopy();
  const flow = useReserveMoveHeld(from);
  if (!flow.held || source === null) return null;
  return (
    <li className="card" data-reserve-row={from.toString()}>
      <p className="row-head">{format('reserve.borrowingHead', { id: from.toString() })}</p>
      <ReserveMove from={from} source={source} chain={chain} own={own} meta={meta} onClose={() => flow.setOpen(null)} />
    </li>
  );
}

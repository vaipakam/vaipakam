/**
 * Activity — the wallet's Vaipakam history (advanced navigation).
 * Rows come from the indexer; kinds are shown as readable labels with
 * loan/offer links back into the app.
 */
import { Fragment, useMemo, useState } from 'react';
import { ExternalLink, History, LoaderCircle, SearchCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { useWalletModal } from '../chain/walletModal';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useMyLoansFull } from '../data/hooks';
import {
  fetchActivity,
  fetchParticipantLoanIds,
  readPendingActivity,
  type IndexedActivityEvent,
} from '../data/indexer';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { MarketFreshnessNote } from '../components/MarketFreshnessNote';
import { formatTimeAgo, shortAddress } from '../lib/format';
import {
  coalesceByTx,
  isWalletActivity,
  legText,
  rowValue,
  otherVaults,
  saleProceedsShares,
  type SaleShare,
  type ActivityRowView,
  type LegLabels,
  type LegMeta,
  type RowValue,
  type ValueLeg,
} from '../lib/activityView';
import {
  mergeFeed,
  readRepairObservations,
  type RepairObservation,
} from '../lib/repairObservation';
import { catalogText } from '../lib/catalogText';
import { useTokenMeta } from '../contracts/erc20';
import { signalAware } from '../chain/railHealth';

const LEG_LABELS: LegLabels = {
  loading: (token) => copy.activity.valueLoading(token),
  unreadable: (amount, token) => copy.activity.valueUnreadable(amount, token),
  get quantityUnknown() {
    return copy.activity.quantityUnknown;
  },
};

/** #2383 — one thing the row moved or offered, as the indexer normalized it.
 *  Token details load only for a fungible amount; while they load, or if they
 *  cannot be read, the leg says so rather than vanishing. */
function ValueLegText({ leg }: { leg: ValueLeg }) {
  const meta = useTokenMeta(leg.kind === 'token' ? leg.asset : undefined);
  const state: LegMeta = meta.data
    ? { status: 'ready', decimals: meta.data.decimals, symbol: meta.data.symbol }
    : meta.isError
      ? { status: 'unreadable' }
      : { status: 'loading' };
  return <>{legText(leg, state, LEG_LABELS)}</>;
}

/** Every value leg of the row's action, joined — plus a disclosure when the
 *  action also moved something not itemised (#2383 r1). */
function RowValueText({ value }: { value: RowValue }) {
  if (value.legs.length === 0) return <>{copy.activity.valueNotRecorded}</>;
  return (
    <>
      {value.legs.map((leg, i) => (
        <Fragment key={i}>
          {i > 0 ? ' + ' : ''}
          <ValueLegText leg={leg} />
        </Fragment>
      ))}
      {value.unstated ? ` ${copy.activity.valuePlusUnstated}` : ''}
    </>
  );
}

/** #2876 — the viewer's own part of a collateral sale, and whether it was
 *  paid to their wallet or is held for their claim. */
function SaleShareLine({ share }: { share: SaleShare }) {
  const meta = useTokenMeta(share.leg.asset);
  const state: LegMeta = meta.data
    ? { status: 'ready', decimals: meta.data.decimals, symbol: meta.data.symbol }
    : meta.isError
      ? { status: 'unreadable' }
      : { status: 'loading' };
  const amount = legText(share.leg, state, LEG_LABELS);
  const line =
    share.role === 'lender'
      ? copy.activity.saleShareLender(amount)
      : share.held
        ? copy.activity.saleShareBorrowerHeld(amount)
        : copy.activity.saleShareBorrowerPaid(amount);
  return (
    <>
      <br />
      <span className="row-sub">{line}</span>
    </>
  );
}

/** UX-008 — one coalesced transaction as a readable row: plain-language
 *  action, a single substance sub-line (loan/offer id · who acted · when
 *  · how many sub-events it stood in for), and an explorer link. */
function ActivityRow({
  row,
  explorer,
  me,
}: {
  row: ActivityRowView;
  explorer: string;
  me: string | undefined;
}) {
  const { event, label, labelSource, hiddenCount } = row;
  // Prefer the translated catalog label (per kind, per destination for a
  // status edge into an end state, or per outcome for an Auto-lend withdrawal); fall back to the pure module's label for
  // a kind the app doesn't map yet (English — unavoidable for an unknown
  // event).
  const displayLabel = catalogText(copy.activity[labelSource.catalog], labelSource.key) ?? label;
  const value = useMemo(() => rowValue(row), [row]);
  const shares = useMemo(() => saleProceedsShares(row, me), [row, me]);
  const vaults = useMemo(() => otherVaults(row), [row]);
  const hasValue = value.legs.length > 0 || value.unstated;
  const context = [
    event.loanId !== null ? copy.activity.loanRef(event.loanId) : null,
    event.offerId !== null ? copy.activity.offerRef(event.offerId) : null,
  ].filter(Boolean);

  const sub = (
    <span className="row-sub">
      {hasValue ? (
        <>
          <RowValueText value={value} />
          {' · '}
        </>
      ) : null}
      {context.length ? `${context.join(' · ')} · ` : ''}
      {/* #3411 — a pending action has no stated time: its block may still be
          replaced. It says so instead. */}
      {event.final === false || event.blockAt === null ? (
        <span className="badge badge-info">{copy.activity.pendingBadge}</span>
      ) : (
        formatTimeAgo(event.blockAt)
      )}
      {hiddenCount > 0 ? copy.activity.plusMore(hiddenCount) : ''}
    </span>
  );

  const inner = (
    <span className="row-main">
      <span className="row-title">{displayLabel}</span>
      <br />
      {sub}
      {value.mayIncludeHeldForLender ? (
        <>
          <br />
          <span className="row-sub">{copy.activity.heldForLenderNote}</span>
        </>
      ) : null}
      {vaults.map((v) => (
        <Fragment key={`${v.move}:${v.owner}`}>
          <br />
          <span className="row-sub">
            {v.move === 'added'
              ? copy.activity.collateralIntoVaultOf(shortAddress(v.owner))
              : copy.activity.collateralFromVaultOf(shortAddress(v.owner))}
          </span>
        </Fragment>
      ))}
      {shares.map((share, i) => (
        <SaleShareLine key={i} share={share} />
      ))}
    </span>
  );

  return (
    <div className="item-row activity-row">
      {event.loanId !== null ? (
        <Link to={`/positions/${event.loanId}`} className="activity-row-link">
          {inner}
        </Link>
      ) : (
        inner
      )}
      {event.txHash ? (
        <a
          className="activity-tx"
          href={`${explorer}/tx/${event.txHash}`}
          target="_blank"
          rel="noreferrer"
          aria-label={`${copy.activity.viewTx} ${shortAddress(event.txHash)}`}
          title={copy.activity.viewTx}
        >
          <ExternalLink size={14} aria-hidden />
        </a>
      ) : null}
    </div>
  );
}

/** #2643 — a repaired loan's ending: what a check of the chain observed.
 *  No transaction link and no actor, because neither was seen; the time is
 *  the checked block's, not the ending's. */
function RepairObservationRow({ observation }: { observation: RepairObservation }) {
  const status =
    catalogText(copy.activity.repairStatus, observation.observedStatus) ??
    copy.activity.repairStatusOther;
  return (
    <div className="item-row activity-row" data-testid="activity-repair-observation">
      <Link to={`/positions/${observation.loanId}`} className="activity-row-link">
        <span className="row-main">
          <span className="row-title">
            <SearchCheck size={14} aria-hidden /> {copy.activity.repairTitle(observation.loanId)}
          </span>
          <br />
          <span className="row-sub">
            {copy.activity.repairBody(status, observation.observedBlock)}
            {observation.observedAt !== null
              ? ` · ${copy.activity.repairCheckedAgo(formatTimeAgo(observation.observedAt))}`
              : ''}
          </span>
        </span>
      </Link>
    </div>
  );
}

/** Client-side reveal page size — caps the initial DOM (the old feed
 *  rendered ~5,500px unpaginated). */
const PAGE = 25;

/** The non-empty feed: coalesce the raw events per transaction, then
 *  reveal them in pages. Kept separate so the hooks (useMemo) don't sit
 *  behind the page's conditional branches. */
function ActivityFeed({
  events,
  observations,
  pending,
  pendingKnownComplete,
  truncated,
  explorer,
  me,
  visible,
  onLoadMore,
}: {
  events: IndexedActivityEvent[];
  observations: RepairObservation[];
  /** #3411 — the wallet's actions above the chain's safe block. */
  pending: IndexedActivityEvent[];
  /** #3411 — false when the pending list is incomplete or not known. */
  pendingKnownComplete: boolean;
  truncated: boolean;
  explorer: string;
  /** The connected wallet, for the rows that state the viewer's own part. */
  me: string | undefined;
  visible: number;
  onLoadMore: () => void;
}) {
  const items = useMemo(
    () => mergeFeed(coalesceByTx(events), observations),
    [events, observations],
  );
  const shown = items.slice(0, visible);
  const hasMore = items.length > visible;
  const pendingRows = useMemo(() => coalesceByTx(pending), [pending]);

  return (
    <>
      {/* Activity stays INDEXER-fed (events have no chain view), so a
          stalled ingest cursor means recent actions may be missing —
          the self-gating freshness note says so. */}
      <MarketFreshnessNote />
      {truncated ? (
        <div className="banner banner-info" role="status" style={{ marginBottom: 12 }}>
          <span className="banner-body">{copy.activity.truncatedNote}</span>
        </div>
      ) : null}
      {pendingRows.length > 0 ? (
        <section aria-labelledby="activity-pending-heading" style={{ marginBottom: 16 }}>
          <h2 id="activity-pending-heading" className="card-title">
            {copy.activity.pendingHeading}
          </h2>
          <p className="muted">{copy.activity.pendingNote}</p>
          <div className="row-list">
            {pendingRows.map((row) => (
              <ActivityRow key={`pending-${row.key}`} row={row} explorer={explorer} me={me} />
            ))}
          </div>
        </section>
      ) : null}
      {pendingKnownComplete ? null : (
        <p className="muted" role="status">
          {copy.activity.pendingIncompleteNote}
        </p>
      )}
      <div className="row-list">
        {shown.map((item) =>
          item.type === 'tx' ? (
            <ActivityRow key={item.key} row={item.row} explorer={explorer} me={me} />
          ) : (
            <RepairObservationRow key={item.key} observation={item.observation} />
          ),
        )}
      </div>
      {hasMore ? (
        <button
          type="button"
          className="btn btn-secondary"
          style={{ marginTop: 12 }}
          onClick={onLoadMore}
        >
          {copy.activity.loadMore}
        </button>
      ) : null}
    </>
  );
}

export function Activity() {
  const { isConnected, readChain, address } = useActiveChain();
  const { setOpen } = useWalletModal();
  const loans = useMyLoansFull();
  // Client-side reveal count (UX-008 pagination).
  const [visible, setVisible] = useState(PAGE);
  // Reset the reveal depth when the feed IDENTITY changes (Codex #1171 r2):
  // otherwise a wallet/chain switch keeps a previously-expanded count and the
  // new account skips its intended 25-row first page. A render-phase adjustment
  // rather than an effect (#1520) — an effect renders the new account's feed
  // once at the old expanded depth before collapsing it, which is a visible
  // jump AND briefly reveals more of the new account's rows than intended.
  const feedIdentity = `${address ?? ''}|${readChain.chainId}`;
  const [seenFeedIdentity, setSeenFeedIdentity] = useState(feedIdentity);
  if (seenFeedIdentity !== feedIdentity) {
    setSeenFeedIdentity(feedIdentity);
    setVisible(PAGE);
  }

  // The worker's actor column is one wallet per row (a keeper-triggered
  // LoanDefaulted has actor null; OfferAccepted stores only the
  // acceptor), so fetch broadly and keep an event when the event belongs
  // to one of the wallet's own loans or the wallet is one of its
  // PARTICIPANTS by the shared rule (#2703, `isWalletActivity`).
  // The filter needs the wallet's loan-id set INCLUDING the indexer
  // leg: the live chain enumeration only sees currently-held position
  // NFTs, so a chain-only fallback would silently drop actor-null
  // events for closed/transferred loans. `loansUsable` is therefore
  // "both loan sources answered", not merely "some rows exist".
  // The set is the UNION of rendered rows (chain-sole-source when the
  // chain answers — freshest, includes a just-initiated loan the
  // indexer hasn't ingested), the indexed leg's own ids (which keep a
  // just-burned/transferred loan through the ingest-lag window), and
  // the PERMANENT historical-participant ids below (#1023) — every
  // loan the wallet ever touched, so actor-null events for
  // long-closed/transferred positions stop being silently dropped.
  //
  // #1023 — the wallet's permanent loan-participation ids via
  // /loans/by-participant?scope=all&fields=ids: ONE bounded response
  // (server cap 5,000 ids + `truncated`), no cursor walk, and the
  // ids-shape response doubles as the deploy-skew guard (a pre-#1023
  // worker answers the loans shape → fail closed to unavailable, per
  // Codex #1287 r1 — never a silently desk-scoped filter). `null` =
  // unavailable — the feed must NOT run without this leg, or the
  // exact gap this closes would silently reopen.
  const participantLeg = useQuery({
    queryKey: [
      'activityParticipantIds',
      readChain.chainId,
      address?.toLowerCase(),
    ],
    enabled: Boolean(address),
    // Participation grows on loan.created / ownership.changed pushes
    // (KEY_MAP maps both onto this root) and own receipts (the
    // receipt floor carries it); the interval is the poll fallback
    // (RPC read-diet PR A posture).
    refetchInterval: signalAware(60_000),
    queryFn: () => fetchParticipantLoanIds(readChain.chainId, address!),
  });
  const loansUsable =
    loans.data != null && loans.data.indexerOk && participantLeg.data != null;
  const myLoanIds = useMemo(() => {
    if (!loansUsable) return new Set<number>();
    const ids = new Set(loans.data!.rows.map((l) => l.loanId));
    for (const id of loans.data!.indexedLoanIds) ids.add(id);
    for (const id of participantLeg.data!.ids) ids.add(id);
    return ids;
  }, [loansUsable, loans.data, participantLeg.data]);
  // A >5,000-participation wallet's oldest loan ids are missing from
  // the filter — even a RECENT actor-null event on one of those old
  // loans can be dropped, so the disclosure below states "may be
  // missing some events", not merely "older history not shown"
  // (Codex #1287 r1).
  const participantTruncated = participantLeg.data?.truncated === true;

  const activity = useQuery({
    queryKey: [
      'activity',
      readChain.chainId,
      address?.toLowerCase(),
      myLoanIds.size,
    ],
    // The participant filter NEEDS the wallet's loan-id set: with the
    // loan sources unavailable (or the indexer leg missing — see
    // loansUsable), actor-null events tied to the wallet only by
    // loanId would be silently dropped and the feed would render
    // confidently incomplete. Wait for a usable loan list.
    enabled: Boolean(address) && loansUsable,
    // RPC read-diet PR A — activity.appended push covers the feed.
    refetchInterval: signalAware(60_000),
    queryFn: async (): Promise<{
      events: IndexedActivityEvent[];
      /** #2643 — repaired loans' endings for the wallet's loans. */
      observations: RepairObservation[];
      /** False when any page could not say which loans were repaired. */
      observationsKnown: boolean;
      /** #3411 — the wallet's events above the chain's safe block. */
      pending: IndexedActivityEvent[];
      /** #3411 — false when the pending lane was incomplete or not known. */
      pendingKnownComplete: boolean;
      truncated: boolean;
    } | null> => {
      // Protocol-wide feed, so one busy day can push a wallet's events
      // past the first page — follow the cursor a few pages before
      // giving up, and stop early once we have plenty of matches.
      // Stopping with the cursor still open means the scan is
      // TRUNCATED, and the page must say so instead of rendering the
      // partial slice as the wallet's complete history.
      const me = address!.toLowerCase();
      const mine: IndexedActivityEvent[] = [];
      const observations: RepairObservation[] = [];
      let observationsKnown = true;
      let pending: IndexedActivityEvent[] = [];
      let pendingKnownComplete = false;
      let before: string | undefined;
      let truncated = true;
      for (let i = 0; i < 5; i++) {
        const page = await fetchActivity(readChain.chainId, {
          limit: 100,
          before,
          repairObservations: true,
          // #3411 — the indexer serves the pending lane on the first page only.
          pending: i === 0,
        });
        if (page === null) return null; // any page failing → unavailable
        if (i === 0) {
          const lane = readPendingActivity(page.pending, readChain.chainId);
          pendingKnownComplete = lane?.complete === true;
          pending = (lane?.events ?? []).filter((ev) => isWalletActivity(ev, me, myLoanIds));
        }
        // An observation names a loan and nothing else (no actor, no
        // args), so the wallet's loan ids are the whole participation test.
        const pageObservations = readRepairObservations(page.repairObservations, readChain.chainId);
        if (pageObservations === null) observationsKnown = false;
        else observations.push(...pageObservations.filter((o) => myLoanIds.has(o.loanId)));
        mine.push(...page.events.filter((ev) => isWalletActivity(ev, me, myLoanIds)));
        if (page.nextBefore === null) {
          truncated = false;
          break;
        }
        // Stop on DISTINCT-TRANSACTION count, not raw events (Codex
        // #1171 r1): loan actions emit LoanInitiated/*Details/Transfer
        // companions, so 50 raw events can collapse to far fewer than
        // one reveal page — stopping on raw count would show the
        // truncated banner yet offer no "load older" path. 50 distinct
        // txs ⇒ ~50 coalesced rows ⇒ a real second reveal page.
        const distinctTx = new Set(mine.map((e) => e.txHash || `${e.blockNumber}:${e.logIndex}`));
        // Each observation is a row of its own.
        if (distinctTx.size + observations.length >= 50) break; // plenty of rows — still truncated
        before = page.nextBefore;
      }
      return { events: mine, observations, observationsKnown, pending, pendingKnownComplete, truncated };
    },
  });

  return (
    <div>
      <h1 className="page-title">{copy.activity.title}</h1>
      <p className="page-lede">{copy.activity.lede}</p>
      {/* #4103 — the statement: the same history as payments and receipts, with values and downloads. */}
      <p>
        <Link to="/statement">{copy.statement.activityLink}</Link>
      </p>

      {!isConnected ? (
        <EmptyState
          icon={History}
          title={copy.wallet.connectFirst}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
              {copy.wallet.connect}
            </button>
          }
        />
      ) : loans.isLoading ||
        loans.data === undefined ||
        participantLeg.data === undefined ? (
        <EmptyState icon={LoaderCircle} title={copy.activity.loading} />
      ) : loans.data === null ||
        !loans.data.indexerOk ||
        participantLeg.data === null ? (
        // Loan sources unavailable (indexer leg missing, or the #1023
        // participant-history leg failed) → the participation filter
        // can't run; an activity feed built without it would be
        // silently partial.
        <>
          <UnavailableState body={copy.activity.unavailable} />
          <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
            {copy.activity.unavailableFallback}{' '}
            <Link to="/positions">{copy.activity.positionsLink}</Link>.
          </p>
        </>
      ) : activity.isLoading || activity.data === undefined ? (
        <EmptyState icon={LoaderCircle} title={copy.activity.loading} />
      ) : activity.data === null ? (
        <>
          <UnavailableState body={copy.activity.unavailable} />
          <p className="muted" style={{ textAlign: 'center', marginTop: 12 }}>
            {copy.activity.unavailableFallback}{' '}
            <Link to="/positions">{copy.activity.positionsLink}</Link>.
          </p>
        </>
      ) : activity.data.events.length === 0 &&
        activity.data.observations.length === 0 &&
        activity.data.pending.length === 0 ? (
        <>
          {/* A STALLED indexer returning zero rows is exactly the
              misleading empty feed — the self-gating note must cover
              this branch too, not only the non-empty one. */}
          <MarketFreshnessNote />
          {activity.data.observationsKnown ? null : (
            <p className="muted" role="status">
              {copy.activity.repairUnknownNote}
            </p>
          )}
          {/* #3411 — an empty feed with the pending lane not known must not
              read as "nothing just happened". */}
          {activity.data.pendingKnownComplete ? null : (
            <p className="muted" role="status">
              {copy.activity.pendingIncompleteNote}
            </p>
          )}
          {participantTruncated ? (
            <p className="muted" role="status">
              {copy.activity.participantTruncatedNote}
            </p>
          ) : null}
          <EmptyState
            icon={History}
            title={
              /* UX2-007 tail — the recent-only hedge stays for every
                 truncated case (its wording states the page's scope
                 without implying hidden history exists — Codex #1200).
                 #1023 shipped the participant-history leg, which now
                 catches a returning wallet's LOAN events beyond the
                 scan window — but OFFER-only history (a posted-and-
                 cancelled offer older than the scan) is still outside
                 any loan-id set, so a truncated-with-nothing feed
                 still can't claim "no activity ever" definitively. */
              activity.data.truncated || participantTruncated
                ? copy.activity.truncatedEmpty
                : copy.activity.empty
            }
            action={
              /* UX2-007 — a brand-new wallet's empty feed pointed
                 nowhere; hand over the first move instead (the UX-023
                 forward-CTA pattern). The degraded (truncated) state
                 keeps its hedged title but gets the same forward path
                 — either way, the answer to "no activity" is to do
                 something. */
              <div className="cluster" style={{ justifyContent: 'center' }}>
                <Link to="/borrow" className="btn btn-secondary">
                  {copy.activity.emptyCtaBorrow}
                </Link>
                <Link to="/lend" className="btn btn-secondary">
                  {copy.activity.emptyCtaLend}
                </Link>
              </div>
            }
          />
        </>
      ) : (
        <>
          {participantTruncated ? (
            <p className="muted" role="status">
              {copy.activity.participantTruncatedNote}
            </p>
          ) : null}
          {activity.data.observationsKnown ? null : (
            <p className="muted" role="status">
              {copy.activity.repairUnknownNote}
            </p>
          )}
          <ActivityFeed
            events={activity.data.events}
            observations={activity.data.observations}
            pending={activity.data.pending}
            pendingKnownComplete={activity.data.pendingKnownComplete}
            truncated={activity.data.truncated}
            explorer={readChain.blockExplorer}
            me={address}
            visible={visible}
            onLoadMore={() => setVisible((v) => v + PAGE)}
          />
        </>
      )}
    </div>
  );
}

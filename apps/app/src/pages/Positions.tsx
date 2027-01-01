/**
 * My positions — the manage entry point. Answers "what do I have and
 * what needs my attention" with one row per loan; each row leads to
 * the detail page that carries the primary action. Open offers can be
 * cancelled from here (journeys B2/L2's cancellation branch —
 * releases the locked side).
 */
import { useCallback, useState } from 'react';
import { ListChecks, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWalletModal } from '../chain/walletModal';
import { copy } from '../content/copy';
import { useMyLoansFull, useMyOffersFull } from '../data/hooks';
import { useMyClaimables, type ClaimableLoan } from '../data/claimables';
import { useActiveChain } from '../chain/useActiveChain';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { LoanRow } from '../components/LoanRow';
import { WindowedRowList } from '../lib/visibleWindow';
import { BatchCloseOutCard } from '../components/BatchCloseOutCard';
import { BatchSaleListingCard } from '../components/BatchSaleListingCard';
import { loanSaleListingEnabled } from '../components/LoanSaleFlow';
import { useMode } from '../app/ModeContext';
import {
  borrowerOfferGroups,
  groupKey,
  lenderOfferGroups,
  withHeldGroups,
  type OfferGroup,
} from '../data/batchCloseOut';
import type { PositionLoan } from '../data/hooks';
import { OfferRow } from '../components/OfferRow';
import { ManagedAccounts } from '../components/ManagedAccounts';

export function Positions() {
  const { isConnected, address, readChain } = useActiveChain();
  // #1247 — window identity: a wallet/chain switch on this mounted
  // page must collapse every expanded window (Codex #1265 r1).
  const listKey = `${readChain.chainId}|${address?.toLowerCase() ?? ''}`;
  // #126 — batch cards that are mid-batch or showing results, held here so
  // a batch that closes its group's loans does not unmount its own card.
  // Scoped to the list key: a wallet or chain switch drops them.
  const [heldBatches, setHeldBatches] = useState<{
    key: string;
    groups: ReadonlyMap<string, OfferGroup<PositionLoan>>;
  }>({ key: listKey, groups: new Map() });
  const holdBatch = useCallback(
    (group: OfferGroup<PositionLoan>, held: boolean) =>
      setHeldBatches((prev) => {
        const groups = new Map(prev.key === listKey ? prev.groups : []);
        if (held) groups.set(groupKey(group), group);
        else groups.delete(groupKey(group));
        return { key: listKey, groups };
      }),
    [listKey],
  );
  const heldGroups: ReadonlyMap<string, OfferGroup<PositionLoan>> =
    heldBatches.key === listKey ? heldBatches.groups : new Map();
  const { isAdvanced } = useMode();
  const { setOpen } = useWalletModal();
  const loans = useMyLoansFull();
  const offers = useMyOffersFull();
  // UX-024 — chain-confirmed unclaimed payouts (same query the Claim
  // Center runs, shared via the query cache). Rows with one group
  // under "Needs your attention" with an explicit chip. While this is
  // loading/unavailable the list degrades to Active/Ended grouping —
  // it never guesses a claim.
  const claimables = useMyClaimables();
  const claimByKey = new Map(
    (claimables.data ?? []).map((c): [string, ClaimableLoan] => [`${c.loanId}-${c.role}`, c]),
  );
  const claimKeys = new Set(claimByKey.keys());
  // #126 — the batch cards, rendered in ONE slot outside the lists'
  // availability branches below. A card mid-batch or showing its results
  // must keep its state through a list-read outage: in a branch, the
  // outage would unmount it, and it would come back at idle with the
  // outcomes (and the approval figure) of transactions that may have run
  // gone. While the lists are not both readable only the held cards
  // render, since the live groups are not known then.
  //
  // #126 slice 2 — listing a position for sale is an Advanced-mode tool on
  // the loan page; the lender's batch follows that. On a network where the
  // listing route is not live the card still shows, and says so (the loan
  // page's chooser does the same), rather than vanishing as if the
  // positions were not eligible.
  const listsReadable = loans.data != null && offers.data != null;
  const groupRows = listsReadable
    ? loans.data!.rows.filter((l) => !claimKeys.has(`${l.loanId}-${l.role}`))
    : [];
  const saleBatchOffered = isAdvanced;
  const saleListingLive = loanSaleListingEnabled(readChain.chainId);
  const batchGroups = isConnected
    ? withHeldGroups(
        [
          ...borrowerOfferGroups(groupRows),
          ...(saleBatchOffered ? lenderOfferGroups(groupRows) : []),
        ],
        heldGroups,
      )
    : [];
  // Current positions come from the CHAIN (authoritative, fresh this
  // block) with the indexer as the redundancy leg. Either source
  // failing means the list is served single-sourced — say so, never
  // render a possibly-degraded list as the whole truth.
  const sourcesDegraded =
    loans.data != null &&
    offers.data != null &&
    (!loans.data.chainOk ||
      !loans.data.indexerOk ||
      !offers.data.chainOk ||
      !offers.data.indexerOk);

  return (
    <div>
      <h1 className="page-title">{copy.positions.title}</h1>
      <p className="page-lede">{copy.positions.lede}</p>

      {/* #126 — the borrower's loans from one offer can be repaid or
          closed early together, and the lender's listed for sale
          together. Outside the branches below on purpose (see
          `batchGroups`). */}
      {batchGroups.map((g) =>
        g.role === 'borrower' ? (
          <BatchCloseOutCard
            key={`${listKey}|${groupKey(g)}`}
            group={g}
            onHeldChange={holdBatch}
          />
        ) : (
          <BatchSaleListingCard
            key={`${listKey}|${groupKey(g)}`}
            group={g}
            listingLive={saleListingLive}
            onHeldChange={holdBatch}
          />
        ),
      )}

      {/* Outside the wallet's own lists: an account it manages may hold a
          loan falling due while the wallet itself has none. */}
      {isConnected ? <ManagedAccounts /> : null}

      {!isConnected ? (
        <EmptyState
          icon={ListChecks}
          title={copy.wallet.connectFirst}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
              {copy.wallet.connect}
            </button>
          }
        />
      ) : loans.isLoading || offers.isLoading ? (
        <EmptyState icon={LoaderCircle} title={copy.positions.loading} />
      ) : loans.data == null || offers.data == null ? (
        // BOTH sources (chain + indexer) failing for a list means the
        // page can't honestly claim "you have nothing" — a user's
        // funds may be locked in exactly the rows we couldn't load
        // (audit F-20260702-001 class).
        <UnavailableState
          body={copy.positions.unavailable}
          failed={[loans.failedRead, offers.failedRead]}
          onRetry={() => {
            void loans.refetch();
            void offers.refetch();
          }}
        />
      ) : (
        <>
          {sourcesDegraded ? (
            <div className="banner banner-warn" role="alert">
              <span className="banner-body">{copy.positions.sourcesDegraded}</span>
            </div>
          ) : null}

          {offers.data.rows.length > 0 ? (
            <section style={{ marginBottom: 24 }}>
              <h2>{copy.positions.openOffers}</h2>
              {/* #1247 PAG-001 — windowed: the data caps allow up to
                  500–2000 rows; render (and each row's token-meta
                  reads) must scale with what the user asks to see. */}
              <WindowedRowList
                rows={offers.data.rows}
                resetKey={listKey}
                render={(o) => <OfferRow key={o.offerId} offer={o} />}
              />
            </section>
          ) : null}

          {loans.data.rows.length > 0
            ? (() => {
                // UX-024 — group by what needs the user: confirmed
                // claims first, then live loans, then history.
                const rows = loans.data.rows;
                const keyOf = (l: (typeof rows)[number]) =>
                  `${l.loanId}-${l.role}`;
                const attention = rows.filter((l) => claimKeys.has(keyOf(l)));
                const live = rows.filter(
                  (l) =>
                    !claimKeys.has(keyOf(l)) &&
                    (l.status === 'active' || l.status === 'fallback_pending'),
                );
                const ended = rows.filter(
                  (l) =>
                    !claimKeys.has(keyOf(l)) &&
                    l.status !== 'active' &&
                    l.status !== 'fallback_pending',
                );
                // #1247 PAG-001 — live/ended groups are windowed; the
                // attention group stays unwindowed on purpose (it is
                // the actionable set, naturally small, and a hidden
                // claim row would be a hidden payout).
                const group = (
                  title: string,
                  list: typeof rows,
                  claimWaiting: boolean,
                  windowed: boolean,
                ) =>
                  list.length > 0 ? (
                    // key + group-scoped resetKey (Codex #1265 r3):
                    // when a whole group empties (all Active loans
                    // end), React would otherwise reuse this unkeyed
                    // sibling's window instance for the SHIFTED group
                    // — same listKey, no reset, previous expanded
                    // count inherited.
                    <section key={title} style={{ marginBottom: 24 }}>
                      <h2>{title}</h2>
                      {windowed ? (
                        <WindowedRowList
                          rows={list}
                          resetKey={`${listKey}|${title}`}
                          render={(loan) => (
                            <LoanRow
                              key={keyOf(loan)}
                              loan={loan}
                              claim={claimWaiting ? claimByKey.get(keyOf(loan)) : undefined}
                            />
                          )}
                        />
                      ) : (
                        <div className="row-list">
                          {list.map((loan) => {
                            const claim = claimWaiting ? claimByKey.get(keyOf(loan)) : undefined;
                            // #2373 r5 — the claim probe carries the LIVE
                            // status; render the row from it so a loan the
                            // chain has settled is not badged Active beside
                            // "Ready to claim" while the index catches up.
                            return <LoanRow key={keyOf(loan)} loan={claim ?? loan} claim={claim} />;
                          })}
                        </div>
                      )}
                    </section>
                  ) : null;
                return (
                  <>
                    {group(copy.positions.groupAttention, attention, true, false)}
                    {group(copy.positions.groupActive, live, false, true)}
                    {group(copy.positions.groupEnded, ended, false, true)}
                  </>
                );
              })()
            : null}

          {loans.data.rows.length === 0 && offers.data.rows.length === 0 ? (
            <EmptyState
              icon={ListChecks}
              title={copy.positions.emptyTitle}
              body={copy.positions.emptyBody}
              action={
                <div className="stack" style={{ alignItems: 'center', gap: 8 }}>
                  <Link to="/" className="btn btn-primary">
                    {copy.positions.getStarted}
                  </Link>
                  {/* UX-050 (Codex #1171 r1) — a past user with no current
                      positions but historical activity must still find
                      the feed; the link belongs on the EMPTY state too,
                      not only the non-empty branch. */}
                  <Link to="/activity" className="muted">
                    {copy.positions.seeActivity}
                  </Link>
                </div>
              }
            />
          ) : (
            // UX-050 — surface the full activity history for Basic-mode
            // users, who don't get Activity in the nav.
            <p className="muted" style={{ marginTop: 8 }}>
              <Link to="/activity">{copy.positions.seeActivity}</Link>
            </p>
          )}
        </>
      )}
    </div>
  );
}

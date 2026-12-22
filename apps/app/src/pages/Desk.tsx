/**
 * Rate Desk (#1129 phase 1) — the advanced-only trading terminal for
 * the offer book, per docs/DesignsAndPlans/ProRateTerminalDesign.md.
 *
 * One dense screen for a (pair, tenor) market: header strip (pair +
 * tenor chips + last fill / quoted mid / spread), the rate ladder
 * (two-step on-chain read with indexer fallback), the order ticket
 * (createOffer with expiry + fill-mode chips), the tape (executed
 * fills), and bottom tabs for Open orders (cancel + the first amend
 * UI, #193) and Positions (current-holder reads + HF badges).
 *
 * The trading ladder lists one (lendingAsset, collateralAsset,
 * durationDays) market at a time: every offer carries its own loan
 * length, and the tenor chip picks which one is listed. That is a listing
 * choice, not the matcher's rule — the matcher pairs equal lengths, and
 * also a shorter borrower term with a longer lender term when both sides
 * accrue interest pro rata, and an Auto-lend slot fills any term up to its
 * longest. The market view (#4147, `MarketView`) states the money waiting
 * to lend by term RANGE, Auto-lend slots included, above the terminal; in
 * Basic mode it is the simple read-only view, with the #4145 time-to-fill
 * facts beside it.
 *
 * Phase 2 (#1130) adds the executed-rate chart (central panel on
 * desktop; behind the mobile Book|Chart toggle per the ratified
 * mobile pattern — the primary mobile view stays ladder + ticket
 * side-by-side, with the chart AND tape behind the bottom segmented
 * toggle) and the History bottom tab (the wallet's permanent desk
 * activity via the historical-participant route).
 *
 * The chart component is React.lazy-loaded: `lightweight-charts`
 * lands in RateChart's own chunk, so users who never open /desk never
 * download it (§7 of the design doc).
 *
 * Route rule: hidden from Basic navigation but URL-reachable in both
 * modes (the shell's hidden-not-blocked doctrine, same as /offers).
 */
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { copy } from '../content/copy';
import { PowerSurfaceNote } from '../components/PowerSurfaceNote';
import { useActiveChain } from '../chain/useActiveChain';
import { MarketFreshnessNote } from '../components/MarketFreshnessNote';
import { DeskHeader } from '../components/desk/DeskHeader';
import { RateLadder } from '../components/desk/RateLadder';
import { MarketView } from '../components/desk/MarketView';
import { AssetDepthView } from '../components/desk/AssetDepthView';
import { LenderWaitFacts } from '../components/LenderWaitFacts';
import { useMode } from '../app/ModeContext';
import { signedDepthOf } from '../data/signedDepth';
import { indexerConfigured } from '../data/indexer';
import { OrderTicket } from '../components/desk/OrderTicket';
import { TapePanel } from '../components/desk/TapePanel';
import { OpenOrdersPanel } from '../components/desk/OpenOrdersPanel';
import { PositionsPanel } from '../components/desk/PositionsPanel';
import { HistoryPanel } from '../components/desk/HistoryPanel';
import { useTokenMeta } from '../contracts/erc20';
import { useNowSec } from '../hooks/useNowSec';
import { OFFER_DURATION_DEFAULT_DAYS } from '../lib/offerSchema';
import { signedRowToDeskRow, type DeskBookRow } from '../lib/signedOffer';
import {
  buildLadder,
  useDeskBook,
  useDeskMarkets,
  useDeskSignedBook,
  useDeskTape,
  type DeskPair,
} from '../data/desk';

import { ChainOnlyRateFigures } from '../components/desk/ChainOnlyRateFigures';

/** Lazy boundary — keeps lightweight-charts out of the entry chunk. In the
 *  chain-only copy the constant folds the import away (#4431). */
const RateChart = __CHAIN_ONLY__ ? () => null : lazy(() => import('../components/desk/RateChart'));

type BottomTab = 'orders' | 'positions' | 'history';
type MobileView = 'book' | 'chart';

export function Desk() {
  const { address, readChain } = useActiveChain();
  const { isAdvanced } = useMode();

  const [pair, setPair] = useState<DeskPair | null>(null);
  const [days, setDays] = useState<number>(OFFER_DURATION_DEFAULT_DAYS);
  const [prefill, setPrefill] = useState<{ rateBps: number; nonce: number } | null>(
    null,
  );
  const [tab, setTab] = useState<BottomTab>('orders');
  const [mobileView, setMobileView] = useState<MobileView>('book');

  const markets = useDeskMarkets();

  // Default market: the most active one (the endpoint orders by live
  // offer count) once the list lands, if the user hasn't picked one.
  // The TENOR comes with the pair — a market is the full (pair, tenor)
  // triple, and keeping the hard-coded 30d default would land on an
  // empty book whenever the most active market trades another tenor.
  // A render-phase adjustment, not an effect (#1520). The default is a pure
  // function of "no pair chosen yet" and "the list has landed", so an effect
  // only adds a frame in which the book column still shows the "Pick a market"
  // card — `pair` is null in that frame, so the ladder is not rendered at all
  // (Codex #1690 r1 corrected an earlier claim here that the frame showed an
  // empty 30d book; it cannot, that branch needs a non-null pair). Self-limiting:
  // the guard is false the moment a pair exists, and while the list is still
  // loading there is nothing to set.
  if (pair === null) {
    const first = markets.data?.markets[0];
    if (first) {
      setPair({
        lendingAsset: first.lendingAsset,
        collateralAsset: first.collateralAsset,
      });
      setDays(first.durationDays);
    }
  }

  // Chain switch invalidates the selected pair (addresses are
  // per-chain) — reset to rediscover from that chain's markets. Gated
  // to ACTUAL post-mount chain changes (Codex #1134 round-6 P3): an
  // unconditional first run also fires on remount with the markets
  // list already cached, where its queued setPair(null) lands after
  // the default-market pick above — and the default effect never
  // re-runs (same markets.data, pair null both renders), stranding
  // the desk on "Pick a market".
  const prevChainId = useRef(readChain.chainId);
  useEffect(() => {
    if (prevChainId.current === readChain.chainId) return;
    prevChainId.current = readChain.chainId;
    setPair(null);
    setPrefill(null);
  }, [readChain.chainId]);

  const book = useDeskBook(pair, days);
  const signedBook = useDeskSignedBook(pair, days);
  const tape = useDeskTape(pair, days);
  const lendingMeta = useTokenMeta(pair?.lendingAsset);

  // A dependency of the ladder rather than a read inside it (#1520): the
  // merge below drops expired rows, so the ladder has to be recomputed as
  // the clock advances, not only when the book refetches.
  const nowSec = useNowSec();

  const ladder = useMemo(() => {
    if (!Array.isArray(book.data?.rows)) return null;
    // #1131 slice D — merge the gasless signed book ADDITIVELY: signed
    // orders map into IndexedOffer-compatible rows tagged `signed` (see
    // lib/signedOffer's DeskBookRow note for why one unified row type
    // beats a parallel signed-level composition) and aggregate into the
    // same rate levels. An unavailable/loading signed book merges
    // nothing — the ladder degrades to chain-only rather than blanking;
    // the per-row "Signed" badge carries the indexer-sourced honesty.
    // #2386 — the hook returns fresh data only (a cached signed order
    // behind a failed refetch may have been taken or cancelled), and
    // `signedDepth` then tells the reader signed offers are missing.
    // #3411 — an order whose state a rebuild is re-reading is never offered
    // (the shared read leaves it out; this holds should one arrive).
    const signedRows = (signedBook.data?.offers ?? [])
      .filter((r) => r.replayPending !== true)
      .map((r) => signedRowToDeskRow(r, readChain.chainId, nowSec))
      .filter((r): r is DeskBookRow => r !== null);
    return buildLadder(
      [...book.data.rows, ...signedRows],
      days,
      nowSec,
      address,
    );
  }, [book.data, signedBook.data, days, address, readChain.chainId, nowSec]);
  const signedDepth = signedDepthOf(signedBook, indexerConfigured());

  const lastFill = tape.data === undefined ? undefined : (tape.data?.fills[0] ?? null);

  return (
    // The desk-container class establishes a size container so the
    // desk's layout breakpoints key on the width the desk ACTUALLY
    // has — the app shell's sidebar consumes ~350px, so a viewport
    // media query overstates the available width by that much (the
    // CI 1280px viewport leaves only ~812px here, which crushed the
    // three-column ladder to zero-width rate cells — spec 17's
    // first fork-tier failure on this branch).
    <div className="desk-container">
      <h1 className="page-title">{copy.desk.title}</h1>
      <p className="page-lede">{copy.desk.lede}</p>
      <HowItWorks />

      {/* UX-026 — orient Basic-mode visitors landing here by URL. */}
      <PowerSurfaceNote body={copy.powerSurface.body} />

      <MarketFreshnessNote />

      <DeskHeader
        markets={markets.data == null ? markets.data : markets.data.markets}
        marketsUnavailable={!markets.isLoading && markets.data === null}
        marketsTruncated={markets.data?.truncated === true}
        pair={pair}
        onPair={(p) => {
          setPair(p);
          setPrefill(null);
        }}
        days={days}
        onDays={setDays}
        bookRows={book.data?.rows}
        ladder={ladder}
        lastFill={lastFill}
      />

      {/* #2386 — one note for the whole market, above every view: the
          header's middle rate, the offers list and the chart all draw on
          the merged book, and on a phone either list or chart can be on
          screen alone. */}
      {pair !== null && signedDepth !== 'complete' ? (
        <p className="muted" role="status" data-testid="desk-signed-depth">
          {signedDepth === 'loading'
            ? copy.desk.signed.depthLoading
            : signedDepth === 'unconfigured'
              ? copy.desk.signed.depthUnconfigured
              : signedDepth === 'unavailable'
                ? copy.desk.signed.depthUnavailable
                : signedDepth === 'rebuilding'
                  ? copy.desk.signed.depthRebuilding
                  : copy.desk.signed.depthPartial}
        </p>
      ) : null}

      {/* #4147 — the money waiting to lend on the pair, by term range. */}
      <MarketView
        pair={pair}
        decimals={lendingMeta.data?.decimals}
        symbol={lendingMeta.data?.symbol}
        simple={!isAdvanced}
      />
      {/* #4147 — the same lending asset across every pair on this network:
          waiting to lend and already lent, each from its own source. */}
      <AssetDepthView
        lendingAsset={pair?.lendingAsset ?? null}
        decimals={lendingMeta.data?.decimals}
        symbol={lendingMeta.data?.symbol}
      />
      {!isAdvanced && pair !== null ? (
        <LenderWaitFacts
          chainId={readChain.chainId}
          lendingAsset={pair.lendingAsset}
          collateralAsset={pair.collateralAsset}
        />
      ) : null}

      <div
        className={`desk-main${mobileView === 'chart' ? ' desk-mobile-chart' : ''}`}
      >
        {/* Chart column — central panel on desktop (chart above the
            tape, mirroring the reference terminals' chart-center-left
            arrangement); behind the Book|Chart toggle on mobile. */}
        <div className="desk-chart-col">
          {/* #4431 — the chart library injects a style element at runtime,
              which the chain-only copy's page policy refuses, so the copy
              carries no chart (`__CHAIN_ONLY__` folds the import out). */}
          {__CHAIN_ONLY__ ? (
            <ChainOnlyRateFigures quotedMidBps={ladder?.midBps ?? null} midReadAtMs={book.dataUpdatedAt} />
          ) : (
          <Suspense
            fallback={
              <div className="card desk-chart-card">
                <h2 className="card-title">{copy.desk.chart.title}</h2>
                <p className="muted">{copy.desk.chart.loading}</p>
              </div>
            }
          >
            <RateChart
              pair={pair}
              days={days}
              decimals={lendingMeta.data?.decimals}
              symbol={lendingMeta.data?.symbol}
              quotedMidBps={ladder?.midBps ?? null}
              midFromSavedCopy={book.data?.source === 'indexer'}
              // The whole tape, not just the newest fill (#1139): sparse
              // mode draws one marker per tape fill, and the empty-copy
              // split needs to know whether older fills exist at all.
              tape={tape.data}
            />
          </Suspense>
          )}
          {pair !== null ? (
            <TapePanel
              tape={tape.data}
              loading={tape.isLoading}
              decimals={lendingMeta.data?.decimals}
              symbol={lendingMeta.data?.symbol}
            />
          ) : null}
        </div>
        <div className="desk-book-col">
          {pair === null ? (
            <div className="card">
              <h2 className="card-title">{copy.desk.bookTitle}</h2>
              <p className="muted">
                {markets.isLoading ? copy.desk.marketsLoading : copy.desk.pickPair}
              </p>
            </div>
          ) : (
            <RateLadder
              ladder={ladder}
              loading={book.isLoading}
              unavailable={!book.isLoading && book.data === null}
              source={book.data?.source ?? null}
              signedDepth={signedDepth}
              decimals={lendingMeta.data?.decimals}
              symbol={lendingMeta.data?.symbol}
              chainId={readChain.chainId}
              wallet={address}
              onPickRate={(rateBps) =>
                setPrefill({ rateBps, nonce: Date.now() })
              }
            />
          )}
        </div>
        <div className="desk-ticket-col">
          <OrderTicket pair={pair} days={days} prefill={prefill} />
        </div>
      </div>

      {/* Mobile-only bottom-center toggle (ratified pattern §3): the
          primary view stays ladder + ticket; chart + tape sit behind
          the Chart segment. Hidden ≥ 720px where all columns render. */}
      <div className="desk-view-toggle">
        <div
          className="segmented"
          role="group"
          aria-label={copy.desk.chart.mobileViewLabel}
        >
          <button
            type="button"
            className={mobileView === 'book' ? 'active' : ''}
            onClick={() => setMobileView('book')}
          >
            {copy.desk.chart.mobileBook}
          </button>
          <button
            type="button"
            className={mobileView === 'chart' ? 'active' : ''}
            onClick={() => setMobileView('chart')}
          >
            {copy.desk.chart.mobileChart}
          </button>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="segmented" style={{ marginBottom: 12, maxWidth: 420 }}>
          <button
            type="button"
            className={tab === 'orders' ? 'active' : ''}
            onClick={() => setTab('orders')}
          >
            {copy.desk.orders.tab}
          </button>
          <button
            type="button"
            className={tab === 'positions' ? 'active' : ''}
            onClick={() => setTab('positions')}
          >
            {copy.desk.positions.tab}
          </button>
          <button
            type="button"
            className={tab === 'history' ? 'active' : ''}
            onClick={() => setTab('history')}
          >
            {copy.desk.history.tab}
          </button>
        </div>
        {tab === 'orders' ? (
          <OpenOrdersPanel pair={pair} days={days} />
        ) : tab === 'positions' ? (
          <PositionsPanel />
        ) : (
          <HistoryPanel />
        )}
      </div>
    </div>
  );
}

const HOW_IT_WORKS_KEY = 'app.deskHowItWorksSeen';

/** Naive-user redesign — what this page is and how to use it, in four
 *  steps. Open on a first visit, collapsed on later ones (remembered per
 *  browser; storage failure just means it opens again). Shown in both
 *  modes: the desk is usable by anyone, not only by traders. */
function HowItWorks() {
  // #2378 r2 — controlled: the page re-renders on a timer, so the
  // element's state must follow the user's toggle, not the initial read.
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(HOW_IT_WORKS_KEY) !== '1';
    } catch {
      return true;
    }
  });
  const h = copy.desk.howItWorks;
  return (
    <details
      className="card how-it-works"
      open={open}
      onToggle={(e) => {
        const nowOpen = (e.currentTarget as HTMLDetailsElement).open;
        setOpen(nowOpen);
        if (!nowOpen) {
          try {
            localStorage.setItem(HOW_IT_WORKS_KEY, '1');
          } catch {
            /* non-fatal */
          }
        }
      }}
    >
      <summary>{h.title}</summary>
      <ol>
        <li>{h.step1}</li>
        <li>{h.step2}</li>
        <li>{h.step3}</li>
        <li>{h.step4}</li>
      </ol>
    </details>
  );
}

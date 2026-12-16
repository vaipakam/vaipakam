/**
 * App shell — one layout, two navigation surfaces:
 *   - phones: sticky top bar + fixed bottom tab bar (5 tabs max);
 *   - >=720px: the same top bar + a left sidebar.
 *
 * Navigation follows the Basic-mode nav model from
 * BasicUserUXSimplification.md. Advanced mode ADDS destinations
 * (Offer Book, VPFI) rather than replacing the tree — hidden routes
 * stay reachable by URL in both modes (they are deeper tools, not
 * disabled features).
 */
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import {
  BadgeCheck,
  CandlestickChart,
  CircleHelp,
  Coins,
  HandCoins,
  History,
  House,
  Images,
  Landmark,
  ListChecks,
  LoaderCircle,
  Gift,
  Menu,
  Settings,
  BookOpen,
  Droplets,
  LifeBuoy,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { copy, type CopySource } from '../content/copy';
import { useMode } from '../app/ModeContext';
import { ErrorBoundary } from './ErrorBoundary';
import { useActiveChain } from '../chain/useActiveChain';
import { LiveChainSync } from '../chain/LiveChainSync';
import { IndexerPushSync } from '../chain/IndexerPushSync';
import { ReceiptSyncListener } from '../chain/ReceiptSyncListener';
import { EraseSyncListener } from './EraseSyncListener';
import { ConnectButton } from './ConnectButton';
import { NotificationBell } from './NotificationBell';
import { EmptyState } from './EmptyState';
import { LegalGate } from './LegalGate';
import { DiagnosticsDrawer } from './DiagnosticsDrawer';
import { getNetworkFeeConfirm, subscribeNetworkFeeConfirm } from '../data/networkFeeConfirm';
import { NetworkBanner } from './NetworkBanner';
import { ChainOnlyBanner } from './ChainOnlyBanner';
import { ReadSourceRemount } from '../chainOnly/ReadSourceRemount';
import { DelegationBanner } from './DelegationBanner';
import { SeoMeta } from './SeoMeta';
// UX2-008 — SanctionsBanner is the shell's ONLY eager Diamond-ABI
// consumer (it reads the on-chain sanctions oracle). Loading it lazily
// keeps the ~761 kB contract-ABI chunk off a DISCONNECTED first paint
// entirely (marketing routes Home/Help): the banner returns null unless
// a connected wallet is flagged, and the oracle read is itself
// connection-gated, so a beat's delay before it can appear is
// invisible — while a connected user (who needs the ABI for reads
// anyway) pulls the chunk as before.
const SanctionsBanner = lazy(() =>
  import('./SanctionsBanner').then((m) => ({ default: m.SanctionsBanner })),
);

// #4321 — the network fee card reads the Diamond ABI, so it is lazy too and
// mounted only on a network whose chain setting turns it on (the only place
// the write path asks for it).
const NetworkFeeConfirmHost = lazy(() =>
  import('./NetworkFeeConfirmHost').then((m) => ({ default: m.NetworkFeeConfirmHost })),
);

/** If the card's chunk cannot load, a waiting write must not hang: it is
 *  answered as cancelled (nothing sent), which the step reports. */
function NetworkFeeHostUnavailable() {
  const request = useSyncExternalStore(
    subscribeNetworkFeeConfirm,
    getNetworkFeeConfirm,
    getNetworkFeeConfirm,
  );
  useEffect(() => {
    request?.answer(false);
  }, [request]);
  return null;
}

/** Nav labels are stored as KEYS into `copy.chrome.nav` and resolved
 *  at render time — resolving here at module scope would freeze the
 *  English string before a language switch (the copy proxy translates
 *  at ACCESS time; see src/i18n/reactiveCopy.ts). */
type NavLabelKey = keyof CopySource['chrome']['nav'];

interface NavItem {
  to: string;
  labelKey: NavLabelKey;
  icon: LucideIcon;
  advancedOnly?: boolean;
  /** Shown only while reads target a test network (the faucet). */
  testnetOnly?: boolean;
}

const PRIMARY_NAV: NavItem[] = [
  { to: '/', labelKey: 'home', icon: House },
  { to: '/borrow', labelKey: 'borrow', icon: HandCoins },
  { to: '/lend', labelKey: 'lend', icon: Coins },
  { to: '/rent', labelKey: 'rent', icon: Images },
  { to: '/positions', labelKey: 'positions', icon: ListChecks },
  { to: '/claims', labelKey: 'claims', icon: Gift },
];

const SECONDARY_NAV: NavItem[] = [
  { to: '/vault', labelKey: 'vault', icon: Landmark },
  { to: '/faucet', labelKey: 'faucet', icon: Droplets, testnetOnly: true },
  { to: '/offers', labelKey: 'offers', icon: BookOpen, advancedOnly: true },
  { to: '/desk', labelKey: 'desk', icon: CandlestickChart, advancedOnly: true },
  { to: '/vpfi', labelKey: 'vpfi', icon: Coins, advancedOnly: true },
  { to: '/activity', labelKey: 'activity', icon: History, advancedOnly: true },
  // UX-032 — the trust tool for exactly the off-platform user must be
  // reachable without a deep link.
  { to: '/lookup', labelKey: 'positionLookup', icon: BadgeCheck },
  { to: '/settings', labelKey: 'settings', icon: Settings },
  { to: '/help', labelKey: 'help', icon: CircleHelp },
];

/** Phone tab bar keeps only the highest-frequency destinations; the
 *  fifth slot is a real "More" menu (UX-011), not a Settings alias. */
const TABBAR: NavItem[] = [
  { to: '/', labelKey: 'home', icon: House },
  { to: '/borrow', labelKey: 'borrow', icon: HandCoins },
  { to: '/lend', labelKey: 'lend', icon: Coins },
  { to: '/positions', labelKey: 'positionsShort', icon: ListChecks },
];

/** The phone More sheet fronts every destination without a tab of its
 *  own — the pages with tabs stay out so the sheet reads as "the rest
 *  of the product", not a second copy of the tab bar. */
const MORE_SHEET: NavItem[] = [
  { to: '/rent', labelKey: 'rent', icon: Images },
  { to: '/claims', labelKey: 'claims', icon: Gift },
  ...SECONDARY_NAV,
];

/** UX-011 — the Basic/Advanced switch, persistent in the sidebar
 *  footer (desktop) and the More sheet (phones) instead of buried in
 *  Settings. Switching never navigates (ModeContext rule). */
function ModeSwitch() {
  const { mode, setMode } = useMode();
  return (
    <div className="mode-switch" role="group" aria-label={copy.chrome.modeSwitchAria}>
      <button
        type="button"
        className={mode === 'basic' ? 'active' : ''}
        aria-pressed={mode === 'basic'}
        onClick={() => setMode('basic')}
      >
        {copy.chrome.modeBasic}
      </button>
      <button
        type="button"
        className={mode === 'advanced' ? 'active' : ''}
        aria-pressed={mode === 'advanced'}
        onClick={() => setMode('advanced')}
      >
        {copy.chrome.modeAdvanced}
      </button>
    </div>
  );
}

export function AppShell() {
  const { isAdvanced } = useMode();
  const { readChain, isConnected, onSupportedChain, walletChain } =
    useActiveChain();
  const { pathname, search } = useLocation();
  // Phone More sheet (UX-011) — closes on any navigation. A render-phase
  // adjustment, not an effect (#1520).
  //
  // Which navigations this actually matters for (Codex #1692 r1 corrected an
  // earlier claim here): NOT a tap on a sheet link — each of those NavLinks
  // already calls setMoreOpen(false) in its own onClick below, before Router
  // navigates, so the new pathname's first render already has the sheet closed.
  // It matters for navigation that BYPASSES that handler — browser/history
  // back-forward, and any programmatic navigate() — where with an effect the
  // sheet stayed mounted over the first frame of the new route.
  // The More tab staying active is NOT part of this: every MORE_SHEET
  // destination is in moreIsActive, so highlighting it there is correct.
  // Self-limiting — the seen-path key commits with the reset.
  const [moreOpen, setMoreOpen] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const moreTabRef = useRef<HTMLButtonElement>(null);
  const supportOpenerRef = useRef<HTMLElement | null>(null);
  const [seenPathname, setSeenPathname] = useState(pathname);
  if (seenPathname !== pathname) {
    setSeenPathname(pathname);
    setMoreOpen(false);
  }

  // UX-031 — move focus to the main content region on route change so
  // a keyboard / screen-reader user lands on the new page instead of
  // staying on the clicked nav link (SPA navigation announces nothing
  // on its own). Skipped on first render so an initial load doesn't
  // steal focus from the top of the document.
  const mainRef = useRef<HTMLElement>(null);
  const firstRender = useRef(true);
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    mainRef.current?.focus();
  }, [pathname]);

  // testnetOnly entries (the faucet) additionally require the chain's
  // deployments bundle to actually carry `testnetMocks` — an unseeded
  // testnet (e.g. a chain whose mocks haven't been deployed yet) must
  // not advertise a faucet that immediately says "not set up here".
  const hasFaucetAssets = Boolean(
    getDeployment(readChain.chainId)?.testnetMocks,
  );
  const visible = (item: NavItem) =>
    (!item.advancedOnly || isAdvanced) &&
    (!item.testnetOnly || (readChain.testnet && hasFaucetAssets));

  // On phones the "More" tab fronts every destination without a tab of
  // its own — highlight it on those pages so the user is never "nowhere".
  const moreIsActive = [
    '/rent',
    '/claims',
    '/vault',
    '/faucet',
    '/offers',
    '/desk',
    '/vpfi',
    '/activity',
    '/lookup',
    '/settings',
    '/help',
    // Reached from Settings rather than the sheet, but the rule is the
    // same: no tab of its own, so More carries it (Codex #2003 r6 P3).
    '/data-rights',
  ].some((prefix) => pathname.startsWith(prefix));

  return (
    <div className="shell">
      {/* Head-tag maintenance: per-route title / description /
          canonical / robots policy. Renders nothing. */}
      <SeoMeta />
      {/* UX-031 — first focusable element: a keyboard user can jump the
          nav and land on the page content. Visually hidden until
          focused (see `.skip-link`). */}
      <a className="skip-link" href="#main-content">
        {copy.chrome.skipToContent}
      </a>
      {/* Block-driven live refresh of transaction caches (WS push when
          configured, HTTP block-poll otherwise). Renders nothing. */}
      <LiveChainSync />
      <IndexerPushSync />
      <ReceiptSyncListener />
      {/* #1960 — another tab's erasure has to reach this one's
          per-context data; see EraseSyncListener. */}
      <EraseSyncListener />
      <header className="shell-topbar">
        <NavLink to="/" className="shell-brand" style={{ textDecoration: 'none' }}>
          <span className="brand-mark" aria-hidden>
            V
          </span>
          {/* UX3-011 — visually hidden on phones (still the link's name for
              assistive tech) so the network chip can show its name there. */}
          <span className="brand-name">Vaipakam</span>
        </NavLink>
        <div className="shell-topbar-spacer" />
        {/* UX-013 — a persistent network indicator when connected: the
            book, vault, and faucet are all per-network, but the chain
            name otherwise lives only inside the wallet modal. Shown only
            on a supported chain; an unsupported one is handled by the
            NetworkBanner in the main region. */}
        {isConnected && onSupportedChain && walletChain ? (
          <span className="net-chip" title={copy.chrome.connectedTo(walletChain.name)}>
            <span className="net-chip-dot" aria-hidden />
            <span className="net-chip-name">{walletChain.name}</span>
          </span>
        ) : null}
        {/* In-app inbox (#1213) — the bell renders only for a connected
            wallet (it has no per-wallet feed otherwise), sitting just
            left of the wallet control. */}
        <NotificationBell />
        <ConnectButton />
      </header>

      <div className="shell-body">
        <nav className="shell-sidenav" aria-label={copy.chrome.navPrimaryAria}>
          {PRIMARY_NAV.filter(visible).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `sidenav-item ${isActive ? 'active' : ''}`
              }
            >
              <item.icon aria-hidden />
              {copy.chrome.nav[item.labelKey]}
            </NavLink>
          ))}
          <div className="sidenav-section">{copy.chrome.more}</div>
          {SECONDARY_NAV.filter(visible).map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) =>
                `sidenav-item ${isActive ? 'active' : ''}`
              }
            >
              <item.icon aria-hidden />
              {copy.chrome.nav[item.labelKey]}
            </NavLink>
          ))}
          {/* UX3-006 (#2373 r2) — Support is a navigation entry at every
              width: here on wide screens, in the More sheet on phones. A
              floating launcher covered page content at every width it was
              tried. The accessible name keeps the full description, which
              contains the visible "Support". */}
          <button
            type="button"
            className="sidenav-item"
            aria-label={copy.diagnostics.open}
            onClick={(e) => {
              supportOpenerRef.current = e.currentTarget;
              setSupportOpen(true);
            }}
          >
            <LifeBuoy aria-hidden />
            {copy.diagnostics.title}
          </button>
          {/* UX-011 — the mode switch lives where the nav lives, so
              discovering Advanced never requires finding Settings. */}
          <div className="sidenav-footer">
            <ModeSwitch />
          </div>
        </nav>

        <main className="shell-main" id="main-content" tabIndex={-1} ref={mainRef}>
          <ChainOnlyBanner />
          <NetworkBanner />
          {/* #4339 — a wallet delegated (EIP-7702) to another contract's code
              is named before anything is signed, on every page. It reads only
              the wallet's code (no Diamond ABI), so it is not lazy; advisory,
              so a crash in it degrades to no banner. */}
          {isConnected ? (
            <ErrorBoundary fallback={null}>
              <DelegationBanner />
            </ErrorBoundary>
          ) : null}
          {/* UX2-008 — gate on connection, not just lazy render:
              `React.lazy` fetches the SanctionsBanner chunk (→ the ~761
              kB Diamond ABI) the moment it MOUNTS, so an unconditional
              render would pull the ABI right after paint on a
              disconnected Home/Help visit (Codex #1200). The sanctions
              read is itself connection-gated (no connected wallet → no
              address to screen → the banner returns null), so mounting
              it only when connected keeps a disconnected first paint
              ABI-free while a connected user — who needs the ABI for
              reads anyway — loads it. The state-creating sanctions GATE
              still runs at the contract level regardless of this UI. */}
          {isConnected ? (
            // Advisory + lazy: a chunk-fetch failure must degrade to no
            // banner, NOT bubble to the root boundary and replace the
            // whole app chrome with a crash card (Codex #1200 r2). Its
            // own quiet boundary (`fallback={null}`) contains that. The
            // state-creating sanctions gate still runs at the contract
            // level regardless of this UI.
            <ErrorBoundary fallback={null}>
              <Suspense fallback={null}>
                <SanctionsBanner />
              </Suspense>
            </ErrorBoundary>
          ) : null}
          {/* Route-level crash containment: a page that throws during
              render becomes a recoverable card while the nav stays
              alive; navigating away — including to a different
              ?offer/?chain deep link on the same path — resets it. */}
          {/* UX-005 — lazy route chunks download on first visit to a
              route; the fallback reuses the spinning empty state so a
              chunk fetch reads as "loading" inside the already-painted
              shell, never a blank panel. */}
          {/* #1961 — the Terms-of-Service gate wraps the routed
              content, INSIDE the error boundary and the shell chrome so
              a gated user keeps the nav, the network banner and the
              support drawer. It passes an unconnected visitor straight
              through, so browsing while disconnected is unaffected; it
              only ever holds a CONNECTED wallet, which is the only
              party the terms can apply to.

              An earlier revision of this comment also claimed the
              language picker, which was false: that control lives only
              on `/settings`, which is inside the gate (review round 3).
              The gate card now renders its own picker rather than the
              comment asserting one that was not reachable. */}
          {/* #2180 — the ROUTED region, marked so a reader can tell it from
              the shell's own banners above it (a live drive judges whether
              the route has rendered, and a banner's text is not the route's).
              `display: contents` keeps the layout exactly as if the wrapper
              were not there. */}
          <div data-route-outlet="" style={{ display: 'contents' }}>
            <ErrorBoundary resetKey={pathname + search}>
              {/* #4431 — in the chain-only copy, a change of read source
                  remounts the routed screens; the hosted app is unchanged. */}
              <ReadSourceRemount>
                <LegalGate>
                  <Suspense fallback={<EmptyState icon={LoaderCircle} title={copy.chrome.loading} />}>
                    <Outlet />
                  </Suspense>
                </LegalGate>
              </ReadSourceRemount>
            </ErrorBoundary>
          </div>
        </main>
      </div>

      {walletChain?.networkFeeConfirm ? (
        <ErrorBoundary fallback={<NetworkFeeHostUnavailable />}>
          <Suspense fallback={null}>
            <NetworkFeeConfirmHost />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* Support drawer: connection health + report-a-problem, on
          every page (#1028 item 4). Fixed-positioned; probes run only
          while it is open. */}
      <DiagnosticsDrawer
        open={supportOpen}
        onClose={() => setSupportOpen(false)}
        returnFocusRef={supportOpenerRef}
      />

      {moreOpen ? (
        <>
          <div
            className="more-sheet-backdrop"
            onClick={() => setMoreOpen(false)}
            aria-hidden
          />
          <nav className="more-sheet" aria-label={copy.chrome.moreSheetAria}>
            {MORE_SHEET.filter(visible).map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                className={({ isActive }) =>
                  `more-sheet-item ${isActive ? 'active' : ''}`
                }
                onClick={() => setMoreOpen(false)}
              >
                <item.icon aria-hidden />
                {copy.chrome.nav[item.labelKey]}
              </NavLink>
            ))}
            {/* UX3-006 — Support lives here on phones, where a floating
                button would cover page content. */}
            <button
              type="button"
              className="more-sheet-item"
              aria-label={copy.diagnostics.open}
              onClick={() => {
                // The sheet entry disappears with the sheet, so focus
                // returns to the More tab that opened it.
                supportOpenerRef.current = moreTabRef.current;
                setMoreOpen(false);
                setSupportOpen(true);
              }}
            >
              <LifeBuoy aria-hidden />
              {copy.diagnostics.title}
            </button>
            <div className="more-sheet-mode">
              <ModeSwitch />
            </div>
          </nav>
        </>
      ) : null}

      <nav className="shell-tabbar" aria-label={copy.chrome.navQuickAria}>
        {TABBAR.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            className={({ isActive }) =>
              `tabbar-item ${isActive ? 'active' : ''}`
            }
          >
            <item.icon aria-hidden />
            {copy.chrome.nav[item.labelKey]}
          </NavLink>
        ))}
        {/* UX-011 — a real More menu, not a Settings alias: every
            destination without a tab is one tap away. */}
        <button
          ref={moreTabRef}
          type="button"
          className={`tabbar-item ${moreOpen || moreIsActive ? 'active' : ''}`}
          aria-haspopup="true"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((o) => !o)}
        >
          <Menu aria-hidden />
          {copy.chrome.more}
        </button>
      </nav>
    </div>
  );
}

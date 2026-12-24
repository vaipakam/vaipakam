import { useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { FirstVisit } from './FirstVisit';
import { developerVisible } from './developer';
import { useMode } from './ModeContext';
import { useTheme } from './ThemeContext';
import { IdentityLine, WalletControl } from './WalletControl';
import { TermsAtConnect, TermsHold, useTermsHoldsPage } from '../shared/terms/TermsAtConnect';
import { OtherNetworksTerms } from '../shared/terms/OtherNetworksTerms';
import { useCapabilities } from '../shared/capability/CapabilityContext';
import { useCopy } from '../shared/copy/useCopy';
import { HelpPanel } from '../shared/help/HelpPanel';
import { InboxBell } from '../shared/inbox/InboxBell';
import { WhyLink } from '../shared/help/WhyLink';
import { useWorldRail } from '../shared/reads/world/WorldRailContext';
import { indexCurrent } from '../shared/reads/world/ingestHealth';
import { FreshnessStamp } from '../shared/ui/FreshnessStamp';
import { ControlIcon, PlaceIcon } from '../shared/ui/Icon';
import { OutstandingTx } from '../shared/tx/OutstandingTx';
import { AccountQueue } from '../shared/tx/AccountQueue';
import { PasskeyConfirm } from '../shared/passkey/PasskeyConfirm';
import { NAV_ADVANCED, NAV_BASIC } from '../routes/pageMap';
import { copyrightLine, LICENSING_URL } from '@vaipakam/lib/copyright';

/** The desktop panel's collapsed choice is remembered per browser (a
 *  convenience; nothing depends on it, and an unreadable store means open). */
const NAV_COLLAPSED_KEY = 'alpha05.navCollapsed';
function readCollapsed(): boolean {
  try {
    return localStorage.getItem(NAV_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}
/** Hover intent for the collapsed panel (NN/g): reveal the names after the
 *  pointer rests 300 ms, hide them once it has been away 500 ms. */
const PEEK_OPEN_MS = 300;
const PEEK_CLOSE_MS = 500;

/** How many destinations of the derived navigation the phone's bottom bar
 *  carries before More: the first ones in page-map order. */
const QUICK_DESTINATIONS = 4;

/**
 * The shell: brand, mode toggle, theme toggle, the wallet control, primary
 * navigation by mode, the deployment-posture lines (RB-RAILS, RB-FUNDS:
 * the capability read and the index's freshness are stated as reading,
 * read or unreadable, never implied), the routed page, and the one help
 * panel every "Why?" opens.
 */
/** The step actions that stick above a phone's bottom bar (global.css). */
const STICKY_ACTIONS = ".thumb-action, .action-flow[data-phase='review'] > .actions";

export function Shell() {
  const { mode, setMode, isAdvanced } = useMode();
  const { preference, resolved, setPreference } = useTheme();
  const { caps, stale, chainId, error } = useCapabilities();
  const { address, status } = useAccount();
  const developer = developerVisible(address, status, typeof __DEVELOPER_DIGESTS__ === 'undefined' ? [] : __DEVELOPER_DIGESTS__);
  const world = useWorldRail();
  const { freshness } = world;
  const indexWarning = !indexCurrent(freshness);
  const marketStatus = (
    <div className="stamp-row">
      <FreshnessStamp freshness={freshness} push={world.push.state} onRefresh={world.refresh} sources={world.sources} />
    </div>
  );
  // #3734: the page body waits until the connected wallet's Terms are settled.
  const holdPage = useTermsHoldsPage();
  const { text, format } = useCopy();
  const nav = isAdvanced ? NAV_ADVANCED : NAV_BASIC;
  // Phones (RB-A11Y: mobile first, bottom navigation on small screens): the
  // header is one row (brand and the wallet control, which is never folded,
  // because the identity every figure belongs to is never hidden), and a
  // bottom bar carries the first destinations of the same derived navigation
  // plus More, which opens every destination and the mode and theme
  // controls as a sheet. Choosing a page closes the sheet; Escape closes it
  // and returns focus to More. From 720px up the bar goes and the same
  // navigation becomes a left column under a one-row header: a rail (icon
  // above a short name) up to 1023px, a panel (icon beside the name) from
  // 1024px, with the mode and theme controls at its foot. The pages only
  // Advanced adds are grouped under their own label, after the Basic ones.
  const quick = nav.slice(0, QUICK_DESTINATIONS);
  const basicNav = nav.filter((e) => e.tier === 'basic');
  const advancedNav = nav.filter((e) => e.tier !== 'basic');
  const advancedLabel = useId();
  const statusLabel = useId();
  const navLink = (e: (typeof nav)[number]) => (
    <NavLink key={e.path} to={e.path} end={e.path === '/'} onClick={selectMenuLink}>
      <PlaceIcon place={e.path} />
      <span>{e.name}</span>
    </NavLink>
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const header = useRef<HTMLElement>(null);
  const [walletNoticeHost, setWalletNoticeHost] = useState<HTMLDivElement | null>(null);
  const navToggle = useRef<HTMLButtonElement>(null);
  // From 1024px the panel can be collapsed to its icons (the main-menu
  // button at the left of the header; the choice remembered). While collapsed, resting a mouse on it, or
  // moving keyboard focus into it, reveals the full panel OVER the page (the
  // page does not move); leaving it, focus leaving it, or Escape hides it
  // again. Touch has no hover: the menu button is the way there.
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [peek, setPeek] = useState(false);
  const pointerSelected = useRef(false);
  const peekTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const focusInside = () => !!sheet.current?.contains(document.activeElement);
  const schedulePeek = (open: boolean) => {
    clearTimeout(peekTimer.current);
    peekTimer.current = setTimeout(() => {
      if (!open && focusInside()) {
        // Keyboard focus keeps the panel open. A clicked link can release
        // focus to the persistent menu button when the pointer leaves.
        if (!pointerSelected.current) return;
        navToggle.current?.focus({ preventScroll: true });
      }
      setPeek(open);
    }, open ? PEEK_OPEN_MS : PEEK_CLOSE_MS);
  };
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    clearTimeout(peekTimer.current);
    setPeek(false);
    try {
      localStorage.setItem(NAV_COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      /* not remembered; the panel still collapses for this visit */
    }
  };
  // From 720px the navigation column sits below the header. The header is
  // one row normally but grows when the wallet control has more to say (an
  // unsupported network and its remedy), so its measured height, not a fixed
  // figure, places the column: nothing in the header is ever covered or cut.
  useLayoutEffect(() => {
    const el = header.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const root = document.documentElement;
    const publish = () => root.style.setProperty('--topbar-h', `${el.offsetHeight}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty('--topbar-h');
    };
  }, []);
  // A step's actions that stick above the bottom bar on a phone (a review's
  // Confirm and Cancel, a form's thumb action) cover what scrolls under them.
  // Their measured height joins the page's scroll padding with the header's,
  // so an element scrolled into view (focus, an anchor, a test's click)
  // lands between the header and those actions instead of under either.
  useLayoutEffect(() => {
    if (typeof ResizeObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    const root = document.documentElement;
    let observed: HTMLElement[] = [];
    let frame = 0;
    const publish = () => {
      let h = 0;
      for (const el of observed) if (getComputedStyle(el).position === 'sticky') h = Math.max(h, el.offsetHeight);
      root.style.setProperty('--sticky-actions-h', `${h}px`);
    };
    const ro = new ResizeObserver(publish);
    const rescan = () => {
      frame = 0;
      const now = [...document.querySelectorAll<HTMLElement>(STICKY_ACTIONS)];
      if (now.length !== observed.length || now.some((el, i) => el !== observed[i])) {
        ro.disconnect();
        observed = now;
        for (const el of observed) ro.observe(el);
      }
      publish();
    };
    rescan();
    const mo = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(rescan);
    });
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-phase'] });
    return () => {
      mo.disconnect();
      ro.disconnect();
      if (frame) cancelAnimationFrame(frame);
      root.style.removeProperty('--sticky-actions-h');
    };
  }, []);
  const closeMenu = () => setMenuOpen(false);
  const selectMenuLink = (event: MouseEvent<HTMLAnchorElement>) => {
    pointerSelected.current = event.detail > 0;
    closeMenu();
  };
  // Opening the sheet moves focus into it: the sheet sits earlier in the
  // document than More, so without this a keyboard user's Tab would leave
  // the page instead of reaching the destinations just revealed.
  useEffect(() => {
    if (menuOpen) sheet.current?.querySelector<HTMLElement>('nav a')?.focus();
  }, [menuOpen]);

  return (
    <div
      className="shell"
      data-nav-collapsed={collapsed}
      data-nav-peek={collapsed && peek}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && menuOpen) {
          closeMenu();
          menuButton.current?.focus();
        }
        if (e.key === 'Escape' && peek) {
          // Folding hides the names and the controls; focus moves to the
          // menu button, which stays in view, so it is never left on a hidden one.
          if (focusInside()) navToggle.current?.focus();
          clearTimeout(peekTimer.current);
          setPeek(false);
        }
      }}
    >
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className="topbar" ref={header}>
        {/* From 1024px: the main-menu button, icon only, at the far left of
            the header above the panel it folds (the pattern everyday web
            apps use). Its spoken name is "Main menu" and aria-expanded says
            whether the panel shows its names; the title is the hover tip. */}
        <button
          type="button"
          ref={navToggle}
          className="nav-toggle"
          aria-label={text('shell.mainMenu')}
          title={text('shell.mainMenu')}
          aria-controls="site-menu"
          aria-expanded={!collapsed}
          onClick={toggleCollapsed}
        >
          <ControlIcon control="menu" size={24} />
        </button>
        <NavLink to="/" className="brand" aria-label="Vaipakam home">
          {/* The www brand set: the shield mark on phones, the full wordmark
              from 720px up, each in the resolved theme's colourway. The text
              is the accessible name and shows beside the mark only. */}
          <img src={resolved === 'dark' ? '/icon-dark.svg' : '/icon-light.svg'} alt="" className="brand-mark" width={28} height={28} />
          <img src={resolved === 'dark' ? '/logo-dark.svg' : '/logo-light.svg'} alt="" className="brand-wordmark" width={120} height={36} />
          <span className="brand-text">{text('shell.brand')}</span>
        </NavLink>
        <div
          id="site-menu"
          ref={sheet}
          className="site-menu"
          data-open={menuOpen}
          onPointerEnter={(e) => collapsed && e.pointerType === 'mouse' && schedulePeek(true)}
          onPointerLeave={(e) => collapsed && e.pointerType === 'mouse' && schedulePeek(false)}
          onFocus={() => {
            pointerSelected.current = false;
            if (!collapsed) return;
            clearTimeout(peekTimer.current);
            setPeek(true);
          }}
          onKeyDown={() => { pointerSelected.current = false; }}
          onBlur={(e) => {
            if (collapsed && !e.currentTarget.contains(e.relatedTarget as Node | null)) setPeek(false);
          }}
        >
          <nav aria-label="Primary">
            {basicNav.map(navLink)}
            {advancedNav.length > 0 && (
              <div className="nav-group" role="group" aria-labelledby={advancedLabel}>
                <p id={advancedLabel} className="nav-group-title">
                  {text('shell.advancedPages')}
                </p>
                {advancedNav.map(navLink)}
              </div>
            )}
            {/* Settings is reached from the panel's foot on every width, as
                apps put their settings: it holds no Basic money action, so
                it is not a primary destination (rulebook §4). */}
            <NavLink to="/settings" onClick={selectMenuLink} data-testid="nav-settings">
              <PlaceIcon place="/settings" />
              <span>{text('settings.title')}</span>
            </NavLink>
          </nav>
          <div className="controls">
            <div className="segment" role="group" aria-label="Mode">
              <button type="button" aria-pressed={mode === 'basic'} onClick={() => setMode('basic')}>
                {text('shell.modeBasic')}
              </button>
              <button type="button" aria-pressed={mode === 'advanced'} onClick={() => setMode('advanced')}>
                {text('shell.modeAdvanced')}
              </button>
            </div>
            <label className="select">
              <span className="sr-only">Theme</span>
              <select value={preference} onChange={(e) => setPreference(e.target.value as typeof preference)}>
                <option value="system">System</option>
                <option value="light">Light</option>
                <option value="dark">Dark</option>
              </select>
            </label>
          </div>
        </div>
        <InboxBell />
        <div className="wallet-slot">
          <WalletControl noticeHost={walletNoticeHost} />
        </div>
      </header>
      <div className="wallet-notice-slot" ref={setWalletNoticeHost} />
      <div className="notice tier-a with-icon">
        <span id="shell-preview-notice" role="status">{text('shell.underConstruction')}</span>
        <WhyLink summaryKey="shell.underConstruction" detailKey="shell.underConstructionWhy" contextId="shell-preview-notice" />
      </div>
      {(error || indexWarning) && (
        <div className="network-alerts" id="network-alerts" tabIndex={-1}>
          {error && <p className="tier-a">{text('capability.unreadable')}</p>}
          {indexWarning && marketStatus}
        </div>
      )}
      <div id="main">
        <FirstVisit />
        <TermsAtConnect />
        <PasskeyConfirm />
        <OtherNetworksTerms />
        <OutstandingTx />
        <AccountQueue />
        {holdPage ? <TermsHold /> : <Outlet />}
      </div>
      <footer className="foot">
        <section className="posture" aria-labelledby={statusLabel}>
          <h2 id={statusLabel}>{text('shell.networkStatus')}</h2>
          <IdentityLine />
          {!error && caps === null && <p className="tier-b">{text('capability.reading')}</p>}
          {!error && caps !== null && stale && <p className="tier-b">{text('capability.rereading')}</p>}
          {(indexWarning || error) && <a href="#network-alerts">{text('shell.networkWarning')}</a>}
          {!indexWarning && marketStatus}
          {isAdvanced && (
            <details className="network-details">
              <summary>{text('shell.networkDetails')}</summary>
              <WhyLink summaryKey="rail.source" detailKey="rail.why" />
            </details>
          )}
          <p className="diagnostics-policy">{text('shell.diagnosticsPolicy')}</p>
          {developer && (
            <details key={address} className="network-details developer-panel">
              <summary className="btn">{text('shell.developer')}</summary>
              <p>{format('shell.build', { hash: import.meta.env.VITE_BUILD_HASH ?? 'unknown', time: import.meta.env.VITE_BUILD_TIME ?? 'unknown' })}</p>
              {!error && caps !== null && (
                <WhyLink
                  summaryKey="capability.routed"
                  detailKey="capability.why"
                  vars={{ chain: String(chainId), count: String(caps.routedSelectors?.size ?? 0) }}
                />
              )}
              <Link to="/console">{text('shell.protocol')}</Link>
            </details>
          )}
        </section>
        <WhyLink summaryKey="shell.mode" detailKey="shell.modeWhy" vars={{ mode }} />
        <p className="tier-b">
          <Link to="/governance">{text('governance.footerLink')}</Link>
        </p>
        <p className="tier-b">
          <Link to="/risks">{text('keyRisks.footerLink')}</Link>
        </p>
        <p className="tier-b">
          <Link to="/wallet-keys">{text('walletKeys.footerLink')}</Link>
        </p>
        <p className="tier-b">
          <a href={LICENSING_URL} target="_blank" rel="noreferrer">{copyrightLine()}</a>
        </p>
      </footer>
      <nav className="bottom-bar" aria-label="Quick access">
        {quick.map((e) => (
          <NavLink key={e.path} to={e.path} end={e.path === '/'} onClick={closeMenu}>
            <PlaceIcon place={e.path} />
            <span>{e.name}</span>
          </NavLink>
        ))}
        <button ref={menuButton} type="button" aria-expanded={menuOpen} aria-controls="site-menu" onClick={() => setMenuOpen((o) => !o)}>
          <PlaceIcon place="more" />
          <span>{text('shell.more')}</span>
        </button>
      </nav>
      <HelpPanel />
    </div>
  );
}

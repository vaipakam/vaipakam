/**
 * Google Analytics 4 on the marketing site, behind the visitor's consent
 * (#4389). Basic consent mode: until the visitor turns Analytics on in the
 * consent banner, no Google script is on the page and nothing is sent to
 * Google. There is no inline loader in `index.html`; the tag is added by
 * this module only after consent, from the one host the content policy
 * allows for it (`public/_headers`).
 *
 * What is sent, and what is not:
 *   - The page's PATH on this site, never its query string or fragment, so
 *     nothing typed into a URL, no campaign tag and no click id reaches
 *     Google. A path that is not a plain site path (anything beyond
 *     letters, digits, `-`, `_` and `/`, a long hex run such as an address,
 *     or an over-long segment) is sent as `/other`.
 *   - The referring site's ORIGIN only, never its path or query.
 *   - No user id, no wallet address (the site connects no wallet), no
 *     Google signals, no ad personalisation; the advertising and
 *     personalisation consent categories are always denied.
 *   - Google's own "enhanced measurement" events, as the property is set
 *     (owner, 2026-12-09): outbound link clicks (the link's address),
 *     scroll depth, file downloads (the file's address) and form start and
 *     submit (form id, name and destination; the help search forms carry a
 *     fixed `action` so the destination never holds a typed query). Site
 *     search and history-based page changes are OFF in the property: the
 *     first reads the real address bar's `?q=`, and the site reports its
 *     own route changes.
 *   - What visitors search for in the help, sent by the site itself
 *     (`trackHelpSearch`, owner 2026-12-09) as `view_search_results`, with
 *     the term cleaned first (`cleanSearchTerm`: addresses, long tokens,
 *     anything with `@` and long digit runs removed, capped at 60
 *     characters). Google's own site-search measurement stays off: it
 *     would read the raw `?q=`.
 *   - The `_ga` cookies are host-only on this site (not shared with the
 *     app's subdomain) and are deleted when the visitor turns Analytics off.
 *
 * This site only. The connected app (`apps/app`) and alpha05 load no
 * analytics, and nothing here is imported by them.
 */

/** The GA4 Measurement ID of the live marketing site. Not a secret: it is
 *  in every page the tag runs on. A build can name another with
 *  `VITE_GA_MEASUREMENT_ID`, or switch analytics off with the value `off`. */
export const DEFAULT_GA_MEASUREMENT_ID = 'G-KSL61Z65BF';

const MEASUREMENT_ID_PATTERN = /^G-[A-Z0-9]{4,20}$/;

/** The host the tag loads from; `public/_headers` allows exactly this one
 *  for scripts. */
export const GA_TAG_ORIGIN = 'https://www.googletagmanager.com';

/**
 * The Measurement ID this build uses, or null for none. A development
 * server never sends (the default applies to production builds only), and
 * a malformed value turns analytics off rather than loading a script URL
 * built from it.
 */
export function resolveMeasurementId(
  configured: string | undefined,
  production: boolean,
): string | null {
  const raw = configured?.trim();
  if (raw === 'off') return null;
  const id = raw || (production ? DEFAULT_GA_MEASUREMENT_ID : '');
  return MEASUREMENT_ID_PATTERN.test(id) ? id : null;
}

const MAX_SEGMENT = 64;

/**
 * The path sent for a page: the pathname alone, and only when it is a plain
 * site path. Anything else is `/other`, so a mistyped or pasted URL that
 * reaches the not-found page cannot carry what was typed to Google.
 */
export function analyticsPath(pathname: string): string {
  if (!pathname.startsWith('/')) return '/other';
  if (!/^[A-Za-z0-9/_-]*$/.test(pathname)) return '/other';
  if (/[0-9a-fA-F]{16,}/.test(pathname)) return '/other';
  if (pathname.split('/').some((s) => s.length > MAX_SEGMENT)) return '/other';
  return pathname;
}

/** The referring site's origin, or '' when there is none or it is this site
 *  (an in-site referrer could carry a query string). */
export function analyticsReferrer(referrer: string, ownOrigin: string): string {
  if (!referrer) return '';
  try {
    const origin = new URL(referrer).origin;
    if (origin === 'null' || origin === ownOrigin) return '';
    return origin;
  } catch {
    return '';
  }
}

const SEARCH_TERM_MAX = 60;
const REMOVED = '[removed]';

/**
 * A help-search term as it may be sent: trimmed, lowercased, spaces
 * collapsed, then every word that could identify someone or something they
 * hold replaced with `[removed]` (a `0x` hex run of 8 or more, a letters-and-
 * digits token of 26 or more such as a base58 address, anything with `@`, a
 * run of 6 or more digits), capped at 60 characters. Null for a term
 * shorter than 2 characters, which is never searched.
 */
export function cleanSearchTerm(raw: string): string | null {
  const term = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  if (term.length < 2) return null;
  const cleaned = term
    .split(' ')
    .map((word) => {
      if (word.includes('@')) return REMOVED;
      if (/0x[0-9a-f]{8,}/.test(word)) return REMOVED;
      if (/[a-z0-9]{26,}/.test(word)) return REMOVED;
      if (/[0-9]{6,}/.test(word)) return REMOVED;
      return word;
    })
    .join(' ');
  return cleaned.slice(0, SEARCH_TERM_MAX);
}

type GtagFn = (...args: unknown[]) => void;

interface AnalyticsWindow {
  dataLayer?: unknown[];
  gtag?: GtagFn;
  [key: `ga-disable-${string}`]: boolean | undefined;
}

let activeId: string | null = null;
let scriptAdded = false;
let firstReferrerSent = false;
let lastPathSent: string | null = null;
let lastSearchSent: string | null = null;
/** A help search made while analytics was off, kept in this page's memory
 *  only (never sent, never stored) so that turning Analytics on while the
 *  results are showing reports that search. Dropped on any route change and
 *  when analytics is turned off. */
let pendingSearch: { raw: string; hasResults: boolean; path: string } | null = null;

function measurementIdForBuild(): string | null {
  // `import.meta.env` is undefined outside Vite (the build's own scripts),
  // so read it defensively.
  const env = (import.meta as { env?: Record<string, unknown> }).env;
  return resolveMeasurementId(
    typeof env?.VITE_GA_MEASUREMENT_ID === 'string' ? env.VITE_GA_MEASUREMENT_ID : undefined,
    env?.PROD === true,
  );
}

function ensureGtag(w: AnalyticsWindow): GtagFn {
  w.dataLayer = w.dataLayer || [];
  if (typeof w.gtag !== 'function') {
    // gtag.js reads `arguments` objects from the data layer, not arrays.
    w.gtag = function gtag() {
      // eslint-disable-next-line prefer-rest-params
      w.dataLayer!.push(arguments);
    };
  }
  return w.gtag;
}

/**
 * Start analytics after the visitor turned Analytics on. Safe to call more
 * than once; the tag is added only the first time.
 */
export function startAnalytics(): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const id = measurementIdForBuild();
  if (!id) return;
  const w = window as unknown as AnalyticsWindow;
  w[`ga-disable-${id}`] = false;
  const gtag = ensureGtag(w);
  if (!scriptAdded) {
    gtag('consent', 'default', {
      ad_storage: 'denied',
      ad_user_data: 'denied',
      ad_personalization: 'denied',
      personalization_storage: 'denied',
      analytics_storage: 'denied',
      functionality_storage: 'granted',
      security_storage: 'granted',
    });
  }
  gtag('consent', 'update', { analytics_storage: 'granted' });
  if (!scriptAdded) {
    gtag('set', 'ads_data_redaction', true);
    // The page fields are set at GLOBAL scope only, before `config`, and
    // never passed to `config`: a `config` value outranks a global `set`,
    // so a location given there would pin every later automatic event
    // (engagement, scroll) to the landing page after an in-site navigation.
    gtag('set', pageFields(window.location.pathname));
    gtag('js', new Date());
    gtag('config', id, {
      send_page_view: false,
      allow_google_signals: false,
      allow_ad_personalization_signals: false,
      cookie_domain: 'none',
      cookie_flags: 'SameSite=Lax;Secure',
    });
    const script = document.createElement('script');
    script.async = true;
    script.src = `${GA_TAG_ORIGIN}/gtag/js?id=${encodeURIComponent(id)}`;
    document.head.appendChild(script);
    scriptAdded = true;
  }
  activeId = id;
  trackPageView(window.location.pathname);
  // The visitor may have opened a help-results page before turning
  // Analytics on: report that search now, once, for the page still shown.
  const pending = pendingSearch;
  pendingSearch = null;
  if (pending && pending.path === window.location.pathname) {
    trackHelpSearch(pending.raw, pending.hasResults);
  }
}

/**
 * Stop analytics after the visitor turned Analytics off: nothing more is
 * sent and the `_ga` cookies are deleted. The script already on the page
 * stays loaded but idle until the next page load, which does not add it.
 */
export function stopAnalytics(): void {
  if (typeof window === 'undefined') return;
  const id = activeId ?? measurementIdForBuild();
  const w = window as unknown as AnalyticsWindow;
  if (id) w[`ga-disable-${id}`] = true;
  if (typeof w.gtag === 'function') {
    w.gtag('consent', 'update', { analytics_storage: 'denied' });
  }
  activeId = null;
  lastPathSent = null;
  lastSearchSent = null;
  pendingSearch = null;
  deleteAnalyticsCookies(id);
}

function pageFields(pathname: string): Record<string, string> {
  const fields: Record<string, string> = {
    page_location: `${window.location.origin}${analyticsPath(pathname)}`,
  };
  if (!firstReferrerSent) {
    fields.page_referrer = analyticsReferrer(document.referrer, window.location.origin);
  } else {
    fields.page_referrer = '';
  }
  return fields;
}

/**
 * Record a page view for the current route, if analytics is on. The same
 * path twice in a row is one view (the route tracker and the start both
 * report the landing page).
 */
export function trackPageView(pathname: string): void {
  if (!activeId || typeof window === 'undefined') return;
  const w = window as unknown as AnalyticsWindow;
  if (typeof w.gtag !== 'function') return;
  if (pathname === lastPathSent) return;
  lastPathSent = pathname;
  if (pendingSearch && pendingSearch.path !== pathname) pendingSearch = null;
  const fields = pageFields(pathname);
  firstReferrerSent = true;
  // `set` keeps every later event (engagement, scroll) on the same
  // path-only location instead of the full address bar.
  w.gtag('set', fields);
  w.gtag('event', 'page_view', { ...fields, send_to: activeId });
}

function deleteAnalyticsCookies(id: string | null): void {
  if (typeof document === 'undefined') return;
  const names = ['_ga', '_gid', '_gat'];
  if (id) names.push(`_ga_${id.slice(2)}`);
  const expired = 'expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  const host = window.location.hostname;
  const parent = host.split('.').slice(-2).join('.');
  for (const name of names) {
    document.cookie = `${name}=; ${expired}`;
    document.cookie = `${name}=; ${expired}; domain=${host}`;
    if (parent !== host) document.cookie = `${name}=; ${expired}; domain=.${parent}`;
  }
}

/**
 * Report a help search, if analytics is on: the cleaned term and whether it
 * found anything. The same term twice in a row is one search (a re-render
 * of the results page, or its results settling, is not a new search).
 * While analytics is off nothing is sent; the latest search is held in
 * memory for the page showing it and reported if Analytics is turned on
 * there.
 */
export function trackHelpSearch(rawTerm: string, hasResults: boolean): void {
  if (typeof window === 'undefined') return;
  if (!activeId) {
    // Off: send nothing. Remember the latest search on this page only, so
    // a later consent while it is still showing reports it (startAnalytics).
    pendingSearch = { raw: rawTerm, hasResults, path: window.location.pathname };
    return;
  }
  const w = window as unknown as AnalyticsWindow;
  if (typeof w.gtag !== 'function') return;
  const term = cleanSearchTerm(rawTerm);
  if (term === null) return;
  if (term === lastSearchSent) return;
  lastSearchSent = term;
  w.gtag('event', 'view_search_results', {
    search_term: term,
    has_results: hasResults,
    send_to: activeId,
  });
}

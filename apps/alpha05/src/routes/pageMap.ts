/**
 * The page map (rulebook §4) and the build order (§5). Every route exists
 * from the first deploy so a bookmark never 404s, and a page that is not
 * built yet SAYS so, naming the matrix rows it will carry, instead of
 * showing an empty frame a user could read as "you have nothing here".
 */
export type RouteTier = 'basic' | 'advanced' | 'public';

export interface PageEntry {
  path: string;
  name: string;
  tier: RouteTier;
  /** Matrix row prefixes this page will carry (docs/internal/alpha05/feature-matrix.md),
   *  which its placeholder shows. Only for a page not built yet: a built
   *  page's rows are the comment beside its entry, because this list is part
   *  of the first screen's download. */
  rows?: string;
  /** The epic's build order, 1 = first. */
  order: number;
  built: boolean;
  /** Whether the page is a primary destination (in the main navigation).
   *  Which MODE shows it is not stored here: it is derived from `tier`
   *  below (RB-MODE, rulebook §4). Pages reached from a control instead
   *  (Alerts and Settings from the account menu, Help and the Verifier from
   *  the footer, a Position from its list, Activity from the account menu)
   *  are not primary. */
  nav: boolean;
  /** Where the SAME job is done in the current app today (apps/app's
   *  router), so the placeholder's fallback link lands on the feature and
   *  not on a path the current app does not serve. `null` where the current
   *  app has no page for it (the placeholder then offers no link). A `:id`
   *  segment is filled from this route's params. */
  currentApp: string | null;
}

export const PAGES: readonly PageEntry[] = [
  { path: '/', name: 'Home', tier: 'basic', order: 1, built: true, nav: true, currentApp: '/' }, // positions with next action, deadlines, first-run cards
  { path: '/borrow', name: 'Borrow', tier: 'basic', order: 2, built: true, nav: true, currentApp: '/borrow' }, // OFF (borrow side), LN origination
  { path: '/lend', name: 'Lend', tier: 'basic', order: 3, built: true, nav: true, currentApp: '/lend' }, // OFF (lend side), auto-lend intents
  { path: '/lend/now', name: 'Lend now', tier: 'basic', order: 28, built: true, nav: false, currentApp: null }, // OFF (waiting borrow requests), LN origination by hand
  { path: '/positions', name: 'Positions', tier: 'basic', order: 4, built: true, nav: true, currentApp: '/positions' }, // LN list, quick actions
  { path: '/markets', name: 'Markets', tier: 'basic', order: 29, built: true, nav: true, currentApp: null }, // OFF pair markets and rate history
  { path: '/orders', name: 'Orders', tier: 'basic', order: 30, built: true, nav: true, currentApp: null }, // OFF individual loan orders and Auto-lend instructions
  { path: '/positions/:id', name: 'Position', tier: 'basic', order: 5, built: true, nav: false, currentApp: '/positions/:id' }, // LN, EX (113 rows, action-first)
  { path: '/claims', name: 'Claims', tier: 'basic', order: 6, built: true, nav: true, currentApp: '/claims' }, // RW claims, EX settlements, extension reserve
  { path: '/vault', name: 'Vault', tier: 'basic', order: 7, built: true, nav: true, currentApp: '/vault' }, // ACC depository, holdings, untracked assets
  { path: '/offers', name: 'Offers', tier: 'basic', order: 8, built: true, nav: true, currentApp: '/offers' }, // OFF my offers and the book
  { path: '/offers/:id', name: 'Offer', tier: 'basic', order: 8, built: true, nav: false, currentApp: '/offers/:id' }, // OFF offer detail, accept, cancel, clean-up
  { path: '/alerts', name: 'Alerts', tier: 'basic', order: 9, built: true, nav: false, currentApp: '/settings' }, // ACC alerts, Telegram, push
  { path: '/settings', name: 'Settings', tier: 'basic', order: 10, built: true, nav: false, currentApp: '/settings' }, // ACC settings, consents, data rights
  { path: '/rent', name: 'Rent', tier: 'basic', order: 11, built: true, nav: true, currentApp: '/rent' }, // NFT rentals
  { path: '/rewards', name: 'Rewards', tier: 'basic', order: 12, built: true, nav: true, currentApp: '/vpfi' }, // RW VPFI, tiers, recycling
  { path: '/protection', name: 'Protection', tier: 'advanced', order: 13, built: true, nav: true, currentApp: '/vault/protection' }, // ACC protected account mode
  { path: '/desk', name: 'Desk', tier: 'advanced', order: 14, built: true, nav: true, currentApp: '/desk' }, // OFF markets, rate ladder, signed orders
  { path: '/console', name: 'Console', tier: 'advanced', order: 15, built: true, nav: true, currentApp: '/protocol-console' }, // ACC switches, keeper posture, pause
  { path: '/recover', name: 'Recover', tier: 'advanced', order: 16, built: true, nav: true, currentApp: '/recover' }, // ACC/NFT adoption and disown
  { path: '/analytics', name: 'Analytics', tier: 'public', order: 17, built: true, nav: true, currentApp: '/analytics' }, // metrics, transparency
  { path: '/nft', name: 'Verifier', tier: 'public', rows: 'NFT position verifier', order: 18, built: false, nav: false, currentApp: '/nft' },
  { path: '/activity', name: 'Activity', tier: 'basic', order: 19, built: true, nav: false, currentApp: '/activity' }, // ACC activity feed
  { path: '/help', name: 'Help', tier: 'public', rows: 'help, guides, build provenance', order: 20, built: false, nav: false, currentApp: '/help' },
  { path: '/governance', name: 'Governance', tier: 'public', order: 21, built: true, nav: false, currentApp: null }, // queued governance changes (#3237)
  { path: '/risks', name: 'Key risks', tier: 'public', order: 22, built: true, nav: false, currentApp: null }, // key risks (#3661)
  { path: '/wallet-keys', name: 'Your wallet and its keys', tier: 'public', order: 23, built: true, nav: false, currentApp: null }, // self-custody wallet notice (#3671)
  { path: '/rates', name: 'Observed rates', tier: 'public', order: 24, built: true, nav: false, currentApp: null }, // observed loan rates by term (#3751)
  { path: '/kit', name: 'Continue from another app', tier: 'basic', order: 25, built: true, nav: false, currentApp: null }, // embedded lending kit hand-off (#3773)
  { path: '/checkup', name: 'Security checkup', tier: 'basic', order: 27, built: true, nav: false, currentApp: null }, // protection level and security checkup (#3345)
  { path: '/private', name: 'Private offer', tier: 'basic', order: 26, built: true, nav: false, currentApp: null }, // private loan by link (#4204)
  { path: '/list', name: 'Shared list', tier: 'basic', order: 31, built: true, nav: false, currentApp: null }, // shared list of wallets by link (#4811)
  { path: '/move', name: 'Move between borrowings', tier: 'basic', order: 32, built: true, nav: false, currentApp: null }, // move value between own borrowings (#4533)
  { path: '/lend/setup', name: 'Set up lending', tier: 'basic', order: 33, built: true, nav: false, currentApp: null }, // one lending balance, limits per collateral (#4102)
];

/** The current app's address for the same job, with this route's params
 *  filled in; null when the current app has no page for it. Alerts live on the
 *  current app's Settings page, Rewards on its VPFI page, Protection under its
 *  Vault, the Console at its protocol-console address. */
export function currentAppHref(page: PageEntry, params: Readonly<Record<string, string | undefined>>): string | null {
  if (page.currentApp === null) return null;
  const path = page.currentApp.replace(/:(\w+)/g, (_, key: string) => params[key] ?? '');
  if (path.includes('//') || (path.endsWith('/') && path !== '/')) return null;
  return `https://app.vaipakam.com${path}`;
}

/** Where a job lives today: this app's own page when it is built, otherwise
 *  the current app's page for the same job (or nowhere, when it has none).
 *  Flows that hand the reader on to another page (a finish card's next step,
 *  a review's "where to manage this") ask here, so the link switches to this
 *  app by itself the day the page is built, and never points at a
 *  placeholder after money has moved. */
export type PageHandoff = { kind: 'here'; to: string } | { kind: 'currentApp'; href: string } | { kind: 'none' };

export function pageHandoff(path: string): PageHandoff {
  const page = PAGES.find((p) => p.path === path);
  if (!page) return { kind: 'none' };
  if (page.built) return { kind: 'here', to: path };
  const href = currentAppHref(page, {});
  return href === null ? { kind: 'none' } : { kind: 'currentApp', href };
}

/** The primary navigation, DERIVED from the page map (RB-MODE): Basic shows
 *  every primary page that holds a Basic capability; Advanced shows every
 *  primary page, the public Analytics view included (rulebook §4 table).
 *  Nothing lists paths by hand, so a page's tier and its navigation cannot
 *  disagree (Codex on #3179 found Offers marked Basic yet absent here). */
export const NAV_BASIC: readonly PageEntry[] = PAGES.filter((p) => p.nav && p.tier === 'basic');
export const NAV_ADVANCED: readonly PageEntry[] = PAGES.filter((p) => p.nav);

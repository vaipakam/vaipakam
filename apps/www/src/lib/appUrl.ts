/**
 * Cross-domain URL builder for the connected-app surface.
 *
 * The marketing site links to a handful of public-read tools that live
 * on the connected-app domain — analytics, the position lookup,
 * protocol console — plus the "Launch App" CTA. None are co-located here
 * because the industry pattern (Uniswap, Morpho, dYdX, ...) keeps
 * read-only public dashboards on the app subdomain alongside the
 * wallet-bearing write flows.
 *
 * This site never imports from the connected app, so the coupling is a
 * URL and nothing more — but it is a URL AND a route table, which is
 * what #1854 established the hard way. The two surfaces answer on
 * different paths, so rehoming the app is not a one-line change of a
 * host: call sites moved from raw paths to named destinations (`CTA`,
 * `Footer`, `Hero`, `Navbar`, `BuyVPFIMarketing`) precisely so the host
 * and the routes cannot be changed independently. Preserve that coupling
 * in any future cutover work.
 *
 * Dev override: `VITE_APP_URL=http://localhost:5173` in the active
 * `.env` points these links at a local dev server. See the note on
 * that constant — it moves the host only.
 */

/**
 * THE CUTOVER SWITCH — host and paths move together, on purpose.
 *
 * THE CUTOVER IS DONE for every destination this helper builds:
 * `APP_TARGET` now defaults to `'app'`, so all six resolve to
 * `app.vaipakam.com`. The switch is KEPT rather than inlined, because
 * the property it guarantees outlives the migration — the host and the
 * route table can still only move as a pair, and a rollback is one
 * constant rather than a hunt through call sites.
 *
 * The half that was easy to miss, and still is: the two surfaces do not
 * agree on paths. The
 * position lookup is `/nft-verifier` on the legacy app and `/lookup` on
 * the new one; the VPFI vault is `/vpfi-vault` and `/vpfi`. Deferring the host
 * while leaving new-app paths in the call sites produces exactly the
 * same breakage as flipping the host too early — an earlier revision
 * of this file did precisely that.
 *
 * So call sites name a DESTINATION, never a path, and one constant
 * selects the host and the route table as a pair. They cannot drift.
 *
 * TO COMPLETE THE CUTOVER, in this order:
 *   1. DONE — the Worker is deployed WITH operator env (`cd apps/app &&
 *      pnpm run deploy`, never a bare `build`; a build missing
 *      `VITE_INDEXER_ORIGIN` has no offer book, push rail or config
 *      snapshot, and the `deploy` script hard-fails on that where a
 *      plain build only warns).
 *   2. DONE — `app.vaipakam.com` is bound and serves `vaipakam-app`.
 *      Verified by asset-hash identity, not by status code: every path
 *      on both hosts returns the same 200 SPA shell, so probing a route
 *      proves nothing. The bound host served the exact
 *      `/assets/index-*.js` hash a local `pnpm run deploy` had just
 *      produced. Check it that way if you need to re-confirm.
 *   3. DONE — `APP_TARGET` defaults to `'app'`. The sense of the
 *      override is INVERTED with it: `VITE_APP_TARGET=legacy` now opts
 *      OUT. That direction matters — an unset or typo'd value must land
 *      on the surface users are meant to be on, and after the flip that
 *      is the app.
 *   4. DONE — the hard-coded recovery links in the ten
 *      `packages/user-guide/content/userguide/Advanced.*.md` files point at
 *      `https://app.vaipakam.com/recover`. Markdown cannot call this
 *      helper, so they were moved by hand and do NOT travel with
 *      `APP_TARGET`.
 *
 *      They moved WITH THE HOST RETIREMENT (defi.vaipakam.com redirects
 *      to the app host path for path), because `/recover` is the one flow
 *      carrying PER-ORIGIN safety state: `Recover.tsx`'s pending-recovery
 *      marker is browser storage, which the new origin cannot read, and a
 *      redirect does not change that. What retired the condition is the
 *      signature itself. Every recovery the legacy form signed carries a
 *      deadline 30 minutes out (`RECOVERY_DEADLINE_SECONDS` in its last
 *      source, apps/defi `VaultRecover.tsx` at 67addd7f, the same value
 *      `apps/app` signs), and the redirect DISABLES the legacy form. So
 *      every legacy attempt is dead on chain within 30 minutes of the
 *      redirect, whatever its marker says. The residual case is a user
 *      who signed on the old host in those 30 minutes and then signs a
 *      second recovery on the new one: both carry the same nonce, so
 *      whichever mines first is the recovery and the other reverts,
 *      costing its gas and nothing else. That was accepted as the price
 *      of retiring the host (testnet, prelive), with the switch made at a
 *      quiet hour, rather than built a cross-origin handoff for.
 *   5. DONE — the agent's `FRONTEND_ORIGIN` entry zero is the app host,
 *      moved together with the Frame paths in `frames.ts` (`/` and
 *      `/positions/wallet/<address>`). `apps/app` also answers the legacy
 *      `/app/*` and `/nft-verifier` shapes, so links already sent keep
 *      working through the redirect.
 *   6. DONE — the discovery links in `apps/indexer/src/apiIndex.ts` and
 *      `apps/www/scripts/generate-llms.mjs`, which automated consumers
 *      read, now advertise `app.vaipakam.com`.
 *   7. DONE — the app's Vpfi page carries `id="deposit"` on its first
 *      actionable deposit card, and the `app` route above resolves
 *      `vpfiVault` to `/vpfi#deposit`. The legacy name `step-2` was an
 *      artifact of a card that rendered as "Step 1"; the new id says
 *      what it is.
 *
 * BLOCKERS — do not flip while any of these is open:
 *   - #1961 — CLEARED. `apps/app` now gates every routed surface on the
 *     in-force ToS version, failing closed on a pending or failed read
 *     (`apps/app/src/contracts/tosGate.ts`, `LegalGate.tsx`). The gate is
 *     inert while `currentTosVersion` is 0 and bites the moment governance
 *     installs one, which is what the flip needed.
 *   - #1960 — CLEARED. `apps/app` serves `/data-rights`
 *     (`App.tsx`), and it renders on the bound host. The concern was
 *     real and is spent: the marketing site's export/erase controls
 *     could never have stood in, because they run on THIS origin and
 *     browser storage is same-origin, so they can neither read nor clear
 *     what the app keeps (preferences, alert settings, notification
 *     cursors, pending transactions, diagnostics). The app now carries
 *     its own.
 *   - #1959 — CLEARED. `apps/app` now serves both `/analytics` (with the
 *     `#transparency` section the footer deep-links) and
 *     `/protocol-console`, so `legacyToolUrl` is deleted and all six
 *     destinations travel through `appUrl`. This was the last thing
 *     keeping `defi.vaipakam.com` alive for LINK reasons.
 *
 * Nothing on this list remains. Every step is done and
 * defi.vaipakam.com redirects to the app host.
 */
type AppTarget = 'legacy' | 'app';

/**
 * Which surface the links point at. `VITE_APP_TARGET` overrides it so a
 * preview or local build can aim at `apps/app` WITHOUT editing tracked
 * source — important because the override has to move the route table
 * too, not just the host. Pointing `VITE_APP_URL` at a local `apps/app`
 * dev server while this stayed `legacy` would emit `/nft-verifier` and
 * `/vpfi-vault` at an app that serves `/nft` and `/vpfi`: the exact
 * host/path drift this helper exists to prevent, reintroduced through
 * the dev path.
 *
 * Anything other than 'legacy' reads as 'app'. The sense is INVERTED
 * from the pre-cutover version, and deliberately so: an unset or typo'd
 * value must land on the surface users are meant to be on, and that is
 * now the app. Before the flip the same reasoning pointed the other way.
 * `VITE_APP_TARGET=legacy` is the explicit opt-out, kept so a rollback
 * needs no code change.
 */
const APP_TARGET: AppTarget =
  import.meta.env.VITE_APP_TARGET === 'legacy' ? 'legacy' : 'app';

/** Per-surface routes. Same destinations, different paths. */
// Entries carry any FRAGMENT too, because the anchor is part of the
// destination and differs per surface. The legacy VPFI page keeps
// `id="step-2"` on its first actionable deposit card specifically as a
// deep-link target, and the marketing CTA promises that landing position;
// dropping the fragment silently lands users at the top of an
// educational page instead. The app's Vpfi page carries `id="deposit"`
// for the same reason, on BOTH its connected and disconnected branches —
// most CTA arrivals have no wallet, so anchoring only the connected view
// would drop the majority at the top of the page. The page also
// re-scrolls once its async availability read settles, because a lazy
// route resolves the fragment against a shell that does not yet contain
// the element. Keep all three properties together: the id, both
// branches, and the re-scroll. (This note used to say the app had no
// equivalent anchor and to give it one before switching `vpfiVault` —
// #1959 did both, and the instruction outlived the work.)
const ROUTES: Record<AppTarget, Record<AppDestination, string>> = {
  legacy: {
    home: '/',
    positionLookup: '/nft-verifier',
    vpfiVault: '/vpfi-vault#step-2',
    analytics: '/analytics',
    analyticsTransparency: '/analytics#transparency',
    protocolConsole: '/protocol-console',
  },
  app: {
    home: '/',
    // #4358 / #4366: the public, read-only position lookup (no
    // "verifier" naming). `/nft` still redirects here for old links.
    positionLookup: '/lookup',
    // The app's deposit card carries `id="deposit"`; the legacy name
    // `step-2` was an artifact of a card that rendered as "Step 1".
    vpfiVault: '/vpfi#deposit',
    analytics: '/analytics',
    analyticsTransparency: '/analytics#transparency',
    protocolConsole: '/protocol-console',
  },
};

/** Where a link can point. Add a member here, not a raw path at a call site. */
export type AppDestination =
  | 'home'
  | 'positionLookup'
  | 'vpfiVault'
  | 'analytics'
  | 'analyticsTransparency'
  | 'protocolConsole';

const DEFAULT_HOST =
  APP_TARGET === 'app' ? 'https://app.vaipakam.com' : 'https://defi.vaipakam.com';

/**
 * `VITE_APP_URL` overrides the HOST. Set `VITE_APP_TARGET=app` alongside
 * it when pointing at an `apps/app` dev server, so the route table moves
 * with the host.
 */
const APP_URL = (import.meta.env.VITE_APP_URL ?? DEFAULT_HOST).replace(/\/$/, '');

/**
 * Destinations the deployed app does not serve yet. The marketing site
 * ships on its own schedule, so a link to a page the live app lacks would
 * land a visitor on the app's not-found screen. Call sites ask
 * `isAppDestinationLive` and leave such a link out.
 *
 * `positionLookup` (#4358): the public `/lookup` page ships with the app
 * at the testnet fresh deploy (owner, 2026-12-09: apps/app waits for it,
 * the marketing site deploys now). Remove it from this set, and the
 * "available with the next app release" line from the user guide's
 * position-lookup chapter, in the same change that deploys that app.
 */
const NOT_YET_IN_APP: ReadonlySet<AppDestination> = new Set<AppDestination>([
  'positionLookup',
]);

/** Whether the deployed app serves this destination; false means do not
 *  link to it yet. */
export function isAppDestinationLive(destination: AppDestination): boolean {
  return !NOT_YET_IN_APP.has(destination);
}

export function appUrl(destination: AppDestination): string {
  return `${APP_URL}${ROUTES[APP_TARGET][destination]}`;
}

/*
 * `legacyToolUrl` USED TO LIVE HERE, and its removal is the point.
 *
 * It existed for the two surfaces #1854 rehomed but did not port —
 * Analytics and the Protocol Console — pinning their links to the one
 * deployment that served them while every other destination followed
 * `APP_TARGET`. Its own docstring said it existed to be removed rather
 * than to become a second permanent surface. Both tools are now ported
 * (#1959), so it is gone and all six destinations move together.
 *
 * That was also the last thing keeping `defi.vaipakam.com` alive: it can
 * now be retired or redirected as far as THESE links are concerned.
 *
 * The ten user-guide `/recover` links were the last exception, held
 * back for the per-origin pending-recovery state; they moved with the
 * host retirement, for the reasons in step 4.
 */

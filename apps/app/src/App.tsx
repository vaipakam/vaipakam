/**
 * Route table. Two rules keep dead-end URLs impossible (audit
 * F-20260702-005):
 *   - likely aliases redirect to the canonical route;
 *   - everything else lands on the in-shell NotFound page, never a
 *     blank screen.
 */
import { lazy, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom';
import { SUPPORTED_LOCALES } from '@vaipakam/i18n/glossary';
import i18n from './i18n';
import { AppShell } from './components/AppShell';
import {
  LEGACY_SETTINGS_ANCHORS,
  legacyCreateOfferTarget,
  legacyLoanTarget,
} from './lib/legacyRoutes';
// The landing route (Home) stays in the boot chunk so the first paint
// after mount is instant; everything else is a lazy chunk (UX-005) —
// advanced surfaces (desk/charts, offers, activity, vpfi, verifier) and
// the once-per-session pages (faucet, settings, help) don't belong in
// the code every first-time visitor downloads.
//
// UX2-008 — Borrow and Lend were kept eager too, but each imports
// `OfferFlow` → the contracts layer → the combined Diamond ABI
// (~761 kB), so their eager presence dragged that whole chunk onto the
// FIRST-paint critical path of every route, including the marketing
// landing (Home) and Help. Lazy-loading them (like every other route)
// keeps the ABI chunk off a disconnected first paint entirely; the
// trade is a brief in-shell "Loading…" the first time the user opens
// /borrow or /lend — the same treatment the other action routes already
// have, painted inside the already-live shell.
import { Home } from './pages/Home';

/**
 * Hard navigation to a URL outside this SPA (#1959).
 *
 * A react-router <Navigate> cannot leave the origin, and an <a> would
 * need the user to click. This is for paths the app deliberately does
 * NOT own but must keep working — currently only
 * `/protocol-console/docs`, whose prose lives on the marketing apex so
 * it indexes beside the other public explainers.
 *
 * `replace` rather than `assign`: the redirect should not sit in the
 * back-stack, or Back from the docs bounces the reader straight out
 * again instead of returning them here.
 */
/**
 * Leaves this origin for `url`, CARRYING THE FRAGMENT.
 *
 * The destination reference supports stable `#<knob-id>` deep links, so
 * a bookmark or an old connected-app link to one parameter's section
 * has to survive the hop. Dropping the hash lands every one of them at
 * the top of a long document — the reader is on the right page and has
 * to hunt for the row they asked for, which is the quiet half of a
 * broken link (review round 2 P2). Search is carried for the same
 * reason; a redirect that discards what the URL said is not a redirect
 * to the same place.
 *
 * An incoming hash wins only when the target does not name one itself.
 */
function ExternalRedirect({ url }: { url: string }) {
  if (typeof window !== 'undefined') {
    const target = new URL(url);
    if (!target.hash && window.location.hash) target.hash = window.location.hash;
    if (!target.search && window.location.search) target.search = window.location.search;
    window.location.replace(target.toString());
  }
  return null;
}
const Marketplace = lazy(() => import('./pages/Marketplace').then((m) => ({ default: m.Marketplace })));

const Borrow = lazy(() =>
  import('./pages/Borrow').then((m) => ({ default: m.Borrow })),
);
const Lend = lazy(() => import('./pages/Lend').then((m) => ({ default: m.Lend })));

const Rent = lazy(() => import('./pages/Rent').then((m) => ({ default: m.Rent })));
const Positions = lazy(() =>
  import('./pages/Positions').then((m) => ({ default: m.Positions })),
);
const PositionDetails = lazy(() =>
  import('./pages/PositionDetails').then((m) => ({ default: m.PositionDetails })),
);
const Claims = lazy(() =>
  import('./pages/Claims').then((m) => ({ default: m.Claims })),
);
const Offers = lazy(() =>
  import('./pages/Offers').then((m) => ({ default: m.Offers })),
);
const BasketAccept = lazy(() =>
  import('./pages/BasketAccept').then((m) => ({ default: m.BasketAccept })),
);
const Desk = lazy(() => import('./pages/Desk').then((m) => ({ default: m.Desk })));
const Vault = lazy(() => import('./pages/Vault').then((m) => ({ default: m.Vault })));
const RecoverAccount = lazy(() =>
  import('./pages/RecoverAccount').then((m) => ({ default: m.RecoverAccount })),
);
const Protection = lazy(() =>
  import('./pages/Protection').then((m) => ({ default: m.Protection })),
);
const Activity = lazy(() =>
  import('./pages/Activity').then((m) => ({ default: m.Activity })),
);
const Statement = lazy(() =>
  import('./pages/Statement').then((m) => ({ default: m.Statement })),
);
const Vpfi = lazy(() => import('./pages/Vpfi').then((m) => ({ default: m.Vpfi })));
const Settings = lazy(() =>
  import('./pages/Settings').then((m) => ({ default: m.Settings })),
);
const PositionLookup = lazy(() =>
  import('./pages/PositionLookup').then((m) => ({ default: m.PositionLookup })),
);
const Faucet = lazy(() =>
  import('./pages/Faucet').then((m) => ({ default: m.Faucet })),
);
const DataRights = lazy(() =>
  import('./pages/DataRights').then((m) => ({ default: m.DataRights })),
);
const RiskAccess = lazy(() =>
  import('./pages/RiskAccess').then((m) => ({ default: m.RiskAccess })),
);
const Recover = lazy(() =>
  import('./pages/Recover').then((m) => ({ default: m.Recover })),
);
const Help = lazy(() => import('./pages/Help').then((m) => ({ default: m.Help })));
// #4431 — only the chain-only copy routes here; the hosted app links the marketing site.
const Terms = lazy(() => import('./pages/Terms').then((m) => ({ default: m.Terms })));
const LegacyNftPathRedirect = lazy(() =>
  import('./pages/PositionLookup').then((m) => ({ default: m.LegacyNftPathRedirect })),
);
const LegacyNftRedirect = lazy(() =>
  import('./pages/PositionLookup').then((m) => ({ default: m.LegacyNftRedirect })),
);
// #1959 — the two surfaces the #1854 cutover did not port. Until these
// existed, `defi.vaipakam.com` could not be retired: the marketing site
// links to both, and pointing those links here would have landed
// visitors on the in-shell NotFound below.
const Analytics = lazy(() =>
  import('./pages/Analytics').then((m) => ({ default: m.Analytics })),
);
const ProtocolConsole = lazy(() =>
  import('./pages/ProtocolConsole').then((m) => ({ default: m.ProtocolConsole })),
);
const NotFound = lazy(() =>
  import('./pages/NotFound').then((m) => ({ default: m.NotFound })),
);
const LegacyOfferRedirect = lazy(() =>
  import('./pages/LegacyRoutes').then((m) => ({ default: m.LegacyOfferRedirect })),
);
const RetiredAutoLend = lazy(() =>
  import('./pages/LegacyRoutes').then((m) => ({ default: m.RetiredAutoLend })),
);

/** `/vpfi-vault` → `/vpfi`, carrying the fragment across.
 *
 *  A bare `<Navigate to="/vpfi">` drops the hash, so the legacy deep
 *  link `/vpfi-vault#step-2` landed at the top of the page — silently
 *  losing the very anchor the bookmark existed for. And the old
 *  fragment name does not survive the rename: the deposit section is
 *  `#deposit` here, so `#step-2` has to be TRANSLATED, not merely
 *  preserved. Unknown fragments pass through unchanged rather than
 *  being dropped; a hash this map has not heard of is more likely a
 *  section that still exists than one that does not.
 */
function LegacyVpfiVaultRedirect() {
  const { hash } = useLocation();
  const mapped = hash === '#step-2' ? '#deposit' : hash;
  return <Navigate to={`/vpfi${mapped}`} replace />;
}

/** Legacy `/<locale>/...` bookmarks from the retired deployment.
 *
 *  The old app mounted its whole `pageRoutes()` tree TWICE — once
 *  unprefixed and once under `:locale` — so `/es/analytics`,
 *  `/de/protocol-console` and `/ja/vpfi-vault#step-2` are all real
 *  bookmarks somebody holds. This app has no locale segment (language
 *  is a user setting, not a URL), so a path-preserving redirect from
 *  the old host would land every one of them on NotFound.
 *
 *  It strips the locale and RE-ENTERS the router at the unprefixed
 *  path, deliberately rather than mapping the renames itself. The
 *  alias routes above already know that `/nft-verifier` is `/lookup` and
 *  that `#step-2` is `#deposit`; duplicating that table here would
 *  give the two copies somewhere to drift apart, and the localized
 *  half would be the copy nobody notices is wrong. Two client-side
 *  `replace` hops, no history entry either time.
 *
 *  An unknown first segment falls through to NotFound — the same
 *  answer the catch-all would have given, so this cannot swallow a
 *  genuine 404 and report it as a redirect.
 */
function LegacyLocaleRedirect() {
  const params = useParams();
  const { search, hash } = useLocation();
  const locale = (params.locale ?? '').toLowerCase();
  const known = (SUPPORTED_LOCALES as readonly string[]).includes(locale);

  // Apply the language the bookmark encoded. The retired app's
  // `LocaleResolver` did exactly this (`i18n.changeLanguage(target)`
  // from the `:locale` param), so `/en/analytics` rendered English
  // whatever the visitor's stored preference was. Stripping the
  // segment without applying it would silently answer a bookmark in a
  // language it did not ask for.
  //
  // WORTH KNOWING, because it differs in consequence from the app this
  // is inherited from: `changeLanguage` PERSISTS — localStorage plus
  // the `.vaipakam.com` cookie the picker uses — so following one old
  // link changes the visitor's language for this app and the marketing
  // site until they change it back. That was harmless when every URL
  // carried a locale and the URL was the authority; here language is a
  // stored setting and the URL never mentions it. Matching the old
  // behaviour is the conservative reading of "keep bookmarks working",
  // The narrower alternative — apply the prefix only when no explicit
  // preference is stored — is a PRODUCT call and is flagged for the
  // owner on that basis alone. Not on cost: `createI18n` already
  // computes exactly the needed fact as `hadExplicitPref`, at the only
  // moment it can be computed (its own docstring explains why —
  // i18next's `caches: ['localStorage']` writes the navigator-detected
  // language during init, so before that is the only point where a
  // user's choice and a detection cache are distinguishable). It is a
  // module-local const consumed for cookie-write suppression and never
  // surfaced, so the narrow option costs surfacing it plus a condition
  // here. An earlier version of this comment implied the export was
  // the obstacle; it is not, and saying so kept a decidable question
  // looking expensive.
  //
  // In an effect, not during render: this is a side effect, and i18n is
  // a module singleton so it survives this component unmounting as the
  // redirect commits.
  useEffect(() => {
    if (known && i18n.resolvedLanguage !== locale) {
      void i18n.changeLanguage(locale);
    }
  }, [known, locale]);

  if (!known) return <NotFound />;
  const rest = params['*'] ?? '';
  return <Navigate to={`/${rest}${search}${hash}`} replace />;
}

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route path="/" element={<Home />} />
        <Route path="/borrow" element={<Borrow />} />
        <Route path="/lend" element={<Lend />} />
        <Route path="/rent" element={<Rent />} />
        <Route path="/positions" element={<Positions />} />
        <Route path="/positions/:loanId" element={<PositionDetails />} />
        <Route path="/claims" element={<Claims />} />
        <Route path="/offers" element={<Offers />} />
        <Route path="/basket-accept" element={<BasketAccept />} />
        <Route path="/marketplace" element={<Marketplace />} />
        <Route path="/desk" element={<Desk />} />
        <Route path="/vault" element={<Vault />} />
        <Route path="/vault/protection" element={<Protection />} />
        <Route path="/vault/recover-account" element={<RecoverAccount />} />
        <Route path="/activity" element={<Activity />} />
        <Route path="/statement" element={<Statement />} />
        <Route path="/vpfi" element={<Vpfi />} />
        {/* #4358 — the public, read-only position lookup: no wallet needed.
            `/lookup` is the paste box (indexable, so it sits outside the
            noindexed `/positions` section); a wallet's positions on every
            network and one token's full check sit under `/positions`,
            where their static segments rank above `/positions/:loanId`. */}
        <Route path="/lookup" element={<PositionLookup />} />
        <Route path="/positions/wallet/:address" element={<PositionLookup />} />
        <Route path="/positions/token/:chainId/:tokenId" element={<PositionLookup />} />
        {/* The lookup's old `/nft` paths. `/nft/<id>` from before networks
            were named goes to the network reads target. */}
        <Route path="/nft" element={<Navigate to="/lookup" replace />} />
        <Route path="/nft/wallet/:address" element={<LegacyNftPathRedirect />} />
        <Route path="/nft/:chainId/:tokenId" element={<LegacyNftPathRedirect />} />
        <Route path="/nft/:tokenId" element={<LegacyNftRedirect />} />
        <Route path="/settings" element={<Settings />} />
        <Route path="/risk-access" element={<RiskAccess />} />
        {/* T-054 — deliberately UNLISTED (Help explainer deep link
            only); see the page header for why discoverability is
            gated. */}
        <Route path="/recover" element={<Recover />} />
        <Route path="/faucet" element={<Faucet />} />
        <Route path="/help" element={<Help />} />
        {/* #4431 ruling C — the copy's own Terms page, with the text it
            carries and the fingerprint the chain records. */}
        {__CHAIN_ONLY__ ? <Route path="/terms" element={<Terms />} /> : null}
        {__CHAIN_ONLY__ ? <Route path="/terms/:version" element={<Terms />} /> : null}
        {/* #1960 — the connected app's own data-rights controls. The
            marketing site's page cannot reach this origin's storage,
            so this is a separate page, not a link to that one. */}
        <Route path="/data-rights" element={<DataRights />} />

        {/* #1959 — both are PUBLIC and wallet-free by design. They are
            the marketing site's deep-link targets, so a visitor arriving
            cold must get the real page, not a connect wall. */}
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/protocol-console" element={<ProtocolConsole />} />
        {/* The prose reference lives on the marketing apex so it indexes
            with the other public explainers; this app owns only the live
            values. Sending `/protocol-console/docs` there keeps the old
            defi URL working instead of 404ing. */}
        <Route
          path="/protocol-console/docs"
          element={<ExternalRedirect url="https://vaipakam.com/protocol-console/docs" />}
        />

        {/* Aliases people will guess or carry over from apps/defi. */}
        <Route path="/earn" element={<Navigate to="/lend" replace />} />
        <Route path="/loans" element={<Navigate to="/positions" replace />} />
        <Route path="/loans/:loanId" element={<AliasLoanRedirect />} />
        {/* The agent Worker's alert deep links use the /loans/N shape
            (the alias above); older alert messages carried the
            pre-flattening /app/loans/N shape — accept that too so a
            stale alert link still lands on the loan, not NotFound. */}
        <Route path="/app/loans/:loanId" element={<AliasLoanRedirect />} />
        {/* The retired app at defi.vaipakam.com mounted its pages under
            `/app`, and the agent's Telegram frames linked `/app` itself.
            Once that host redirects here path for path, those links land
            on `/app/...`: strip the prefix and re-enter the router, so
            the alias table above stays the one place renames live. */}
        <Route path="/app" element={<LegacyAppPrefixRedirect />} />
        <Route path="/app/*" element={<LegacyAppPrefixRedirect />} />
        <Route path="/dashboard" element={<Navigate to="/positions" replace />} />
        <Route path="/manage" element={<Navigate to="/positions" replace />} />
        <Route path="/claim" element={<Navigate to="/claims" replace />} />
        <Route path="/claim-center" element={<Navigate to="/claims" replace />} />
        <Route path="/offer-book" element={<Navigate to="/offers" replace />} />
        <Route path="/trade" element={<Navigate to="/desk" replace />} />
        <Route path="/terminal" element={<Navigate to="/desk" replace />} />
        <Route path="/vpfi-vault" element={<LegacyVpfiVaultRedirect />} />
        <Route path="/nft-rental" element={<Navigate to="/rent" replace />} />
        {/* The verifier's legacy path. Its absence would have sent every
            existing `/nft-verifier` bookmark to NotFound the moment the
            old host started redirecting here — which is the one thing
            the deployment runbook promises retiring the host will not
            do. */}
        <Route path="/nft-verifier" element={<Navigate to="/lookup" replace />} />
        {/* The pre-rename console paths. The retired router kept both
            for stale bookmarks; dropping them here would have 404'd
            every one the moment the old host started redirecting. The
            docs half goes to the marketing apex, exactly as
            `/protocol-console/docs` above does — same destination,
            because it is the same document. */}
        <Route path="/admin" element={<Navigate to="/protocol-console" replace />} />
        <Route
          path="/admin/docs"
          element={<ExternalRedirect url="https://vaipakam.com/protocol-console/docs" />}
        />
        <Route path="/vault-assets" element={<Navigate to="/vault" replace />} />
        <Route path="/history" element={<Navigate to="/activity" replace />} />
        {/* #2076 — the rest of the retired router, enumerated rather than
            fixed one reported path at a time. The mappings and the
            reasons are in `lib/legacyRoutes.ts`; `/buy-vpfi` is left to
            NotFound on purpose (#687-A removed the purchase surface). */}
        <Route path="/loans/:loanId/:subpage" element={<LegacyLoanSubpageRedirect />} />
        <Route path="/offers/:offerId" element={<LegacyOfferRedirect />} />
        <Route path="/create-offer" element={<LegacyCreateOfferRedirect />} />
        <Route path="/auto-lend" element={<RetiredAutoLend />} />
        {Object.entries(LEGACY_SETTINGS_ANCHORS).map(([path, anchor]) => (
          <Route
            key={path}
            path={`/${path}`}
            element={<Navigate to={`/settings#${anchor}`} replace />}
          />
        ))}

        {/* Locale-prefixed bookmarks from the retired deployment. Must
            sit immediately before the catch-all: a first segment that
            is not a known locale is a genuine 404 and falls through to
            it. */}
        <Route path=":locale/*" element={<LegacyLocaleRedirect />} />

        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

/** `/app` and `/app/<rest>` from the retired host → `/<rest>`, keeping the
 *  query and the hash. Re-entering the router (rather than mapping each
 *  old page here) reuses the aliases above, so `/app/nft-verifier` reaches
 *  `/lookup` through the same line `/nft-verifier` does. */
function LegacyAppPrefixRedirect() {
  const params = useParams();
  const { search, hash } = useLocation();
  const rest = params['*'] ?? '';
  return <Navigate to={`/${rest}${search}${hash}`} replace />;
}

function AliasLoanRedirect() {
  const { loanId } = useParams();
  return <Navigate to={`/positions/${loanId}`} replace />;
}

/** `/loans/:loanId/<subpage>` → the position, at the card that replaced the
 *  sub-page (#2076). */
function LegacyLoanSubpageRedirect() {
  const { loanId = '', subpage } = useParams();
  return <Navigate to={legacyLoanTarget(loanId, subpage)} replace />;
}

/** `/create-offer?…` → the lend or borrow form, the position it came from,
 *  or Home (#2076; see `legacyCreateOfferTarget`). */
function LegacyCreateOfferRedirect() {
  const { search } = useLocation();
  return <Navigate to={legacyCreateOfferTarget(search)} replace />;
}

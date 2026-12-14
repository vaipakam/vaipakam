/**
 * The single route × locale registry every www SEO script consumes
 * (generate-sitemap.mjs, prerender.mjs) — extracted so the sitemap
 * and the prerendered page set cannot drift apart.
 *
 * Locale list: must match `TRANSLATED_LOCALES` in
 * `apps/www/src/i18n/glossary.ts`. Listing a placeholder locale here
 * would advertise (and snapshot) non-existent translated pages —
 * a self-inflicted ranking penalty. The list is duplicated here
 * (rather than imported) because these scripts run as plain Node
 * `.mjs` and the TS source isn't transpiled at generation time.
 *
 * Route list: must match the marketing routes in
 * `apps/www/src/App.tsx`. Adding a new marketing route is "edit two
 * files" by design — an in-app route that shouldn't be indexed just
 * doesn't get added here, and the absence is the indexing decision.
 * Order: likely-importance for the crawler's first-pass scan
 * (landing → vpfi → docs → legal).
 */

import { existsSync, readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readViteEnv } from './viteEnv.mjs';
import { GUIDE_CONTENT_ROOT } from '@vaipakam/user-guide/paths';
import BODY_SOURCES from '../src/content/bodySources.json' with { type: 'json' };

const CONTENT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'content');

/** The folder a body pattern resolves against: the user guides live in the
 *  shared guide package (#4518), every other body under `src/content/`. */
const contentRootFor = (pattern) => (pattern.startsWith('userguide/') ? GUIDE_CONTENT_ROOT : CONTENT_DIR);

export const LOCALES = [
  'en',
  'es',
  'fr',
  'de',
  'ja',
  'zh',
  'hi',
  'ar',
  'ta',
  'ko',
];

/** The Protocol Console reference docs are public-transparency
 *  content meant to index alongside the other explainer pages (see
 *  src/lib/protocolConsoleVisibility.ts), but the page is env-gated:
 *  `VITE_ADMIN_DASHBOARD_PUBLIC=false` hides it (industrial fork /
 *  pre-launch deploys). The SEO registry honours the SAME flag with
 *  the SAME default-true semantics, so a hidden page is never
 *  advertised in the sitemap or prerendered.
 *
 *  The app reads the flag via `import.meta.env`, which Vite populates
 *  from `.env*` files — a plain Node script sees none of those, so a
 *  process.env-only read would silently default a `.env.production`-
 *  hidden console back to public (Codex #1309 r2 P2). Read the same
 *  files here, in Vite's production precedence (later wins), with a
 *  real process.env value overriding all files. */

const PROTOCOL_CONSOLE_PUBLIC =
  (readViteEnv('VITE_ADMIN_DASHBOARD_PUBLIC') ?? '').toLowerCase() !==
  'false';

export const ROUTES = [
  '/',
  '/vpfi',
  '/help/overview',
  '/help/basic',
  '/help/advanced',
  '/help/technical',
  '/help/search',
  '/for-projects',
  '/discord',
  '/terms',
  '/privacy',
  '/support',
  '/incidents',
  '/data-rights',
  // The console runbook is env-gated (above). Its body is English today
  // (`AdminConfigurableKnobsAndSwitches.en.md`, auditor-facing copy), and
  // it goes through the same loops as every other route: `indexedLocales`
  // reads its body-source pattern, so it is advertised in English alone
  // until a translated file exists, and then the translation is advertised
  // and snapshotted like any other (#1314, Codex #3036 r3). There is no
  // separate English-only route list for it to be stranded in.
  ...(PROTOCOL_CONSOLE_PUBLIC ? ['/protocol-console/docs'] : []),
];

/** Routes that are rendered and prerendered for visitors but never
 *  indexed (#4397): the page declares `noindex,follow`, so it is left out
 *  of the sitemap, and the prerender checks every snapshot of it carries
 *  that directive. A search-results page is not a page a search engine
 *  should list. */
export const NOINDEX_ROUTES = ['/help/search'];

/** Compose a localised URL — English at the unprefixed root, every
 *  other locale gets a `/<locale>/` prefix. Mirrors the
 *  `withLocalePrefix` helper in src/components/LocaleResolver.tsx. */
export function localizedPath(route, locale) {
  if (locale === 'en') return route;
  if (route === '/') return `/${locale}`;
  return `/${locale}${route}`;
}

/**
 * The locales whose copy of `route` is INDEXED (#1314, owner decision
 * 2026-10-28) — the build-time reader of `src/content/bodySources.json`,
 * the same declaration `src/lib/indexedLocales.ts` reads at runtime:
 *
 *   - a pattern: a locale is indexed when its body file exists;
 *   - `null`: English alone — the body is English by design (the legal
 *     texts), or the page is too thin for its copies to be worth indexing
 *     (`/discord`, #4397): its copies canonicalise to the English page;
 *   - no entry: the body is the catalogue, so every translated locale.
 *
 * Every locale still gets a prerendered copy, for visitors; a copy that
 * is not indexed canonicalises to English and is left out of hreflang and
 * the sitemap. The prerender pass checks each snapshot's canonical and
 * hreflang against this answer, so the two readers cannot disagree on a
 * deployed page.
 */
export function indexedLocales(route) {
  if (!Object.hasOwn(BODY_SOURCES, route)) return LOCALES;
  const pattern = BODY_SOURCES[route];
  if (pattern === null) return ['en'];
  return LOCALES.filter((locale) =>
    existsSync(resolve(contentRootFor(pattern), pattern.replace('{locale}', locale))),
  );
}

/** Whether `route`'s body is a per-locale FILE (a pattern entry in
 *  `bodySources.json`). The prerender checks such a page's rendered body
 *  language, not only its head (Codex #3036 r1). */
export function hasBodyFile(route) {
  return typeof BODY_SOURCES[route] === 'string';
}

import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Per-page SEO metadata hook.
 *
 * Sets three things on `document.head` for the duration of the page
 * mount, and tears them down (canonical only) on unmount:
 *
 *   1. `document.title`             — search-result heading
 *   2. `<meta name="description">`  — search-result snippet (~155 chars)
 *   3. `<link rel="canonical">`     — disambiguates URL variants for
 *                                     crawlers (trailing slash, query
 *                                     strings, etc.). Self-referential
 *                                     for a copy whose body is in its
 *                                     own language (`/es/help/basic`
 *                                     canonicals to itself); a copy
 *                                     whose body fell back to English
 *                                     canonicals to the English page
 *                                     (#1314, `indexedLocales`).
 *   4. `<link rel="alternate" hreflang>` — one per INDEXED copy plus
 *                                     an `x-default`, so the page group
 *                                     names only copies whose body is
 *                                     translated. Torn down on unmount.
 *
 * Canonical, robots and hreflang are one decision — whether and where
 * this copy is indexed — so they are made here together, from the same
 * inputs, rather than by a separate always-mounted component that
 * could not see what the page renders.
 *
 * Why direct DOM manipulation rather than React Helmet: zero deps,
 * SSR-safe-by-default (the `useEffect` doesn't run during SSR), and
 * the same shape as `useJsonLd` — keeping the SEO machinery one-shape.
 *
 * Canonical origin is HARDCODED to the apex (`https://vaipakam.com`),
 * not `window.location.origin`. The `vaipakam-www` Worker also
 * accepts requests on `www.vaipakam.com` (which 301s to apex via a
 * Cloudflare Bulk Redirect rule), so a visitor who hits the www host
 * before the redirect fires would otherwise emit a www-rooted
 * canonical — splitting Google's ranking between two hostnames
 * serving identical content. Forcing the canonical to apex collapses
 * any accidental hostname variant into one indexable URL group.
 *
 * Usage:
 *
 *     usePageMeta({
 *       titleKey: 'pageMeta.whitepaper.title',
 *       descriptionKey: 'pageMeta.whitepaper.description',
 *     });
 *
 * Both keys resolve through i18next, so each locale renders its
 * own translated title/description. Missing keys fall through to
 * English via the existing `fallbackLng: 'en'` chain — adding a
 * new page is "set both keys in en.json now, fill other locales
 * incrementally."
 */
import { useTranslation } from 'react-i18next';
import {
  localeOfPath,
  stripLocalePrefix,
  withLocalePrefix,
} from '../components/LocaleResolver';
import { indexedLocales } from './indexedLocales';

/** The canonical hostname every page on this site declares. Apex,
 *  not www; see file header comment for the duplicate-content
 *  rationale. Hardcoded — a build-time env-var override is not
 *  meaningful here because the canonical is what crawlers index,
 *  and that has to be the production hostname even on staging
 *  builds (otherwise staging URLs leak into Google's index). */
const CANONICAL_ORIGIN = 'https://vaipakam.com';

/** Social-share image served from public/ — absolute URL because
 *  scrapers don't resolve relative og:image paths reliably. */
const OG_IMAGE = `${CANONICAL_ORIGIN}/banner.png`;

interface UsePageMetaInput {
  /** i18n key for the page title. Resolved via `t()` so each locale
   *  renders its own translated string. */
  titleKey: string;
  /** i18n key for the page description. Same resolution. */
  descriptionKey: string;
  /** The page's own `import.meta.glob` of its body directory, for a
   *  page whose body is a per-locale file (`src/content/
   *  bodySources.json` names which). It is what tells this hook which
   *  language copies exist, so a copy whose file is missing is not
   *  indexed and canonicalises to English (#1314). Pages whose body is
   *  their catalogue strings, or English by design, pass nothing. */
  bodyFiles?: Readonly<Record<string, unknown>>;
  /** Emit `<meta name="robots" content="noindex">` for the page
   *  mount (#1998 / #2010 r1): version-pinned Terms archives
   *  duplicate `/terms`'s content, and absence from the sitemap
   *  alone does not stop a crawler that follows on-page links from
   *  indexing a self-canonicalizing duplicate. Torn down on unmount
   *  (like the canonical, unlike title/description) — a leaked
   *  noindex on the NEXT page would silently de-index it. */
  robots?: 'noindex' | 'noindex,follow';
}

/** Open Graph + Twitter Card tags maintained alongside the basics.
 *  Derived from the SAME title/description/canonical, so pages never
 *  drift between what Google shows and what a Discord/X/Telegram
 *  unfurl shows. `property` vs `name` matters: OG readers look up
 *  `meta[property=...]`, Twitter looks up `meta[name=...]`. */
const OG_TAGS = (
  title: string,
  description: string,
  url: string,
  locale: string,
): Array<{ attr: 'property' | 'name'; key: string; content: string }> => [
  { attr: 'property', key: 'og:type', content: 'website' },
  { attr: 'property', key: 'og:site_name', content: 'Vaipakam' },
  { attr: 'property', key: 'og:title', content: title },
  { attr: 'property', key: 'og:description', content: description },
  { attr: 'property', key: 'og:url', content: url },
  { attr: 'property', key: 'og:image', content: OG_IMAGE },
  { attr: 'property', key: 'og:locale', content: locale },
  { attr: 'name', key: 'twitter:card', content: 'summary_large_image' },
  { attr: 'name', key: 'twitter:title', content: title },
  { attr: 'name', key: 'twitter:description', content: description },
  { attr: 'name', key: 'twitter:image', content: OG_IMAGE },
];

export function usePageMeta({
  titleKey,
  descriptionKey,
  bodyFiles,
  robots,
}: UsePageMetaInput) {
  const { t, i18n } = useTranslation();
  const location = useLocation();

  // Re-resolve labels on every language change so a click on the
  // LanguagePicker mid-page rewrites <title> and <meta description>
  // in lockstep. `i18n.language` is part of the dep array so the
  // effect re-runs after `i18n.changeLanguage()` fires.
  useEffect(() => {
    if (typeof document === 'undefined') return;

    const title = t(titleKey);
    const description = t(descriptionKey);

    // <title>
    document.title = title;

    // <meta name="description">. Reuse an existing tag if Vite or
    // a previous mount already wrote one; otherwise create.
    let descTag = document.querySelector(
      'meta[name="description"]',
    ) as HTMLMetaElement | null;
    if (!descTag) {
      descTag = document.createElement('meta');
      descTag.name = 'description';
      document.head.appendChild(descTag);
    }
    descTag.content = description;

    // <link rel="canonical"> — pinned to the apex hostname regardless
    // of which host actually served the request. See the file header
    // comment for the duplicate-content rationale. Strip trailing
    // slashes so `/whitepaper` and `/whitepaper/` both resolve to a
    // single canonical. Query strings are dropped from the canonical
    // because none of the marketing routes have canonical query
    // parameters; if a future route does, it can override via a
    // route-specific `usePageMeta` extension.
    // The copy's locale is the URL's, not the UI's: the prerender and
    // crawlers address copies by URL, and the index decision must be the
    // same however the visitor's language was detected.
    const route = stripLocalePrefix(location.pathname).replace(/\/+$/, '') || '/';
    const indexed = indexedLocales(route, bodyFiles);
    const thisCopyIndexed = (indexed as readonly string[]).includes(
      localeOfPath(location.pathname),
    );
    const path = thisCopyIndexed
      ? location.pathname.replace(/\/+$/, '') || '/'
      : route;
    const canonicalHref = `${CANONICAL_ORIGIN}${path}`;

    let canonicalTag = document.querySelector(
      'link[rel="canonical"][data-page-meta="1"]',
    ) as HTMLLinkElement | null;
    if (!canonicalTag) {
      canonicalTag = document.createElement('link');
      canonicalTag.rel = 'canonical';
      canonicalTag.dataset.pageMeta = '1';
      document.head.appendChild(canonicalTag);
    }
    canonicalTag.href = canonicalHref;

    // OG + Twitter tags — one upsert per tag, keyed by property/name.
    // BCP-47-ish og:locale from the active language (coarse two-letter
    // codes are accepted by every major scraper).
    for (const tag of OG_TAGS(title, description, canonicalHref, i18n.language)) {
      let el = document.querySelector(
        `meta[${tag.attr}="${tag.key}"]`,
      ) as HTMLMetaElement | null;
      if (!el) {
        el = document.createElement('meta');
        el.setAttribute(tag.attr, tag.key);
        document.head.appendChild(el);
      }
      el.content = tag.content;
    }

    // <meta name="robots"> — only when the page asks for it, and
    // marked so the teardown below removes exactly what this hook
    // wrote. Upserted (not blindly appended) so a fast route change
    // between two noindex pages keeps one tag.
    let robotsTag = document.querySelector(
      'meta[name="robots"][data-page-meta="1"]',
    ) as HTMLMetaElement | null;
    if (robots) {
      if (!robotsTag) {
        robotsTag = document.createElement('meta');
        robotsTag.name = 'robots';
        robotsTag.dataset.pageMeta = '1';
        document.head.appendChild(robotsTag);
      }
      robotsTag.content = robots;
    } else if (robotsTag && robotsTag.parentNode) {
      // This mount does not want a directive; remove a predecessor's
      // leftover rather than letting it de-index this page.
      robotsTag.parentNode.removeChild(robotsTag);
      robotsTag = null;
    }

    // hreflang — only on an indexed copy of a page that HAS more than
    // one indexed copy. A noindexed page advertises no alternates (that
    // would advertise pages it tells crawlers not to index, #2010 r6);
    // a copy that canonicalises elsewhere leaves the group to the page
    // it names; and a page indexed in English alone has no group.
    document.head
      .querySelectorAll('link[rel="alternate"][data-page-meta="1"]')
      .forEach((el) => el.remove());
    const alternates: HTMLLinkElement[] = [];
    if (!robots && thisCopyIndexed && indexed.length > 1) {
      const add = (hreflang: string, href: string) => {
        const link = document.createElement('link');
        link.rel = 'alternate';
        link.hreflang = hreflang;
        link.href = href;
        link.dataset.pageMeta = '1';
        document.head.appendChild(link);
        alternates.push(link);
      };
      for (const locale of indexed) {
        add(locale, `${CANONICAL_ORIGIN}${withLocalePrefix(route, locale)}`);
      }
      add('x-default', `${CANONICAL_ORIGIN}${route}`);
    }

    return () => {
      // Tear down ONLY the canonical on unmount — leaving the title
      // and description in place avoids a flash of empty/old values
      // during the next page's mount. The next page's `usePageMeta`
      // overwrites both. The canonical IS torn down because every
      // page has its own absolute URL — leaving the previous one
      // mounted while a new page paints would briefly tell crawlers
      // the wrong canonical. The robots directive is torn down for
      // the same reason, in the failure-costlier direction: a leaked
      // noindex would silently de-index whatever page mounts next.
      if (canonicalTag && canonicalTag.parentNode) {
        canonicalTag.parentNode.removeChild(canonicalTag);
      }
      if (robotsTag && robotsTag.parentNode) {
        robotsTag.parentNode.removeChild(robotsTag);
      }
      for (const link of alternates) link.remove();
    };
  }, [t, titleKey, descriptionKey, bodyFiles, robots, location.pathname, i18n.language]);
}

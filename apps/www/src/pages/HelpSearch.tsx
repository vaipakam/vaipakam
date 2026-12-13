/**
 * /help/search — documentation search results.
 *
 * Reads the query from `?q=` and renders hits from the client-side
 * index built in {@link docSearch}. Hits are grouped by doc kind
 * (Overview, User Guide Basic / Advanced, Whitepaper) so the user can
 * scan by source. Each hit links to the section anchor — same anchor
 * the in-page TOC uses, so a click lands on the exact heading.
 *
 * Below the results, a "Search the web ↗" link opens a Google
 * site-search for vaipakam.com. That's the hybrid escape hatch — the
 * primary path is the in-app index (instant, anchor-aware), but users
 * who want web-style search across the live site get one click to it
 * without any embed cost.
 *
 * Analytics (#4389): with the visitor's consent, a search is reported as
 * its cleaned term and whether it found anything (`trackHelpSearch`).
 */

import { useMemo, useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useProtocolConfig } from '../hooks/useProtocolConfig';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ExternalLink } from 'lucide-react';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { HelpTabs } from '../components/HelpTabs';
import {
  searchDocs,
  googleSiteSearchUrl,
  type DocKind,
  type SearchHit,
} from '../lib/docSearch';
import { usePageMeta } from '../lib/usePageMeta';
import { trackHelpSearch } from '../lib/analytics';
import './UserGuide.css';
import { useActiveLocale } from '../i18n/useActiveLocale';

const DOC_KIND_ORDER: DocKind[] = [
  'overview',
  'userguide-basic',
  'userguide-advanced',
  'whitepaper',
];

export default function HelpSearch() {
  const { t, i18n } = useTranslation();
  usePageMeta({
    titleKey: 'pageMeta.helpSearch.title',
    descriptionKey: 'pageMeta.helpSearch.description',
    // #4397: a results page is not a page to index. Kept out of the
    // sitemap too (seo-routes.mjs NOINDEX_ROUTES); its links are followed.
    robots: 'noindex,follow',
  });
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const inputRef = useRef<HTMLInputElement>(null);

  const query = params.get('q') ?? '';
  const lang = useActiveLocale();
  // #1664 item 2 — the index embeds resolved `{liveValue:...}` figures,
  // so it must be rebuilt when the snapshot settles. `config` in the
  // dependency list is what makes results re-derive rather than staying
  // on the bundled defaults the first search happened to see.
  const { config } = useProtocolConfig();

  const hits = useMemo(
    () => (query.length >= 2 ? searchDocs(query, lang, t, config) : []),
    [query, lang, t, config],
  );

  const grouped = useMemo(() => {
    const m = new Map<DocKind, SearchHit[]>();
    for (const h of hits) {
      const arr = m.get(h.docKind) ?? [];
      arr.push(h);
      m.set(h.docKind, arr);
    }
    return m;
  }, [hits]);

  // Report the search to analytics (#4389): only when the visitor turned
  // Analytics on, only a term of 2 or more characters, and only after
  // `cleanSearchTerm` has removed anything that could identify someone.
  const hasResults = hits.length > 0;
  useEffect(() => {
    trackHelpSearch(query, hasResults);
  }, [query, hasResults]);

  // Auto-focus the in-page search input when the page loads, so the
  // user can refine their query immediately without reaching for the
  // top-strip search box.
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const q = String(data.get('q') ?? '').trim();
    if (q) setParams({ q });
  };

  const isNonEnglishWhitepaperNote = lang !== 'en' && grouped.has('whitepaper');

  return (
    <div className="user-guide-page">
      <Navbar />
      <main className="user-guide-main">
        <div className="user-guide-layout user-guide-layout-wide">
          <article
            className="user-guide-content"
            style={{ maxWidth: 880, margin: '0 auto' }}
          >
            <HelpTabs />

            <h1 style={{ marginTop: 24 }}>{t('helpSearch.heading')}</h1>

            {/* A fixed `action` (#4389): Google Analytics' form events
             *  report the form's destination, and without one it is the
             *  current address, which on this page carries the last search
             *  in `?q=`. The submit is handled in script either way. */}
            <form
              id="help-search"
              action="/help/search"
              onSubmit={handleSubmit}
              style={{ display: 'flex', gap: 8, margin: '16px 0' }}
            >
              <input
                ref={inputRef}
                type="search"
                name="q"
                defaultValue={query}
                className="form-input"
                placeholder={t('helpSearch.placeholder')}
                aria-label={t('helpSearch.placeholder')}
                style={{ flex: 1 }}
              />
              <button type="submit" className="btn btn-primary">
                {t('helpSearch.submit')}
              </button>
            </form>

            {query.length === 0 && (
              <p style={{ opacity: 0.75 }}>{t('helpSearch.emptyHint')}</p>
            )}

            {query.length > 0 && query.length < 2 && (
              <p style={{ opacity: 0.75 }}>{t('helpSearch.tooShort')}</p>
            )}

            {query.length >= 2 && hits.length === 0 && (
              <p style={{ opacity: 0.75 }}>
                {t('helpSearch.noResults', { query })}
              </p>
            )}

            {hits.length > 0 && (
              <p style={{ opacity: 0.75 }}>
                {t('helpSearch.resultCount', { count: hits.length, query })}
              </p>
            )}

            {DOC_KIND_ORDER.map((dk) => {
              const list = grouped.get(dk);
              if (!list || list.length === 0) return null;
              return (
                <section key={dk} style={{ marginTop: 24 }}>
                  <h2>{list[0].docKindLabel}</h2>
                  <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                    {list.map((hit) => (
                      <li
                        key={`${dk}:${hit.anchor}:${hit.title}`}
                        style={{
                          padding: '12px 0',
                          borderBottom: '1px solid var(--border)',
                        }}
                      >
                        <Link
                          to={hit.href}
                          state={{ fromSearch: location.pathname + location.search }}
                          style={{
                            display: 'block',
                            color: 'var(--text-primary)',
                            textDecoration: 'none',
                          }}
                        >
                          <strong style={{ color: 'var(--brand)' }}>
                            {hit.title}
                          </strong>
                          <p
                            style={{
                              margin: '4px 0 0',
                              opacity: 0.85,
                              fontSize: '0.92rem',
                            }}
                          >
                            {renderSnippet(hit.snippet)}
                          </p>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}

            {isNonEnglishWhitepaperNote && (
              <p style={{ marginTop: 16, opacity: 0.7, fontSize: '0.85rem' }}>
                {t('helpSearch.whitepaperEnglishOnly')}
              </p>
            )}

            {query.length >= 2 && (
              <p style={{ marginTop: 32, opacity: 0.85 }}>
                {/* A button, not a link (#4389): Google Analytics records
                 *  the address of every outside link clicked, and this one
                 *  carries the raw search text. Opening it from script keeps
                 *  the typed words out of analytics. */}
                <button
                  type="button"
                  onClick={() =>
                    window.open(googleSiteSearchUrl(query), '_blank', 'noopener,noreferrer')
                  }
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    color: 'var(--brand)',
                    background: 'none',
                    border: 'none',
                    padding: 0,
                    font: 'inherit',
                    cursor: 'pointer',
                    textDecoration: 'underline',
                  }}
                >
                  {t('helpSearch.searchTheWeb', { query })}
                  <ExternalLink size={13} />
                </button>
              </p>
            )}
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}

/**
 * Render the structured `{ prefix, match, suffix }` snippet built by
 * docSearch into a JSX tree, wrapping the match in `<mark>`. Returning
 * a structured triple from the indexer (instead of a sentinel-laced
 * string) keeps the snippet output regex-free at render time.
 */
function renderSnippet(snippet: { prefix: string; match: string; suffix: string }): ReactNode {
  return (
    <>
      {snippet.prefix}
      {snippet.match && <mark>{snippet.match}</mark>}
      {snippet.suffix}
    </>
  );
}

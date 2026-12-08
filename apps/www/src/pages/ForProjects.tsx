/**
 * /for-projects — the "For projects" guide (#3884, ProjectKitDesign
 * section 3), for teams behind a token or a collection.
 *
 * The guide ships page by page as the parts each page describes land: every
 * claim a page makes carries a marker naming its row in
 * `src/content/claims.json`, and the build refuses a marked claim whose row
 * is not true (#3886). This route is the first page, "How the platform
 * treats any token". The pages for a project's own token and for NFT
 * rentals join it when the check page and the rental reader are live.
 *
 * Every page carries the one fixed statement, from `ProjectStatement`, above
 * its body. The body is a per-locale Markdown file, resolved like the help
 * pages (`bodySources.json`), with the English file as the fallback.
 */

import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { EnglishOnlyNotice } from '../components/EnglishOnlyNotice';
import { ProjectStatement } from '../components/ProjectStatement';
import { markdownComponents } from '../lib/markdownToc';
import { usePageMeta } from '../lib/usePageMeta';
import { useArticleJsonLd } from '../lib/useArticleJsonLd';
import { useActiveLocale } from '../i18n/useActiveLocale';
import { resolveBody } from '../lib/indexedLocales';
import './UserGuide.css';

const ANY_TOKEN_FILES = import.meta.glob('../content/forprojects/AnyToken.*.md', {
  eager: true,
  query: '?raw',
  import: 'default',
}) as Record<string, string>;

export default function ForProjects() {
  useTranslation();
  usePageMeta({
    titleKey: 'pageMeta.forProjects.title',
    descriptionKey: 'pageMeta.forProjects.description',
    bodyFiles: ANY_TOKEN_FILES,
  });
  const lang = useActiveLocale();
  const { text, fellBackToEnglish } = useMemo(
    () => resolveBody('/for-projects', lang, ANY_TOKEN_FILES),
    [lang],
  );
  useArticleJsonLd({
    titleKey: 'pageMeta.forProjects.title',
    descriptionKey: 'pageMeta.forProjects.description',
    contentLanguage: fellBackToEnglish ? 'en' : lang,
  });
  const docLocale = fellBackToEnglish ? 'en' : lang;
  const headingComps = useMemo(() => markdownComponents(docLocale), [docLocale]);

  return (
    <div className="user-guide-page">
      <Navbar />
      <main className="user-guide-main">
        <div className="user-guide-layout user-guide-layout--single">
          <article className="user-guide-content for-projects-content">
            {fellBackToEnglish && <EnglishOnlyNotice variant="guide" />}
            <ProjectStatement />
            {/* `skipHtml` drops the `<!-- claim:ID -->` markers the claim
                ledger reads (#3886); the guide carries no other raw HTML. */}
            <ReactMarkdown
              remarkPlugins={[remarkGfm] as never}
              components={headingComps as never}
              skipHtml
            >
              {text as ReactNode as string}
            </ReactMarkdown>
          </article>
        </div>
      </main>
      <Footer />
    </div>
  );
}

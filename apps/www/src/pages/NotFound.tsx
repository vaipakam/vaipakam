import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { usePageMeta } from '../lib/usePageMeta';
import { useActiveLocale } from '../i18n/useActiveLocale';
import { withLocalePrefix } from '../components/LocaleResolver';

/**
 * The page for an address the site does not have (#4397).
 *
 * The Worker answers every path with no file of its own with `404.html`
 * and a 404 status (`not_found_handling: "404-page"`). The prerender writes
 * that file from this page, and the router renders it for any path no route
 * matches, so a mistyped address is a real "not found" for people and for
 * search engines, never a copy of the home page under another address.
 * `noindex` keeps it out of every index.
 */
export default function NotFound() {
  const { t } = useTranslation();
  const locale = useActiveLocale();
  usePageMeta({
    titleKey: 'pageMeta.notFound.title',
    descriptionKey: 'pageMeta.notFound.description',
    robots: 'noindex',
  });
  return (
    <>
      <Navbar />
      <main
        className="container public-page-glow"
        style={{ paddingTop: 120, paddingBottom: 64, minHeight: '50vh', textAlign: 'center' }}
      >
        <h1>{t('notFound.title')}</h1>
        <p style={{ maxWidth: 560, margin: '16px auto 24px' }}>{t('notFound.body')}</p>
        <Link to={withLocalePrefix('/', locale)} className="btn btn-primary">
          {t('notFound.home')}
        </Link>
      </main>
      <Footer />
    </>
  );
}

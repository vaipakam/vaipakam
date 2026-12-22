import { L as Link } from './L';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../context/ThemeContext';
import { openConsentBanner } from '../lib/consent';
import { appUrl, isAppDestinationLive } from '../lib/appUrl';
import { X_URL } from '../lib/officialContacts';
import { isProtocolConsolePublic } from '../lib/protocolConsoleVisibility';
import { copyrightLine, LICENSING_URL } from '@vaipakam/lib/copyright';
import './Footer.css';

const GITHUB_URL = 'https://github.com/vaipakam';
const REDDIT_URL = 'https://www.reddit.com/user/Vaipakam/';

export default function Footer() {
  const { theme } = useTheme();
  const { t } = useTranslation();

  return (
    <footer className="footer">
      <div className="container">
        <div className="footer-grid">
          <div className="footer-brand">
            <img
              src={theme === 'dark' ? '/logo-dark.svg' : '/logo-light.svg'}
              alt="Vaipakam"
              className="footer-logo"
              onError={(e) => {
                (e.target as HTMLImageElement).style.display = 'none';
              }}
            />
            <p className="footer-tagline">{t('footer.tagline')}</p>
            {/* Per-chain Diamond verify links live on
                `/analytics#transparency`, which `apps/app` now defines
                (#1959), so this goes through `appUrl` and follows the
                cutover like every other destination — see the "Smart
                Contracts" link in the Resources column. The marketing
                footer is intentionally chain-agnostic so the deployed
                network set can change without a rebuild here. */}
          </div>

          <div className="footer-col">
            <h4>{t('footer.colProtocol')}</h4>
            <Link to="/#features">{t('nav.features')}</Link>
            <Link to="/#how-it-works">{t('nav.howItWorks')}</Link>
            <Link to="/#security">{t('nav.security')}</Link>
            <Link to="/#faq">{t('nav.faq')}</Link>
          </div>

          <div className="footer-col">
            <h4>{t('footer.colResources')}</h4>
            <Link to="/help/overview">{t('footer.documentation')}</Link>
            <Link to="/for-projects">{t('footer.forProjects')}</Link>
            {/* Analytics, Protocol Console, and the position lookup are
                public-read tools hosted on the connected-app domain
                — see Navbar for the rationale. Plain `<a>` with
                `target="_blank"` so the marketing tab stays open. */}
            <a
              href={appUrl('analyticsTransparency')}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t('footer.smartContracts')}
            </a>
            {/*
              GATED ON THE SAME FLAG AS THE PAGE (#1959 review round 11).
              With `VITE_ADMIN_DASHBOARD_PUBLIC=false` the connected app
              renders only its hidden-state message and this site's own
              reference page redirects home — so an ungated link here
              advertised a surface the deployment had deliberately
              withheld, and the two destinations it offered both refuse.
              Third place this flag was needed: the sitemap and the page
              metadata were gated first, and the human-facing links were
              the ones a person would actually click.
            */}
            {isProtocolConsolePublic() && (
              <a
                href={appUrl('protocolConsole')}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('footer.protocolConsole', 'Protocol Console')}
              </a>
            )}
            {/* Left out until the deployed app serves the page
                (`isAppDestinationLive`, #4358). */}
            {isAppDestinationLive('positionLookup') && (
              <a
                href={appUrl('positionLookup')}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('nav.positionLookup')}
              </a>
            )}
            <Link to="/vpfi">{t('appNav.buyVpfi')}</Link>
          </div>

          <div className="footer-col">
            <h4>{t('footer.colCommunity')}</h4>
            <Link to="/discord">{t('footer.discord')}</Link>
            <Link to="/support">{t('footer.support')}</Link>
            <Link to="/incidents">{t('footer.incidents')}</Link>
            <a href={X_URL} target="_blank" rel="noreferrer">X</a>
            <a href={GITHUB_URL} target="_blank" rel="noreferrer">GitHub</a>
            <a href={REDDIT_URL} target="_blank" rel="noreferrer">Reddit</a>
          </div>
        </div>

        <p className="footer-disclaimer" role="note">{t('footer.disclaimer')}</p>

        <div className="footer-bottom">
          <p>
            {copyrightLine()}. {t('footer.rightsReserved')}
          </p>
          <Link to="/terms" className="footer-cookie-link">
            {t('footer.terms')}
          </Link>
          <Link to="/privacy" className="footer-cookie-link">
            {t('footer.privacy')}
          </Link>
          <button
            type="button"
            className="footer-cookie-link"
            onClick={openConsentBanner}
          >
            {t('footer.cookieSettings')}
          </button>
          <p className="footer-license">
            <a href={LICENSING_URL} target="_blank" rel="noreferrer">
              {t('footer.license')}
            </a>
          </p>
        </div>
      </div>
    </footer>
  );
}

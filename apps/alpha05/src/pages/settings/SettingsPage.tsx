import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeToSupportedLocale } from '@vaipakam/i18n/createI18n';
import { Link, useLocation } from 'react-router-dom';
import { useAccount } from 'wagmi';
import { LOCALE_DISPLAY_CONFIG, TRANSLATED_LOCALES } from '../../i18n/localeConfig';
import { useMode } from '../../app/ModeContext';
import { useTheme, type ThemePreference } from '../../app/ThemeContext';
import { useOwnStateClient } from '../../chain/ownRail';
import { getSupportedChain } from '../../chain/chains';
import { FeeDiscountConsent } from '../../shared/consent/FeeDiscountConsent';
import { useCopy } from '../../shared/copy/useCopy';
import { readBrowserEraseReport } from '../../shared/dataRights/dataRights';
import { WhyLink } from '../../shared/help/WhyLink';
import { countingVersion, fingerprint, PRIVACY_URL, termsUrl } from '../../shared/terms/terms';
import { useTerms } from '../../shared/terms/useTerms';
import { PlaceIcon } from '../../shared/ui/Icon';
import { DisclosureCard } from '../../shared/ui/DisclosureCard';
import { formatUtc, formatUtcDate } from '../../shared/ui/format';
import { Approvals } from './Approvals';
import { InstallApp } from './InstallApp';
import { Keepers } from './Keepers';
import { Contacts } from './Contacts';
import { DataRights } from './DataRights';
import { RiskSettings } from './RiskSettings';
import { PasskeySettings } from './PasskeySettings';
import { ViewLinks } from './ViewLinks';
import { SettingsTopic } from './SettingsTopic';

const THEMES: readonly ThemePreference[] = ['system', 'light', 'dark'];
const THEME_KEY = { system: 'settings.themeSystem', light: 'settings.themeLight', dark: 'settings.themeDark' } as const;

/** The languages the picker offers, in the shared display order; a language
 *  whose translation is not finished is offered and then shows English
 *  (RB-A11Y), so the page says which ones are translated. */
const LANGUAGES = Object.values(LOCALE_DISPLAY_CONFIG).filter((l) => l.visible);

/**
 * Settings (#3180; ACC-06, ACC-11, ACC-13, ACC-14, ACC-15 status, ACC-32,
 * ACC-33, ACC-34, ACC-35, ACC-61; RB-SETTINGS). One page for what the reader
 * sets once: the mode, the theme and the language, which need no wallet;
 * installing the app in Advanced (`InstallApp`); then, for a
 * connected wallet, the Terms it has accepted on this network, the
 * fee-discount consent, its risk access (`RiskSettings`), its standing
 * approvals (`Approvals`), its keepers (`Keepers`), its read-only links (`ViewLinks`, #4207), and
 * the reader's contacts on this device (`Contacts`, #4811, no wallet needed), and
 * where alerts are set. What this build does
 * with the reader's data is stated, and the reader can download the app's
 * records or erase everything this site keeps (ACC-55, `DataRights`).
 */
export function SettingsPage() {
  const { text, format } = useCopy();
  const { mode, setMode } = useMode();
  const { preference, resolved, setPreference } = useTheme();
  const { i18n } = useTranslation();
  const { status } = useAccount();
  const own = useOwnStateClient();
  const chain = getSupportedChain(own?.chainId);
  const { hash, key } = useLocation();
  const page = useRef<HTMLElement>(null);
  const [eraseReport] = useState(readBrowserEraseReport);

  // A settings shortcut or a link from Checkup can point inside a closed card.
  useLayoutEffect(() => {
    if (!hash) return;
    const target = document.getElementById(hash.slice(1));
    if (!target || !page.current?.contains(target)) return;
    const disclosure = target.closest<HTMLDetailsElement>('details.disclosure-card');
    if (!disclosure) return;
    disclosure.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center' });
  }, [hash, key, chain]);
  // The reader's choice, not the language the text renders in: a choice not
  // translated yet renders English (and keeps `<html lang="en">`).
  const current = normalizeToSupportedLocale(i18n.language);
  const translated = TRANSLATED_LOCALES.includes(current);

  return (
    <main ref={page} className="page settings" aria-labelledby="settings-title">
      <header className="settings-intro">
        <h1 id="settings-title"><PlaceIcon place="/settings" size={28} />{text('settings.title')}</h1>
        <p>{text(status === 'connected' ? 'settings.connectedIntro' : 'settings.intro')}</p>
      </header>

      <nav className="section-jumps" aria-label={text('settings.sections')}>
        <Link to="#settings-display">{text('settings.displayTitle')}</Link>
        {own && chain ? (
          <Link to="#settings-risk">{text('riskSettings.title')}</Link>
        ) : (
          <Link to="#settings-wallet">{text('settings.walletTitle')}</Link>
        )}
        <Link to="#settings-alerts">{text('settings.alertsTitle')}</Link>
        <Link to="#settings-privacy">{text('settings.privacyTitle')}</Link>
        {own && chain && <Link to="#settings-automation">{text('settings.automationTitle')}</Link>}
      </nav>

      <DisclosureCard id="settings-display" title={<SettingsTopic icon="display">{text('settings.displayTitle')}</SettingsTopic>} defaultOpen>
        <section className="settings-row" aria-labelledby="settings-mode-label" data-testid="settings-mode">
          <header className="settings-card-heading">
            <h3 id="settings-mode-label"><SettingsTopic icon="mode">{text('settings.modeTitle')}</SettingsTopic></h3>
            <WhyLink summaryKey="settings.modeWhySummary" detailKey="shell.modeWhy" contextId="settings-mode-label" />
          </header>
          <div className="segment" role="group" aria-labelledby="settings-mode-label">
            <button type="button" aria-pressed={mode === 'basic'} onClick={() => setMode('basic')}>
              {text('shell.modeBasic')}
            </button>
            <button type="button" aria-pressed={mode === 'advanced'} onClick={() => setMode('advanced')}>
              {text('shell.modeAdvanced')}
            </button>
          </div>
          <p className="tier-b">{text(mode === 'basic' ? 'settings.modeHint' : 'settings.advancedHint')}</p>
        </section>

        <section className="settings-row" aria-labelledby="settings-theme-label" data-testid="settings-theme">
          <header className="settings-card-heading">
            <h3 id="settings-theme-label"><SettingsTopic icon="theme">{text('settings.themeTitle')}</SettingsTopic></h3>
            <WhyLink summaryKey="settings.themeTitle" detailKey="settings.themeWhy" contextId="settings-theme-label" />
          </header>
          <div className="segment" role="group" aria-labelledby="settings-theme-label">
            {THEMES.map((t) => (
              <button key={t} type="button" aria-pressed={preference === t} onClick={() => setPreference(t)} data-testid={`settings-theme-${t}`}>
                {text(THEME_KEY[t])}
              </button>
            ))}
          </div>
          {preference === 'system' && (
            <p className="tier-b" data-testid="settings-theme-state">
              {format('settings.themeFollows', { theme: text(THEME_KEY[resolved]) })}
            </p>
          )}
        </section>

        <section className="settings-row" aria-labelledby="settings-language-label" data-testid="settings-language">
          <header className="settings-card-heading">
            <h3 id="settings-language-label"><SettingsTopic icon="language">{text('settings.languageTitle')}</SettingsTopic></h3>
            <WhyLink summaryKey="settings.languageTitle" detailKey="settings.languageWhy" contextId="settings-language-label" />
          </header>
          <label className="select">
            <span className="sr-only">{text('settings.languageTitle')}</span>
            <select value={current} onChange={(e) => void i18n.changeLanguage(e.target.value)} data-testid="settings-language-select">
              {LANGUAGES.map((l) => (
                <option key={l.code} value={l.code} lang={l.code}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          {!translated && <p className="tier-a" data-testid="settings-language-state">{text('settings.languageEnglish')}</p>}
        </section>
      </DisclosureCard>

      <DisclosureCard id="settings-wallet" title={<SettingsTopic icon="wallet" hint={text(own && chain ? 'settings.walletHint' : 'settings.walletConnectHint')}>{text('settings.walletTitle')}</SettingsTopic>}>
        {own && chain && <RiskSettings chain={chain} own={own} />}
        {own && chain && <Approvals chain={chain} own={own} />}
        <PasskeySettings />

        {own && chain && (
          <div className="settings-row" data-testid="settings-fees">
            <header className="settings-card-heading">
              <h3 id="settings-fees" tabIndex={-1}><SettingsTopic icon="fees">{text('consent.title')}</SettingsTopic></h3>
              <WhyLink summaryKey="consent.title" detailKey="consent.why" contextId="settings-fees" />
            </header>
            <FeeDiscountConsent headingId="settings-fees" />
          </div>
        )}

        <section className="settings-row" aria-labelledby="settings-legal" data-testid="settings-legal">
          <header className="settings-card-heading">
            <h3 id="settings-legal" tabIndex={-1}><SettingsTopic icon="terms">{text('settings.legalTitle')}</SettingsTopic></h3>
            <WhyLink summaryKey="settings.legalTitle" detailKey="settings.legalWhy" contextId="settings-legal" />
          </header>
          {status !== 'connected' && <p className="tier-b">{text('settings.legalConnect')}</p>}
          {status === 'connected' && chain === null && <p className="tier-b">{text('settings.unsupportedChain')}</p>}
          {own && chain && <TermsStatus chainName={chain.name} />}
        </section>
      </DisclosureCard>

      <DisclosureCard id="settings-alerts" title={<SettingsTopic icon="alerts" hint={text('settings.alertsHint')}>{text('settings.alertsTitle')}</SettingsTopic>}>
        <section className="settings-row" aria-labelledby="settings-alert-preferences">
          <header className="settings-card-heading">
            <h3 id="settings-alert-preferences"><SettingsTopic icon="alerts">{text('settings.alertsPreferences')}</SettingsTopic></h3>
            <WhyLink summaryKey="settings.alertsPreferences" detailKey="settings.alertsWhy" contextId="settings-alert-preferences" />
          </header>
          <Link className="btn" to="/alerts">
            {text('settings.alertsOpen')}
          </Link>
        </section>
      </DisclosureCard>

      <DisclosureCard id="settings-contacts" title={<SettingsTopic icon="contacts" hint={text('contacts.hint')}>{text('contacts.title')}</SettingsTopic>}>
        <Contacts />
      </DisclosureCard>

      <DisclosureCard id="settings-privacy" title={<SettingsTopic icon="privacy" hint={text('settings.privacyHint')}>{text('settings.privacyTitle')}</SettingsTopic>} defaultOpen={eraseReport !== null}>
        <section className="settings-row" aria-labelledby="settings-privacy-browser">
          <header className="settings-card-heading">
            <h3 id="settings-privacy-browser"><SettingsTopic icon="privacy">{text('settings.privacyBrowserTitle')}</SettingsTopic></h3>
            <WhyLink summaryKey="settings.privacyWhySummary" detailKey="settings.privacyWhy" contextId="settings-privacy-browser" />
          </header>
          <p className="tier-b" data-testid="settings-diagnostics">{text('settings.diagnosticsNone')}</p>
          <p className="tier-b">
            <a href={PRIVACY_URL} target="_blank" rel="noreferrer">{text('terms.privacy')}</a>
          </p>
        </section>
        <DataRights initialReport={eraseReport} />
      </DisclosureCard>

      {own && chain && (
        <DisclosureCard id="settings-automation" title={<SettingsTopic icon="automation" hint={text('settings.automationHint')}>{text('settings.automationTitle')}</SettingsTopic>}>
          <Keepers chain={chain} own={own} />
          <ViewLinks chain={chain} own={own} />
        </DisclosureCard>
      )}

      {mode === 'advanced' && <InstallApp />}
    </main>
  );
}

/** The Terms state on this network (ACC-15, `Settings › Legal`): none in
 *  force, accepted (with the version and its fingerprint), or not accepted
 *  yet. TermsAtConnect handles the review after a wallet connects. A read
 *  that failed says it could not confirm, which is not "not accepted". */
function TermsStatus({ chainName }: { chainName: string }) {
  const { text, format } = useCopy();
  const terms = useTerms();
  if (terms.state === 'reading' || terms.state === 'no-identity') return <p className="tier-b">{format('settings.legalReading', { chain: chainName })}</p>;
  if (terms.data === null) {
    return (
      <div data-testid="settings-terms" data-terms="unknown">
        <p className="tier-a">{format('settings.legalUnknown', { chain: chainName, reason: terms.error ?? '' })}</p>
        <button type="button" className="btn" onClick={terms.refetch}>
          {text('settings.retry')}
        </button>
      </div>
    );
  }
  const t = terms.data;
  return (
    <div data-testid="settings-terms" data-terms={t.kind}>
      {t.kind === 'none' && <p className="tier-b">{format('settings.legalNone', { chain: chainName })}</p>}
      {t.kind === 'accepted' &&
        (t.latestAccepted ? (
          <p className="tier-b">{format('settings.legalAccepted', { chain: chainName, version: String(t.version), fingerprint: fingerprint(t.hash) })}</p>
        ) : (
          <p className="tier-b" data-testid="settings-terms-older">
            {format('settings.legalAcceptedOlder', { chain: chainName, accepted: String(countingVersion(t.posture)), version: String(t.version) })}
          </p>
        ))}
      {t.kind === 'accepted' && t.due && (
        <p className="tier-a" data-testid="settings-terms-due">
          {t.due.newVersion
            ? format('settings.legalDueVersion', { chain: chainName, version: String(t.due.version), date: formatUtcDate(t.due.effectiveAt) })
            : format('settings.legalDueMinimum', { chain: chainName, version: String(t.due.minVersion), date: formatUtcDate(t.due.effectiveAt) })}
        </p>
      )}
      {t.kind === 'needed' && (
        <>
          <p className="tier-b">{format('settings.legalNeeded', { chain: chainName, version: String(t.version), fingerprint: fingerprint(t.hash) })}</p>
          <p className="tier-b">{text('settings.legalNeededWhen')}</p>
          {t.previous && <p className="tier-b">{format('terms.newer', { previous: String(t.previous.version), when: formatUtc(t.previous.acceptedAt) })}</p>}
        </>
      )}
      {t.kind !== 'none' && (
        <p className="tier-b">
          <a href={termsUrl(t.version)} target="_blank" rel="noreferrer">
            {format('terms.read', { version: String(t.version) })}
          </a>
        </p>
      )}
      {terms.error !== null && <p className="tier-b">{format('settings.legalStale', { reason: terms.error })}</p>}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { X, Shield, ChevronDown, ChevronUp } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  ALL_DENIED,
  ALL_GRANTED,
  CONSENT_OPEN_EVENT,
  CONSENT_STORAGE_KEY,
  applyConsent,
  getStoredConsent,
  saveConsent,
  type ConsentCategories,
} from '../lib/consent';
import './ConsentBanner.css';

type Toggles = ConsentCategories;

/**
 * Consent banner (#4389): one question, whether the site may use Google
 * Analytics. Essential storage is shown as always on; advertising and
 * personalisation are not offered (the site has no ads).
 *
 * Behaviour:
 *   - On first load with no stored choice, the banner slides up.
 *   - Accept / Reject buttons are equally prominent (EU requirement).
 *   - "Customize" expands granular toggles; "Save my choices" persists
 *     whatever combination the user dialled in.
 *   - Any existing choice is re-applied on mount: analytics starts only
 *     when the stored choice grants it.
 *   - Listens for the `vaipakam:consent:open` CustomEvent so the Footer
 *     "Cookie settings" link can re-open it without prop drilling.
 */
export default function ConsentBanner() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const [toggles, setToggles] = useState<Toggles>(ALL_DENIED);

  // On mount: re-apply any stored choice. If nothing's stored, open the
  // banner so the user can make a fresh decision. Nothing that tracks is
  // on the page until a stored or new choice grants it.
  useEffect(() => {
    const stored = getStoredConsent();
    if (stored) {
      const applied: Toggles = { analytics_storage: stored.analytics_storage };
      applyConsent(applied);
      setToggles(applied);
    } else {
      setOpen(true);
    }
  }, []);

  // A choice made, changed or erased in another tab of this site reaches
  // this one through the storage event (#4389): a withdrawal or an erasure
  // stops analytics here too, and a grant starts it. An erased choice also
  // asks again.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== CONSENT_STORAGE_KEY) return;
      const stored = getStoredConsent();
      if (stored) {
        const applied: Toggles = { analytics_storage: stored.analytics_storage };
        applyConsent(applied);
        setToggles(applied);
      } else {
        applyConsent(ALL_DENIED);
        setToggles(ALL_DENIED);
        setOpen(true);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Re-open handler for the Footer link / anywhere else in the app.
  useEffect(() => {
    const onOpen = () => {
      const stored = getStoredConsent();
      if (stored) {
        setToggles({ analytics_storage: stored.analytics_storage });
      }
      setCustomizing(true);
      setOpen(true);
    };
    window.addEventListener(CONSENT_OPEN_EVENT, onOpen);
    return () => window.removeEventListener(CONSENT_OPEN_EVENT, onOpen);
  }, []);

  if (!open) return null;

  const commit = (next: Toggles) => {
    saveConsent(next);
    applyConsent(next);
    setToggles(next);
    setOpen(false);
    setCustomizing(false);
  };

  const handleAcceptAll = () => commit(ALL_GRANTED);
  const handleRejectAll = () => commit(ALL_DENIED);
  const handleSaveCustom = () => commit(toggles);

  const toggleCategory = (key: keyof Toggles) => {
    setToggles((t) => ({
      ...t,
      [key]: t[key] === 'granted' ? 'denied' : 'granted',
    }));
  };

  return (
    <div
      className="consent-banner"
      role="dialog"
      aria-modal="false"
      aria-labelledby="consent-banner-title"
    >
      <div className="consent-banner-inner">
        <button
          type="button"
          className="consent-banner-close"
          aria-label={t('consent.dismissAria')}
          onClick={() => setOpen(false)}
        >
          <X size={16} />
        </button>

        <div className="consent-banner-head">
          <div className="consent-banner-icon">
            <Shield size={20} />
          </div>
          <div>
            <h2 id="consent-banner-title" className="consent-banner-title">
              {t('consent.title')}
            </h2>
            <p className="consent-banner-body">{t('consent.body')}</p>
          </div>
        </div>

        {customizing && (
          <div className="consent-banner-details">
            <CategoryRow
              label={t('consent.categoryEssentialLabel')}
              description={t('consent.categoryEssentialDesc')}
              value="granted"
              disabled
              ariaOn={t('consent.switchAriaSuffixOn')}
              ariaOff={t('consent.switchAriaSuffixOff')}
            />
            <CategoryRow
              label={t('consent.categoryAnalyticsLabel')}
              description={t('consent.categoryAnalyticsDesc')}
              value={toggles.analytics_storage}
              onToggle={() => toggleCategory('analytics_storage')}
              ariaOn={t('consent.switchAriaSuffixOn')}
              ariaOff={t('consent.switchAriaSuffixOff')}
            />
          </div>
        )}

        <div className="consent-banner-actions">
          <button
            type="button"
            className="consent-banner-btn consent-banner-btn--secondary"
            onClick={handleRejectAll}
          >
            {t('consent.rejectAll')}
          </button>

          <button
            type="button"
            className="consent-banner-btn consent-banner-btn--ghost"
            onClick={() => setCustomizing((v) => !v)}
            aria-expanded={customizing}
          >
            {t('consent.customize')}
            {customizing ? (
              <ChevronUp size={14} />
            ) : (
              <ChevronDown size={14} />
            )}
          </button>

          {customizing ? (
            <button
              type="button"
              className="consent-banner-btn consent-banner-btn--primary"
              onClick={handleSaveCustom}
            >
              {t('consent.saveChoices')}
            </button>
          ) : (
            <button
              type="button"
              className="consent-banner-btn consent-banner-btn--primary"
              onClick={handleAcceptAll}
            >
              {t('consent.acceptAll')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface CategoryRowProps {
  label: string;
  description: string;
  value: 'granted' | 'denied';
  onToggle?: () => void;
  disabled?: boolean;
  ariaOn: string;
  ariaOff: string;
}

function CategoryRow({
  label,
  description,
  value,
  onToggle,
  disabled,
  ariaOn,
  ariaOff,
}: CategoryRowProps) {
  const granted = value === 'granted';
  return (
    <div className="consent-category">
      <div className="consent-category-text">
        <div className="consent-category-label">{label}</div>
        <div className="consent-category-desc">{description}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={granted}
        aria-label={`${label}: ${granted ? ariaOn : ariaOff}`}
        className={`consent-switch ${granted ? 'consent-switch--on' : ''} ${
          disabled ? 'consent-switch--disabled' : ''
        }`}
        onClick={disabled ? undefined : onToggle}
        disabled={disabled}
      >
        <span className="consent-switch-thumb" />
      </button>
    </div>
  );
}

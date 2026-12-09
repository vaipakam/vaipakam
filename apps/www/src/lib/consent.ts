/**
 * Consent state, persisted in localStorage (#4389). The marketing site asks
 * one question: may it use Google Analytics? Essential storage (theme,
 * language, this choice itself) needs no consent and is not a toggle.
 * Advertising and personalisation are not offered at all: the site has no
 * ads, so those Google consent categories stay denied permanently (see
 * `src/lib/analytics.ts`).
 *
 * Basic consent mode: until the visitor turns Analytics on, no Google
 * script is on the page and nothing is sent. Turning it off later stops
 * sending and deletes the `_ga` cookies.
 *
 * GDPR / ePrivacy contract:
 *   - Nothing that tracks runs before the visitor chooses.
 *   - Reject all is as prominent as Accept all in the UI.
 *   - A revocation path exists via the Footer "Cookie settings" link
 *     (dispatches the `vaipakam:consent:open` event the ConsentBanner
 *     listens for, re-opening the banner).
 */

import { startAnalytics, stopAnalytics } from './analytics';

export type ConsentValue = 'granted' | 'denied';

export interface ConsentChoice {
  analytics_storage: ConsentValue;
  /** ISO timestamp of when the user made this choice. Used to detect
   *  stale choices if the banner policy version ever changes. */
  updatedAt: string;
  /** Schema version of the choice — bump to force-reprompt users when
   *  consent categories change. */
  version: number;
}

export const CONSENT_STORAGE_KEY = 'vaipakam:consent:v1';
/** Version 2 (#4389): the banner asks about Analytics only, and Analytics
 *  now means Google Analytics, so a choice made under version 1 (which
 *  loaded nothing) is asked again. */
export const CONSENT_POLICY_VERSION = 2;
export const CONSENT_OPEN_EVENT = 'vaipakam:consent:open';

export type ConsentCategories = Omit<ConsentChoice, 'updatedAt' | 'version'>;

export const ALL_DENIED: ConsentCategories = { analytics_storage: 'denied' };

export const ALL_GRANTED: ConsentCategories = { analytics_storage: 'granted' };

export function getStoredConsent(): ConsentChoice | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(CONSENT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ConsentChoice>;
    if (parsed.version !== CONSENT_POLICY_VERSION) return null;
    if (parsed.analytics_storage !== 'granted' && parsed.analytics_storage !== 'denied') {
      return null;
    }
    return parsed as ConsentChoice;
  } catch {
    return null;
  }
}

export function saveConsent(categories: ConsentCategories): ConsentChoice {
  const choice: ConsentChoice = {
    analytics_storage: categories.analytics_storage,
    updatedAt: new Date().toISOString(),
    version: CONSENT_POLICY_VERSION,
  };
  try {
    window.localStorage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(choice));
  } catch {
    // Quota / private mode — the tracking stays denied-by-default, which
    // is the right fallback.
  }
  return choice;
}

export function clearConsent(): void {
  try {
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  } catch {
    // Tolerate — next load will re-prompt, same end-state.
  }
}

/**
 * Act on the visitor's choice: start analytics when it is granted, stop it
 * (and delete its cookies) when it is not. Called on the first choice, on
 * every later change, and on each page load once a choice exists.
 */
export function applyConsent(categories: ConsentCategories): void {
  if (categories.analytics_storage === 'granted') startAnalytics();
  else stopAnalytics();
}

/**
 * Open the consent banner again from anywhere in the app — e.g. the
 * "Cookie settings" link in the footer. Uses a CustomEvent so the banner
 * component doesn't need to be lifted into a context.
 */
export function openConsentBanner(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(CONSENT_OPEN_EVENT));
}

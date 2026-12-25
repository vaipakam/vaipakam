/**
 * #4471 — copy names the support address only as `{{supportEmail}}`, filled
 * from the one contact setting (`@vaipakam/lib/contacts`). These pin the
 * rendered strings: before i18next starts, after it starts with the
 * setting as a default variable, in a translated locale, in a parametrized
 * entry, and in the data export's note.
 */
import { afterAll, describe, expect, it } from 'vitest';
import i18n from 'i18next';
import { CONTACT_VARIABLES, SUPPORT_EMAIL } from '@vaipakam/lib/contacts';
import { copy } from '../content/copy';
import { EXPORT_NOTE } from '../lib/dataRights';
import { supportMailto } from '../data/support';

describe('the support address comes from the contact setting (#4471)', () => {
  it('fills the address before i18next is ready', () => {
    expect(i18n.isInitialized).toBeFalsy();
    expect(copy.support.mailButton).toBe(`Email ${SUPPORT_EMAIL}`);
    expect(copy.dataRights.diagProcessedChainOnly('Base')).toContain(SUPPORT_EMAIL);
    expect(copy.dataRights.diagProcessedChainOnly('Base')).not.toContain('{{');
  });

  it('fills the address through i18next in English and in a translated locale', async () => {
    await i18n.init({
      lng: 'en',
      fallbackLng: 'en',
      resources: { en: { translation: {} }, ja: { translation: { copy: { support: { mailButton: '{{supportEmail}} にメール' } } } } },
      interpolation: { escapeValue: false, defaultVariables: { ...CONTACT_VARIABLES } },
    });
    expect(copy.support.mailButton).toBe(`Email ${SUPPORT_EMAIL}`);
    expect(copy.dataRights.diagUnavailable).toContain(SUPPORT_EMAIL);
    expect(copy.dataRights.diagProcessedChainOnly('Base')).toContain(SUPPORT_EMAIL);
    await i18n.changeLanguage('ja');
    expect(copy.support.mailButton).toBe(`${SUPPORT_EMAIL} にメール`);
    // A string the locale does not have yet shows the English, filled too.
    for (const text of [copy.dataRights.diagNotConfigured, copy.dataRights.scopeAlerts]) {
      expect(text).toContain(SUPPORT_EMAIL);
      expect(text).not.toContain('{{');
    }
  });

  it('builds the mail link and the export note from the setting', () => {
    expect(supportMailto({})).toMatch(new RegExp(`^mailto:${SUPPORT_EMAIL.replace('.', '\\.')}\\?`));
    expect(EXPORT_NOTE).toContain(SUPPORT_EMAIL);
  });

  afterAll(async () => {
    await i18n.changeLanguage('en');
  });
});

/**
 * #4889 — the agent's own alert copy keeps the content rules every alert
 * channel shares (`@vaipakam/lib/telegramAlerts/contentRules`): at most one
 * view link, on the app origin only, no request for a secret or a signing
 * step, and no status the platform cannot know. Keeper alerts are rendered by
 * the shared renderer and checked in its own tests; this covers the messages
 * the agent writes itself.
 */
import { describe, expect, it } from 'vitest';
import { alertContentProblems } from '@vaipakam/lib/telegramAlerts/contentRules';
import {
  SUPPORTED_LOCALES,
  chatChangedPush,
  chatStatus,
  handshakeExpired,
  handshakeLinked,
  lockNotLinked,
  lockNotRecorded,
  lockNotRunning,
  lockPrivateOnly,
  lockRecorded,
  lockStale,
  lockUnanswered,
  testAlert,
} from '../src/i18n';
import { preNotifyMessage } from '../src/periodicPreNotify';

const ORIGIN = 'https://app.vaipakam.com';
const check = (locale: string) => ({ appOrigin: ORIGIN, english: locale === 'en' });
const entries = [{ walletShort: '0xab…cd', chainId: 84532 }];

describe('alert content rules: the agent’s own copy', () => {
  it('the periodic-interest reminder, both roles, with and without a moved deadline', () => {
    for (const role of ['borrower', 'lender'] as const) {
      for (const pauseCredit of [0n, 7200n]) {
        const m = preNotifyMessage({ role, loanId: 42, cadence: 1, daysUntil: 3, pauseCredit, frontendOrigin: `${ORIGIN},https://alpha05.vaipakam.com` });
        expect(m.link).toBe(`${ORIGIN}/loans/42`);
        expect(alertContentProblems(`${m.title}\n${m.body}\n${m.link}`, check('en'))).toEqual([]);
      }
    }
  });

  it('the reminder names no link when the configured origin is not a plain https origin', () => {
    const m = preNotifyMessage({ role: 'borrower', loanId: 1, cadence: 1, daysUntil: 1, pauseCredit: 0n, frontendOrigin: 'https://app.vaipakam.com/path?x=1' });
    expect(m.link).toBeNull();
  });

  it('every locale of the test alert, handshake, lock and chat-change copy', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const texts = [
        testAlert(locale),
        handshakeExpired(locale),
        handshakeLinked(locale, '0xab…cd', 84532),
        lockRecorded(locale, entries),
        lockNotLinked(locale),
        lockPrivateOnly(locale),
        lockNotRunning(locale, entries),
        lockNotRecorded(locale),
        lockUnanswered(locale, '0xab…cd', 84532),
        lockStale(locale),
        chatStatus(locale, entries),
        chatStatus(locale, []),
        chatStatus(locale, null),
        ...Object.values(chatChangedPush(locale, 'Base Sepolia')),
      ];
      for (const t of texts) expect(alertContentProblems(t, check(locale)), `${locale}: ${t}`).toEqual([]);
    }
  });

  it('the test alert claims only that the alert service accepted it', () => {
    expect(testAlert('en')).toMatch(/accepted/);
    expect(alertContentProblems('✅ Your Telegram alerts are working.', check('en'))).not.toEqual([]);
  });
});

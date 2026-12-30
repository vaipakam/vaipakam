/**
 * #4889 — every alert the keeper sends keeps the shared content rules on its
 * Push half: one view link, on the app's own origin, chosen by the alert kind
 * and never by event text, with no request to sign or connect and no claim
 * of delivery. The keeper writes no wording or link of its own any more; the
 * alert seam renders Push from the same message the agent renders the chat
 * from (`pushOf`). This runs the content check over that rendered copy for
 * each kind the keeper's passes send, so a renderer change that broke a rule
 * for one of them fails here as well as in the lib.
 */
import { describe, expect, it } from 'vitest';
import { alertContentProblems } from '@vaipakam/lib/telegramAlerts/contentRules';
import type { AddressedAlert, TelegramAlert } from '@vaipakam/lib/telegramAlerts/message';
import { pushOf } from '../src/alertDelivery';

const ORIGIN = 'https://app.vaipakam.test';
const WALLET = '0x' + 'a'.repeat(40);
const SIGNER = '0x' + 'b'.repeat(40);
const AT = 1_800_000_000;

/** One sample of every alert kind a keeper pass sends (watcher, pre-grace
 *  watcher, fallback end, Terms announcement, protected-account alerts and
 *  their protection steps). */
const SAMPLES: Array<[string, TelegramAlert]> = [
  ...(['warn', 'alert', 'critical'] as const).map((band): [string, TelegramAlert] => [`hf ${band}`, { kind: 'hf', band, loanId: 7, hf: 1.2 }]),
  ['preGrace', { kind: 'preGrace', loanId: 7, hoursToEnd: 20 }],
  [
    'preGraceBorrowing',
    { kind: 'preGraceBorrowing', borrowingId: 3, parts: [{ loanId: 7, hoursToEnd: 20 }, { loanId: 9, hoursToEnd: 40 }], pastDue: 1, more: 1 },
  ],
  ...(['entered', 'week', 'day'] as const).flatMap((stage) =>
    (['lender', 'borrower'] as const).map((role): [string, TelegramAlert] => [
      `fallbackEnd ${role} ${stage}`,
      { kind: 'fallbackEnd', loanId: 7, role, stage, endAt: AT },
    ]),
  ),
  ['termsAnnounced', { kind: 'termsAnnounced', version: 2, effectiveAt: AT, offers: true, autoLend: true, instructions: true, plans: true }],
  ['locked', { kind: 'locked', by: SIGNER }],
  ['gather', { kind: 'gather', loanId: 7, borrowingId: 3, by: SIGNER, effectiveAt: AT }],
  ['payout', { kind: 'payout', what: '100 USDC', recipient: SIGNER, releaseAt: AT, code: 'ABCD-EFGH', lockHint: false }],
  ['payoutShort', { kind: 'payoutShort', least: '100 USDC', arrives: '99 USDC', recipient: SIGNER }],
  ['replacement', { kind: 'replacement', nominee: SIGNER, by: SIGNER }],
  ['changeReady signerAdd', { kind: 'changeReady', step: 'signerAdd', subject: SIGNER, lapsesAt: AT, lockHint: true }],
  ['changeReady replacement', { kind: 'changeReady', step: 'replacement', subject: SIGNER, lapsesAt: AT, lockHint: false }],
  // #4890 — a protection step, in each phase the keeper sends.
  ...(
    [
      ['riskTier', 'requested', { value: '2', effectiveAt: AT }],
      ['pairConsent', 'requested', { subject: SIGNER, other: WALLET, effectiveAt: AT }],
      ['recoveryAddress', 'replaced', { subject: SIGNER }],
      ['signerChange', 'cancelled', { subject: SIGNER, by: SIGNER }],
      ['positionMove', 'removed', {}],
      ['recoveryClear', 'completed', { subject: SIGNER, by: WALLET }],
      ['payoutPart', 'completed', { subject: SIGNER, value: '9', payout: { amount: '5 USDC', received: '5 USDC', remaining: '1 USDC' } }],
    ] as const
  ).map(([step, phase, over]): [string, TelegramAlert] => [
    `protectionStep ${step} ${phase}`,
    {
      kind: 'protectionStep',
      step,
      phase,
      subject: null,
      other: null,
      ref: null,
      by: null,
      effectiveAt: null,
      lockHint: false,
      payout: null,
      value: null,
      amount: null,
      exit: null,
      until: null,
      ...over,
    } as TelegramAlert,
  ]),
];

describe('every keeper alert keeps the content rules on Push (#4889)', () => {
  for (const [name, alert] of SAMPLES) {
    it(`${name}: one view link on the app origin, no request, no delivery claim`, () => {
      const message: AddressedAlert = { chainId: 84532, wallet: WALLET, alert };
      const push = pushOf({ diamond: '0x' + 'd'.repeat(40), message, push: { subscriber: WALLET, locale: 'en', chainName: 'Base Sepolia' } }, ORIGIN);
      expect(push).not.toBeNull();
      const { title, body, link } = push!;
      // A plain prefix test, not a regex built from the origin.
      expect(link === ORIGIN || link?.startsWith(`${ORIGIN}/`), 'the Push button opens a page on the app origin').toBe(true);
      expect(alertContentProblems(body, { appOrigin: ORIGIN, english: true }), 'body').toEqual([]);
      expect(alertContentProblems(title, { appOrigin: ORIGIN, english: true }), 'title').toEqual([]);
      expect(alertContentProblems(link!, { appOrigin: ORIGIN, english: true }), 'link').toEqual([]);
    });
  }

  it('sends no Push, and so no link, to an owner who did not subscribe', () => {
    const message: AddressedAlert = { chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'alert', loanId: 7, hf: 1.2 } };
    expect(pushOf({ diamond: '0x' + 'd'.repeat(40), message, push: null }, ORIGIN)).toBeNull();
  });

  it('gives a Push no link when the configured origin cannot be linked, never a bare path', () => {
    const message: AddressedAlert = { chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'alert', loanId: 7, hf: 1.2 } };
    const push = pushOf({ diamond: '0x' + 'd'.repeat(40), message, push: { subscriber: WALLET, locale: 'en', chainName: 'Base Sepolia' } }, '');
    expect(push!.link).toBeNull();
  });
});

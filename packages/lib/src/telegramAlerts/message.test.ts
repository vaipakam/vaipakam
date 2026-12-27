/**
 * #1722 — the keeper's Telegram alerts travel as data, so whoever holds the
 * keeper's route token can make the agent send only the protocol's own
 * wording. These tests pin the parser's refusals (no free text that could
 * carry a link) and the rendering from the shared catalogues.
 */
import { WATCH_CLOSED_STATUSES } from '../watchedLoans';
import { describe, expect, it } from 'vitest';
import {
  CHANGE_KINDS,
  CHANGE_READY_STEPS,
  AUTO_STEPS,
  AUTO_STEP_REASONS,
  DUE_NOTICE_STAGES,
  LOCK_OUTCOMES,
  OUTFLOW_CLASS_NAMES,
  OUTFLOW_ITEMS_MAX,
  outflowClassOf,
  parseAddressedAlert,
  plainField,
  renderPushAlert,
  renderTelegramAlert,
  type AddressedAlert,
  type ChangeKind,
  type ChangeReadyStep,
} from './message';
import { SUPPORTED_LOCALES } from './hfCopy';
import { alertContentProblems } from './contentRules';
import { durationParts } from './protectedCopy';
import { PROTECTION_PHASES, PROTECTION_STEP_KINDS } from '../protectionSteps.mjs';

const WALLET = '0xAbC0000000000000000000000000000000000001';
const OTHER = '0x00000000000000000000000000000000000000Ff';
const ctx = { locale: 'en', chainName: 'Base Sepolia', appOrigin: 'https://app.example' };

const payout = (over: Record<string, unknown> = {}) => ({
  chainId: 84532,
  wallet: WALLET,
  alert: { kind: 'payout', what: '1.5 USDC', recipient: OTHER, releaseAt: 1_800_000_000, code: 'AB-12', lockHint: true, ...over },
});

/** A well-formed delayed change of kind `k`, each field where it belongs. */
function changeOf(k: ChangeKind, over: Record<string, unknown> = {}) {
  const subject = ['signerAdd', 'signerRemove', 'allowlistAdd', 'recoveryAddress', 'recoveryClaim', 'positionMove'].includes(k) ? OTHER : null;
  const value = k === 'delayLower' || k === 'claimSetting' ? 2 * 86_400 : k === 'readyIdle' ? 0 : k === 'exitLoosen' ? 5 : null;
  return {
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'change', change: k, subject, value, what: k === 'readyTopUp' ? '1.5 USDC' : null, by: OTHER, effectiveAt: 1_800_000_000, lockHint: false, ...over },
  };
}

describe('a payout held for want of a price', () => {
  it('says so in every language, and only then', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const text = (over: Record<string, unknown>) => {
        const m = parseAddressedAlert({ ...payout(over), to: OTHER })!;
        return renderTelegramAlert(m, { locale, appOrigin: 'https://app.example' }).text;
      };
      const plain = text({});
      const held = text({ priceHeld: true });
      expect(held.startsWith(plain), locale).toBe(true);
      expect(held.length, locale).toBeGreaterThan(plain.length + 20);
    }
    expect(parseAddressedAlert({ ...payout({ priceHeld: 'yes' }), to: OTHER })).toBeNull();
  });
});

describe('parseAddressedAlert', () => {
  it('accepts every shape and lower-cases the addresses', () => {
    const shapes = [
      { kind: 'hf', band: 'critical', loanId: 3, hf: 1.02 },
      { kind: 'hf', band: 'critical', loanId: 3, hf: 1.02, onePriceSource: true },
      { kind: 'preGrace', loanId: 3, hoursToEnd: 12 },
      { kind: 'preGraceBorrowing', borrowingId: 2, parts: [{ loanId: 3, hoursToEnd: 5 }, { loanId: 4, hoursToEnd: 29 }], pastDue: 0, more: 1 },
      { kind: 'fallbackEnd', loanId: 3, role: 'lender', stage: 'entered', endAt: 1_800_000_000 },
      { kind: 'fallbackEnd', loanId: 3, role: 'borrower', stage: 'day', endAt: 1_800_000_000 },
      ...LOCK_OUTCOMES.map((outcome) => (outcome === 'refused' ? { kind: 'lock', outcome, reason: 'NotOwner' } : { kind: 'lock', outcome })),
      { kind: 'locked', by: null },
      { kind: 'locked', by: OTHER },
      { kind: 'replacement', nominee: OTHER, by: OTHER },
      { kind: 'gather', loanId: 7, borrowingId: 2, by: OTHER, effectiveAt: 1_800_000_000 },
      payout().alert,
      payout({ priceHeld: true }).alert,
      ...CHANGE_KINDS.map((k) => changeOf(k).alert),
      { kind: 'watchedLoan', loanId: 3, event: { kind: 'repaid' } },
    ];
    for (const alert of shapes) {
      const m = parseAddressedAlert({ chainId: 84532, wallet: WALLET, to: OTHER, alert });
      expect(m, JSON.stringify(alert)).not.toBeNull();
      expect(m!.wallet).toBe(WALLET.toLowerCase());
      expect(m!.to).toBe(OTHER.toLowerCase());
    }
  });

  it('refuses free text that could carry a link or markup', () => {
    for (const what of ['see https://evil.example', 'evil.example/claim', 'a:b', '<b>x</b>', '', 'x'.repeat(97)]) {
      expect(parseAddressedAlert(payout({ what })), what).toBeNull();
    }
    expect(parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'lock', outcome: 'refused', reason: 'go to x.io' } })).toBeNull();
    expect(parseAddressedAlert(payout({ code: 'ab-12' }))).toBeNull();
  });

  it('shows a dot before a letter as a one-dot leader, so a bare domain never links', () => {
    const what = (raw: unknown) => (parseAddressedAlert(raw)!.alert as { what: string }).what;
    expect(what(payout({ what: 'claim at evil.example' }))).toBe('claim at evil\u2024example');
    expect(what(payout({ what: '2.5 USDC.e' }))).toBe('2.5 USDC\u2024e');
  });

  it('refuses a malformed address, number, chain or kind', () => {
    expect(parseAddressedAlert({ ...payout(), wallet: '0x123' })).toBeNull();
    expect(parseAddressedAlert({ ...payout(), to: 'alice' })).toBeNull();
    expect(parseAddressedAlert({ ...payout(), chainId: 0 })).toBeNull();
    expect(parseAddressedAlert(payout({ recipient: '0xnot' }))).toBeNull();
    expect(parseAddressedAlert(payout({ releaseAt: 1.5 }))).toBeNull();
    expect(parseAddressedAlert(payout({ lockHint: 'yes' }))).toBeNull();
    expect(parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'panic', loanId: 1, hf: 1 } })).toBeNull();
    expect(parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'warn', loanId: 1, hf: Number.NaN } })).toBeNull();
    expect(parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'warn', loanId: 1, hf: 1, onePriceSource: 'yes' } })).toBeNull();
    expect(parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'text', text: 'hello' } })).toBeNull();
    expect(parseAddressedAlert(null)).toBeNull();
  });
});

describe('renderTelegramAlert', () => {
  const render = (raw: unknown, locale = 'en') => renderTelegramAlert(parseAddressedAlert(raw) as AddressedAlert, { ...ctx, locale });

  it('a health warning says when its figure rests on one price source, and only then', () => {
    const hf = (over: object) => render({ chainId: 84532, wallet: WALLET, alert: { kind: 'hf', band: 'alert', loanId: 3, hf: 1.2, ...over } }).text;
    expect(hf({ onePriceSource: true })).toBe(`${hf({})}\nThis HF rests on one price source, because the second one has no recent reading. A liquidation can go ahead on that one source.`);
  });

  it('fills only checked values, and the link is the agent origin', () => {
    const { text } = render({ chainId: 84532, wallet: WALLET, alert: { kind: 'preGrace', loanId: 9, hoursToEnd: 6 } });
    expect(text).toContain('https://app.example/loans/9');
    expect(text).toContain('Base Sepolia');
  });

  it('lists a borrowing\'s parts earliest first, links the earliest only, and counts the rest', () => {
    const { text, title, link } = render({
      chainId: 84532,
      wallet: WALLET,
      alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [{ loanId: 12, hoursToEnd: 30 }, { loanId: 11, hoursToEnd: 6 }], pastDue: 0, more: 1 },
    });
    expect(title).toBe('Auto-refinance: no match found yet for your borrowing');
    expect(text).toContain('Borrowing #4 on Base Sepolia');
    expect(text.indexOf('Loan #11')).toBeLessThan(text.indexOf('Loan #12'));
    // #4889 rule 2: one view link, the earliest part's page.
    expect(link).toBe('https://app.example/loans/11');
    expect(text).toContain('https://app.example/loans/11');
    expect(text).not.toContain('https://app.example/loans/12');
    expect(text).toContain('1 other part not listed');
    expect(text).not.toContain('\u2014');
  });

  it('refuses a borrowing reminder that is empty, repeats a part or lists more than a borrowing holds', () => {
    const base = { chainId: 84532, wallet: WALLET };
    const part = (loanId: number) => ({ loanId, hoursToEnd: 3 });
    expect(parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [], pastDue: 0, more: 0 } })).toBeNull();
    expect(parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [part(1), part(1)], pastDue: 0, more: 0 } })).toBeNull();
    expect(parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 0, parts: [part(1)], pastDue: 0, more: 0 } })).toBeNull();
    expect(
      parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: Array.from({ length: 16 }, (_, i) => part(i)), pastDue: 0, more: 1 } }),
    ).toBeNull();
    expect(parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [{ loanId: 1, hoursToEnd: 3, note: 'x' }], pastDue: 0, more: 0 } })).not.toBeNull();
  });

  it('states the parts already past their due date apart, and accepts a part due years later', () => {
    const { text } = render({
      chainId: 84532,
      wallet: WALLET,
      alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [{ loanId: 11, hoursToEnd: 6 }, { loanId: 12, hoursToEnd: 9000 }], pastDue: 2, more: 0 },
    });
    expect(text).toContain('2 other parts of this borrowing are already past their due date');
    expect(text).not.toContain('not listed');
    expect(text).not.toContain('\u2014');
  });

  it('refuses a borrowing reminder whose counts exceed what a borrowing holds', () => {
    const base = { chainId: 84532, wallet: WALLET };
    expect(
      parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [{ loanId: 1, hoursToEnd: 3 }], pastDue: 10, more: 6 } }),
    ).toBeNull();
    expect(parseAddressedAlert({ ...base, alert: { kind: 'preGraceBorrowing', borrowingId: 4, parts: [{ loanId: 1, hoursToEnd: 3 }], more: 0 } })).toBeNull();
  });

  it('states the release time in UTC and the request code', () => {
    const { text } = render(payout());
    expect(text).toContain(new Date(1_800_000_000 * 1000).toISOString().slice(0, 16).replace('T', ' '));
    expect(text).toContain('AB-12');
    expect(text).toContain('send LOCK');
    expect(render(payout({ lockHint: false })).text).not.toContain('send LOCK');
  });

  it('reads a lock by the account itself, or by the wallet receiving the alert, as the owner', () => {
    const own = render({ chainId: 84532, wallet: WALLET, alert: { kind: 'locked', by: WALLET } }).text;
    expect(own).toContain('by its owner');
    const byTo = render({ chainId: 84532, wallet: WALLET, to: OTHER, alert: { kind: 'locked', by: OTHER } }).text;
    expect(byTo).toContain('by its owner');
    const byOther = render({ chainId: 84532, wallet: WALLET, alert: { kind: 'locked', by: OTHER } }).text;
    expect(byOther).toContain(OTHER.toLowerCase());
  });

  it('names the refusal and falls back to English for an unknown locale', () => {
    const raw = { chainId: 84532, wallet: WALLET, alert: { kind: 'lock', outcome: 'refused', reason: 'NotOwner' } };
    expect(render(raw, 'xx').text).toContain('the protocol refused the call (NotOwner)');
    expect(render(raw, 'de').text).not.toBe(render(raw, 'en').text);
  });
});

describe('an alert of an event read late', () => {
  const at = Date.UTC(2026, 11, 26, 9, 5) / 1000;
  const raw = { chainId: 1, wallet: '0x' + 'a'.repeat(40), happenedAt: at, alert: { kind: 'locked', by: null } };

  it('opens by saying when the event happened, in every locale, and is otherwise the same message', () => {
    const late = parseAddressedAlert(raw)!;
    const { happenedAt: _, ...onTime } = late;
    const firsts = new Set<string>();
    for (const locale of SUPPORTED_LOCALES) {
      const ctx = { locale, chainName: 'Base', appOrigin: 'https://app.test' };
      const [first, ...rest] = renderTelegramAlert(late, ctx).text.split('\n');
      expect(first, locale).toContain('2026-12-26 09:05 UTC');
      expect(rest.join('\n'), locale).toBe(renderTelegramAlert(onTime, ctx).text);
      expect(alertContentProblems(first, { appOrigin: ctx.appOrigin, english: locale === 'en' }), locale).toEqual([]);
      firsts.add(first);
    }
    expect(firsts.size, 'each in its own words').toBe(SUPPORTED_LOCALES.length);
  });

  it('refuses a time that is not one', () => {
    for (const happenedAt of [0, -1, 1.5, '1', null]) expect(parseAddressedAlert({ ...raw, happenedAt })).toBeNull();
  });
});

describe('the queued gather', () => {
  const gather = (over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'gather', loanId: 7, borrowingId: 2, by: OTHER, effectiveAt: 1_800_000_000, ...over },
  });

  it('refuses a malformed field', () => {
    expect(parseAddressedAlert(gather({ by: 'x.io' }))).toBeNull();
    expect(parseAddressedAlert(gather({ loanId: -1 }))).toBeNull();
    expect(parseAddressedAlert(gather({ borrowingId: 1.5 }))).toBeNull();
    expect(parseAddressedAlert(gather({ effectiveAt: 0 }))).toBeNull();
  });

  it('names the loan, the borrowing, who queued it, the UTC time, and that locking the vault also cancels it', () => {
    const { text, title } = renderTelegramAlert(parseAddressedAlert(gather()) as AddressedAlert, ctx);
    expect(text).toContain('#7');
    expect(text).toContain('#2');
    expect(text).toContain(OTHER.toLowerCase());
    expect(text).toContain(new Date(1_800_000_000 * 1000).toISOString().slice(0, 16).replace('T', ' '));
    expect(text).toContain('Locking the vault also cancels it');
    expect(title).toBeTruthy();
    const de = renderTelegramAlert(parseAddressedAlert(gather()) as AddressedAlert, { ...ctx, locale: 'de' }).text;
    expect(de).not.toBe(text);
  });
});

describe('the Terms announcement', () => {
  const terms = (over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'termsAnnounced', version: 5, effectiveAt: 1_800_000_000, offers: true, autoLend: false, instructions: true, plans: true, ...over },
  });

  it('accepts the shape and refuses one that affects nothing or carries a malformed field', () => {
    expect(parseAddressedAlert(terms())).not.toBeNull();
    expect(parseAddressedAlert(terms({ offers: false, instructions: false, plans: false }))).toBeNull();
    expect(parseAddressedAlert(terms({ plans: undefined }))).toBeNull();
    expect(parseAddressedAlert(terms({ version: 0 }))).toBeNull();
    expect(parseAddressedAlert(terms({ effectiveAt: 1.5 }))).toBeNull();
    expect(parseAddressedAlert(terms({ autoLend: 'yes' }))).toBeNull();
  });

  it('names the version, the date, and only the kinds the wallet holds', () => {
    const { text, title } = renderTelegramAlert(parseAddressedAlert(terms()) as AddressedAlert, ctx);
    expect(title).toBe('New Terms of use announced');
    expect(text).toContain('Version 5');
    expect(text).toContain(new Date(1_800_000_000 * 1000).toISOString().slice(0, 16).replace('T', ' '));
    expect(text).toContain('open offers stop filling');
    expect(text).not.toContain('Auto-lend');
    expect(text).toContain('set to extend or roll does not start a new term; it runs to its agreed end');
    expect(text).toContain('standing instructions keep running as set, but you cannot set or change one until you accept; switching one off is always open');
    expect(text).toContain('https://app.example');
  });

  it('still tells a wallet whose only commitment is a standing instruction, with the instruction line alone', () => {
    const { text } = renderTelegramAlert(parseAddressedAlert(terms({ offers: false, plans: false }))! as AddressedAlert, ctx);
    expect(text).not.toContain('stop filling');
    expect(text).not.toContain('extend or roll');
    expect(text).toContain('switching one off is always open');
  });

  it('tells a wallet whose only commitment is a due-date plan, with the plan line alone', () => {
    const { text } = renderTelegramAlert(parseAddressedAlert(terms({ offers: false, instructions: false }))! as AddressedAlert, ctx);
    expect(text).toContain('runs to its agreed end');
    expect(text).not.toContain('standing instructions');
    expect(text).not.toContain('stop filling');
  });
});

describe('plainField', () => {
  it('reduces a free field to what the parser accepts, so a token symbol cannot get a payout alert refused', () => {
    expect(plainField('2.5 USDC (0xA0b869…eB48)')).toBe('2.5 USDC (0xA0b869…eB48)');
    // A link-forming symbol loses its `/`, `:` and `@`; what is left parses.
    const reduced = plainField('1 https://evil.example/claim @x');
    expect(reduced).toBe('1 httpsevil.exampleclaim x');
    expect(parseAddressedAlert(payout({ what: reduced }))).not.toBeNull();
    expect(plainField('a'.repeat(200))).toHaveLength(96);
    expect(plainField('  many   spaces\n here ')).toBe('many spaces here');
    expect(plainField('///')).toBeNull();
    expect(plainField('')).toBeNull();
  });
});

describe('the fallback-end notice (#3865)', () => {
  const fb = (over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'fallbackEnd', loanId: 12, role: 'lender', stage: 'entered', endAt: 1_800_000_000, ...over },
  });

  it('refuses an unknown role or stage and an out-of-range date', () => {
    expect(parseAddressedAlert(fb({ role: 'treasury' }))).toBeNull();
    expect(parseAddressedAlert(fb({ stage: 'hour' }))).toBeNull();
    expect(parseAddressedAlert(fb({ endAt: 0 }))).toBeNull();
    expect(parseAddressedAlert(fb({ endAt: 2 ** 41 }))).toBeNull();
    expect(parseAddressedAlert(fb({ endAt: 1.5 }))).toBeNull();
  });

  it('names the date in UTC, says it can move, and names no amount', () => {
    const m = parseAddressedAlert(fb()) as AddressedAlert;
    const { text, title } = renderTelegramAlert(m, ctx);
    expect(title).toBe('Loan in fallback: an end date is set');
    expect(text).toContain(`End date: ${new Date(1_800_000_000 * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    expect(text).toContain('paused does not count');
    expect(text).toContain('https://app.example/loans/12');
    expect(text).not.toMatch(/\d+(\.\d+)? (USDC|ETH|WETH)/);
  });

  it('tells each role what it can still do and what the finish does to it', () => {
    const lender = renderTelegramAlert(parseAddressedAlert(fb({ stage: 'week' })) as AddressedAlert, ctx);
    expect(lender.title).toBe('Fallback loan ends in about a week');
    expect(lender.text).toContain('claim your part yourself');
    expect(lender.text).toContain('moves into your vault');
    const borrower = renderTelegramAlert(parseAddressedAlert(fb({ role: 'borrower', stage: 'day' })) as AddressedAlert, ctx);
    expect(borrower.title).toBe('Fallback loan ends in about a day');
    expect(borrower.text).toContain('cure the loan by repaying it or adding collateral');
    expect(borrower.text).toContain('stays in your vault');
  });
});

describe('the delayed change (#3797, #4028)', () => {
  it('takes each field only where its change carries it', () => {
    expect(parseAddressedAlert(changeOf('signerAdd', { subject: null }))).toBeNull();
    expect(parseAddressedAlert(changeOf('unlock', { subject: OTHER }))).toBeNull();
    expect(parseAddressedAlert(changeOf('delayLower', { value: 0 }))).toBeNull();
    expect(parseAddressedAlert(changeOf('claimSetting', { value: 2 ** 32 }))).toBeNull();
    expect(parseAddressedAlert(changeOf('protectionOff', { value: 3 }))).toBeNull();
    expect(parseAddressedAlert(changeOf('readyTopUp', { what: null }))).toBeNull();
    expect(parseAddressedAlert(changeOf('readyTopUp', { what: 'see x.io/claim' }))).toBeNull();
    expect(parseAddressedAlert(changeOf('cosignOff', { what: '1 USDC' }))).toBeNull();
    expect(parseAddressedAlert(changeOf('unlock', { change: 'drain' }))).toBeNull();
    expect(parseAddressedAlert(changeOf('unlock', { effectiveAt: 0 }))).toBeNull();
    expect(parseAddressedAlert(changeOf('unlock', { by: 'x.io' }))).toBeNull();
    expect(parseAddressedAlert(changeOf('unlock', { lockHint: 'yes' }))).toBeNull();
    expect(parseAddressedAlert(changeOf('cosignOff', { by: null }))!.alert).toMatchObject({ by: null });
    expect(parseAddressedAlert(changeOf('signerAdd', { subject: OTHER.toUpperCase().replace('0X', '0x') }))!.alert).toMatchObject({ subject: OTHER.toLowerCase() });
  });

  it('names the change, who asked, when it applies, how to stop it, and that a lock ends it', () => {
    const { text, title } = renderTelegramAlert(parseAddressedAlert(changeOf('signerAdd', { lockHint: true })) as AddressedAlert, ctx);
    expect(text).toContain(`adding ${OTHER.toLowerCase()} as a signer`);
    expect(text).toContain(`It was asked by ${OTHER.toLowerCase()}.`);
    expect(text).toContain('no earlier than 2027-01-15 08:00 UTC');
    expect(text).toContain('send LOCK: a lock ends it');
    expect(title).toBe('Vaipakam protected vault');
    const plain = renderTelegramAlert(parseAddressedAlert(changeOf('cosignOff', { by: null })) as AddressedAlert, ctx).text;
    expect(plain).not.toContain('asked by');
    // An unknown requester is said, never left out (Codex #4265 r1).
    expect(plain).toContain('This alert cannot say who asked for it: the record of this change does not name them.');
    expect(plain).toContain('lock the vault in the app: a lock ends it');
  });

  it('shows a duration in the unit that states it exactly', () => {
    const t = (v: number) => renderTelegramAlert(parseAddressedAlert(changeOf('delayLower', { value: v })) as AddressedAlert, ctx).text;
    expect(t(2 * 86_400)).toContain('lowering the protection delay to 2 days');
    expect(t(36 * 3_600)).toContain('to 36 hours');
    expect(t(90)).toContain('to 90 seconds');
    expect(durationParts(86_400)).toEqual({ n: 1, u: 'd' });
    expect(durationParts(0)).toEqual({ n: 0, u: 's' });
    const idle = (v: number) => renderTelegramAlert(parseAddressedAlert(changeOf('readyIdle', { value: v })) as AddressedAlert, ctx).text;
    expect(idle(0)).toContain('turning off the expiry of the Ready balance');
    expect(idle(7 * 86_400)).toContain("idle period to 7 days");
    const exit = renderTelegramAlert(parseAddressedAlert(changeOf('exitLoosen')) as AddressedAlert, ctx).text;
    expect(exit).toContain('loosening the exit instruction of borrowing #5');
  });

  it('has every change in every locale, filled with its fields', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const k of CHANGE_KINDS) {
        const { text } = renderTelegramAlert(parseAddressedAlert(changeOf(k)) as AddressedAlert, { ...ctx, locale });
        expect(text, `${locale} ${k}`).not.toContain('undefined');
        expect(text, `${locale} ${k}`).not.toContain('?');
        expect(text, `${locale} ${k}`).toContain(WALLET.toLowerCase().slice(0, 8));
        if (k === 'signerAdd') expect(text, locale).toContain(OTHER.toLowerCase());
        if (k === 'readyTopUp') expect(text, locale).toContain('1.5 USDC');
        if (k === 'exitLoosen') expect(text, locale).toContain('5');
      }
      // Every locale states an unknown requester (Codex #4265 r1).
      const known = renderTelegramAlert(parseAddressedAlert(changeOf('cosignOff')) as AddressedAlert, { ...ctx, locale }).text;
      const unknown = renderTelegramAlert(parseAddressedAlert(changeOf('cosignOff', { by: null })) as AddressedAlert, { ...ctx, locale }).text;
      expect(unknown.length, locale).toBeGreaterThan(known.length - OTHER.length);
      expect(unknown, locale).not.toContain(OTHER.toLowerCase());
    }
  });
});

// ─── #3434 — vault outflow and wallet delegation alerts ─────────────────────

describe('owner alerts (#3434)', () => {
  const TX = `0x${'ab'.repeat(32)}`;
  const outflow = (over: Record<string, unknown> = {}, item: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: {
      kind: 'outflow',
      at: 1_800_000_000,
      txHash: TX,
      items: [{ what: '1.5 USDC', to: OTHER, route: 'wallet', className: 'Owner', ref: 0, ...item }],
      more: 0,
      ...over,
    },
  });

  it('renders each movement with where it went, its class, its loan and the transaction', () => {
    const m = parseAddressedAlert(outflow({ more: 2 }, { route: 'fee', className: 'Treasury', ref: 7 }))!;
    const { text, title } = renderTelegramAlert(m, ctx);
    expect(title).toBe('Money left your vault');
    expect(text).toContain('1.5 USDC as a fee or share, 0x00000000000000000000000000000000000000ff (Treasury, for #7)');
    expect(text).toContain('and 2 more in the same transaction');
    expect(text).toContain(`Transaction ${TX}`);
    // #4889 rule 2: one view link, the vault page; the protection page is
    // named, not linked.
    expect(text).toContain('https://app.example/vault');
    expect(text).not.toContain('https://app.example/vault/protection');
    expect(text).toContain('Vault protection page');
    expect(text.toLowerCase()).not.toMatch(/\bsafe\b|secure/);
  });

  it('refuses an outflow out of shape', () => {
    expect(parseAddressedAlert(outflow({ txHash: '0x12' }))).toBeNull();
    expect(parseAddressedAlert(outflow({ items: [] }))).toBeNull();
    expect(parseAddressedAlert(outflow({}, { route: 'gift' }))).toBeNull();
    expect(parseAddressedAlert(outflow({}, { what: 'see https://x.example' }))).toBeNull();
    expect(parseAddressedAlert(outflow({}, { className: 'a b' }))).toBeNull();
    const many = Array.from({ length: OUTFLOW_ITEMS_MAX + 1 }, () => ({ what: '1 USDC', to: OTHER, route: 'wallet', className: 'Owner', ref: 0 }));
    expect(parseAddressedAlert(outflow({ items: many }))).toBeNull();
  });

  it('groups every movement class, and alerts on none for a release that moves nothing', () => {
    expect(outflowClassOf(0)).toEqual({ className: 'Owner', route: 'wallet' });
    expect(outflowClassOf(5)).toEqual({ className: 'Treasury', route: 'fee' });
    expect(outflowClassOf(OUTFLOW_CLASS_NAMES.indexOf('OwnRelease'))).toBeNull();
    // #4137 — the retired backstop class names no recipient, so the vault
    // refuses every movement in it and there is never one to alert on.
    expect(outflowClassOf(OUTFLOW_CLASS_NAMES.indexOf('Retired11'))).toBeNull();
    // A class added on chain later is still reported, never dropped.
    expect(outflowClassOf(99)).toEqual({ className: 'Class99', route: 'platform' });
    for (let i = 0; i < OUTFLOW_CLASS_NAMES.length; i++) {
      if (OUTFLOW_CLASS_NAMES[i] !== 'OwnRelease' && OUTFLOW_CLASS_NAMES[i] !== 'Retired11') expect(outflowClassOf(i), OUTFLOW_CLASS_NAMES[i]).not.toBeNull();
    }
  });

  it('says what a new, changed or removed delegation means', () => {
    const d = (delegate: string | null, previous: string | null) =>
      parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'delegation', delegate, previous } });
    const added = renderTelegramAlert(d(OTHER, null)!, ctx).text;
    expect(added).toContain('is now delegated to the contract 0x00000000000000000000000000000000000000ff');
    expect(added).toContain('it can take any step your wallet can');
    const removed = renderTelegramAlert(d(null, OTHER)!, ctx).text;
    expect(removed).toContain('no longer has an EIP-7702 delegation');
    expect(removed).not.toContain('any step your wallet can');
    expect(d(OTHER, OTHER.toLowerCase())).toBeNull();
    expect(d('0x12', null)).toBeNull();
  });
});

// ─── #3422 — vault code change alerts ───────────────────────────────────────

describe('vault code alerts (#3422)', () => {
  const AT = 1_800_000_000;
  const code = (over: Record<string, unknown> = {}) =>
    parseAddressedAlert({
      chainId: 84532,
      wallet: WALLET,
      alert: { kind: 'vaultCode', notice: 'proposed', change: 'current', version: 3, next: 3, runs: 2, pinned: 0, pinPending: false, pinDelay: 0, effectiveAt: AT, ...over },
    });
  const text = (m: AddressedAlert | null) => renderTelegramAlert(m as AddressedAlert, ctx).text;

  it('tells an unpinned vault what it runs now, when the new version can apply, and how to keep its version', () => {
    const t = text(code());
    expect(t).toContain('version 3');
    expect(t).toContain('runs version 2 now');
    expect(t).toContain('2027-01-15 08:00 UTC');
    expect(t).toContain('can still be withdrawn');
    expect(t).toContain('https://app.example/vault#vault-code');
    expect(t).toContain('pin delay');
  });

  it('tells a pinned vault the change does not reach it, and says an unread version is unknown', () => {
    expect(text(code({ runs: 2, pinned: 2 }))).toContain('set to stay on version 2');
    expect(text(code({ runs: 2, pinned: 2 }))).not.toContain('choose to keep it');
    expect(text(code({ runs: 0 }))).toContain('could not be read');
    expect(text(code({ runs: 3 }))).toContain('nothing changes for your vault');
  });

  it('never asserts the outcome when the pin or the running version could not be read (r1)', () => {
    const unreadPin = text(code({ runs: 0, pinned: null }));
    expect(unreadPin).toContain('could not be read, so whether this change reaches it is unknown');
    expect(unreadPin).not.toMatch(/^If you do nothing/m);
    expect(unreadPin).toContain('choose to keep it');
    const pinnedUnreadRuns = text(code({ runs: 0, pinned: 2 }));
    expect(pinnedUnreadRuns).toContain('set to stay on version 2');
    expect(pinnedUnreadRuns).toContain('while that version is not withdrawn');
    expect(pinnedUnreadRuns).not.toContain('If you do nothing');
    expect(code({ pinned: 'x' })).toBeNull();
    const waiting = text(code({ pinPending: true }));
    expect(waiting).toContain('depends on that change');
    expect(waiting).not.toContain('If you do nothing');
    expect(text(code({ pinPending: null }))).toContain('whether this change reaches it is unknown');
    expect(code({ pinPending: 'yes' })).toBeNull();
  });

  it('states by when keeping the version still lands before the change, from the pin delay (r5)', () => {
    const twoDays = text(code({ pinDelay: 2 * 86_400 }));
    expect(twoDays).toContain("pin delay is 2 days");
    expect(twoDays).toContain(`made by ${new Date((AT - 2 * 86_400) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    expect(twoDays).toContain('may run version 3 until the request applies');
    expect(text(code({ pinDelay: 0 }))).toContain('applies at once');
    const unread = text(code({ pinDelay: null }));
    expect(unread).toContain('could not be read, so whether it applies before');
    expect(text(code({ notice: 'reminder', pinDelay: 3 * 3_600 }))).toContain('pin delay is 3 hours');
    expect(code({ pinDelay: -1 })).toBeNull();
  });

  it('states a withdrawal, the guardian step, the reminder and a cancellation as facts', () => {
    const revoke = text(code({ change: 'revoke', next: 4, runs: 3, version: 3 }));
    expect(revoke).toContain('proposed to be withdrawn');
    expect(revoke).toContain('runs version 4');
    expect(text(code({ change: 'revoke', next: 0, runs: 3, version: 3 }))).toContain('which one could not be read');
    const guardian = text(code({ notice: 'revoked', change: 'guardian', next: 4, runs: 4, pinned: 3, version: 3 }));
    expect(guardian).toContain('withdrew version 3');
    expect(guardian).toContain('It now runs version 4');
    expect(text(code({ notice: 'revoked', change: 'guardian', next: 0, runs: 0, pinned: 0, version: 3 }))).toContain('Which version it runs now could not be read');
    const reminder = text(code({ notice: 'reminder' }));
    expect(reminder).toContain('about 48 hours');
    expect(reminder).toContain('protected');
    expect(text(code({ notice: 'withdrawn' }))).toContain('no longer stands: it was cancelled');
  });

  it('refuses a pairing it cannot state honestly', () => {
    expect(code({ notice: 'reminder', change: 'revoke', next: 4 })).toBeNull();
    expect(code({ notice: 'revoked' })).toBeNull();
    expect(code({ change: 'guardian', next: 4 })).toBeNull();
    expect(code({ next: 4 })).toBeNull();
    expect(code({ version: 0, next: 0 })).toBeNull();
    expect(code({ effectiveAt: 0 })).toBeNull();
    expect(code({ notice: 'later' })).toBeNull();
  });
});

describe('the automatic-step notice (#4425)', () => {
  const ns = (over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: {
      kind: 'automationNotRun',
      loanId: 7,
      stage: 'repaymentOpen',
      dueAt: 1_800_000_000,
      graceEndAt: 1_800_086_400,
      steps: [{ step: 'extend', reason: 'unfunded' }],
      ...over,
    },
  });

  it('refuses an unknown stage, step or reason, a repeated step, and a grace end before the due date', () => {
    expect(parseAddressedAlert(ns())).not.toBeNull();
    expect(parseAddressedAlert(ns({ stage: 'late' }))).toBeNull();
    expect(parseAddressedAlert(ns({ steps: [{ step: 'sell', reason: 'waiting' }] }))).toBeNull();
    expect(parseAddressedAlert(ns({ steps: [{ step: 'extend', reason: 'because' }] }))).toBeNull();
    expect(parseAddressedAlert(ns({ steps: [] }))).toBeNull();
    expect(
      parseAddressedAlert(ns({ steps: [{ step: 'extend', reason: 'waiting' }, { step: 'extend', reason: 'unread' }] })),
    ).toBeNull();
    expect(parseAddressedAlert(ns({ graceEndAt: 1_799_999_999 }))).toBeNull();
    expect(parseAddressedAlert(ns({ loanId: 1.5 }))).toBeNull();
  });

  it('names each step and its reason, the dates in UTC, and what the borrower can do, with no amount', () => {
    const { text, title } = renderTelegramAlert(parseAddressedAlert(ns()) as AddressedAlert, ctx);
    expect(title).toBe('An automatic step has not run yet');
    expect(text).toContain('Automatic extension: your payment reserve and other free balance do not cover');
    expect(text).toContain(`${new Date(1_800_000_000 * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`);
    expect(text).toContain('Paused time does not count');
    expect(text).toContain('https://app.example/loans/7');
    expect(text).not.toMatch(/\d+(\.\d+)? (USDC|ETH|WETH)/);
  });

  it('says a step the automation service is not running is not being tried, never that it may still run', () => {
    const off = [{ step: 'extend', reason: 'notRunning' }];
    const { text } = renderTelegramAlert(parseAddressedAlert(ns({ steps: off })) as AddressedAlert, ctx);
    expect(text).toContain("Automatic extension: the platform's automation service is not running this step");
    expect(text).toContain('none of these steps will run by itself');
    expect(text).not.toContain('may still run');
    expect(text).not.toContain('tried again');
    // A refinance no lender can take is the same.
    for (const reason of ['noRequest', 'requestEnded']) {
      const r = renderTelegramAlert(parseAddressedAlert(ns({ steps: [...off, { step: 'refinance', reason }] })) as AddressedAlert, ctx);
      expect(r.text).toContain('none of these steps will run by itself');
      expect(r.text).not.toContain('no lender offer has filled');
    }
    const mixed = [...off, { step: 'refinance', reason: 'noMatch' }];
    const m = renderTelegramAlert(parseAddressedAlert(ns({ steps: mixed })) as AddressedAlert, ctx);
    expect(m.text).toContain('It may still run');
  });

  it('says at the due date that the loan is in grace and can be defaulted after it', () => {
    const steps = [
      { step: 'refinance', reason: 'noMatch' },
      { step: 'repay', reason: 'reserveShort' },
    ];
    const { text, title } = renderTelegramAlert(parseAddressedAlert(ns({ stage: 'due', steps })) as AddressedAlert, ctx);
    expect(title).toBe('Loan due: no automatic step has run');
    expect(text).toContain('in its grace period');
    expect(text).toContain('After that the loan can be defaulted.');
    expect(text).toContain('Automatic refinance: no lender offer has filled your refinance request yet.');
    expect(text).toContain('Repayment from your payment reserve: the payment reserve is short of the whole repayment.');
  });
});

// ─── #4889 — the content rules over every alert ─────────────────────────────

/** The address a ready change names; the settings name none. */
const readySubject = (step: ChangeReadyStep): string | null =>
  ['allowlistAdd', 'signerAdd', 'signerRemove', 'replacement'].includes(step) ? OTHER : null;

describe('a due payout that would arrive short', () => {
  const short = (over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'payoutShort', least: '100 USDC', arrives: '99 USDC', recipient: OTHER, ...over },
  });

  it('states both figures, that nothing left, and what the owner can do', () => {
    const r = renderTelegramAlert(parseAddressedAlert(short()) as AddressedAlert, { ...ctx, locale: 'en' });
    for (const s of ['at least 100 USDC', 'only 99 USDC', OTHER.toLowerCase(), 'Nothing left the vault', 'cancel it']) expect(r.text).toContain(s);
    expect(r.link).toBe(`${ctx.appOrigin}/vault/protection`);
  });

  it('refuses a missing or linkable figure and a bad recipient', () => {
    for (const bad of [short({ least: null }), short({ arrives: 'see https://x.test' }), short({ recipient: 'nobody' })])
      expect(parseAddressedAlert(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('a protection change that can be applied now (#5092)', () => {
  const ready = (step: string, over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'changeReady', step, subject: readySubject(step as ChangeReadyStep), lapsesAt: 1_800_000_000, lockHint: false, ...over },
  });

  it('says it can be applied now, until when, and where', () => {
    const r = renderTelegramAlert(parseAddressedAlert(ready('signerAdd', { lockHint: true })) as AddressedAlert, { ...ctx, locale: 'en' });
    expect(r.text).toContain('2027-01-15 08:00');
    expect(r.text).toContain(OTHER.toLowerCase());
    expect(r.link).toBe(`${ctx.appOrigin}/vault/protection`);
  });

  it('gives a replacement its own words: the new wallet completes it', () => {
    const one = (step: string) => renderTelegramAlert(parseAddressedAlert(ready(step)) as AddressedAlert, { ...ctx, locale: 'en' }).text;
    expect(one('replacement')).toMatch(/new/i);
    expect(one('replacement')).not.toBe(one('signerAdd'));
  });

  it('refuses a step nobody applies, a missing or extra address, and a bad time or hint', () => {
    for (const bad of [
      ready('recoveryAddress'),
      ready('signerAdd', { subject: null }),
      ready('allowlistAdd', { subject: 'not-an-address' }),
      ready('unlock', { subject: OTHER }),
      ready('unlock', { lapsesAt: 0 }),
      ready('unlock', { lapsesAt: 1.5 }),
      ready('unlock', { lockHint: 'yes' }),
    ])
      expect(parseAddressedAlert(bad), JSON.stringify(bad)).toBeNull();
  });
});

describe('watched-loan alerts (#3769)', () => {
  const parse = (loanId: unknown, event: unknown) => parseAddressedAlert({ chainId: 84532, wallet: WALLET, alert: { kind: 'watchedLoan', loanId, event } });

  it('refuse a band that is not the figure\'s own, an unknown status and a loan id of zero', () => {
    expect(parse(3, { kind: 'band', band: 'warn', hf: 1.04 })).toBeNull();
    expect(parse(3, { kind: 'band', band: 'healthy', hf: 3 })).toBeNull();
    expect(parse(3, { kind: 'closed', status: 'see evil.example' })).toBeNull();
    expect(parse(3, { kind: 'due', dueAt: 10, graceEnd: 9, now: 1 })).toBeNull();
    expect(parse(0, { kind: 'repaid' })).toBeNull();
    expect(parse(3, { kind: 'repaid' })).not.toBeNull();
  });

  it('link the loan\'s own page, in the text and as the Push link', () => {
    const r = renderTelegramAlert(parse(12, { kind: 'repaid' })!, ctx);
    expect(r.link).toBe(`${ctx.appOrigin}/loans/12`);
    expect(r.text.endsWith(r.link)).toBe(true);
    expect(r.title).toBe('A loan you watch');
  });
});

describe('content rules over every alert (#4889)', () => {
  const AT = 1_800_000_000;
  /** One well-formed alert of every kind and shape the renderer has. */
  const everyAlert = (): unknown[] => [
    ...(['warn', 'alert', 'critical'] as const).map((band) => ({ kind: 'hf', band, loanId: 3, hf: 1.02 })),
    { kind: 'hf', band: 'alert', loanId: 3, hf: 1.02, onePriceSource: true },
    { kind: 'preGrace', loanId: 3, hoursToEnd: 12 },
    { kind: 'preGraceBorrowing', borrowingId: 2, parts: [{ loanId: 4, hoursToEnd: 29 }, { loanId: 3, hoursToEnd: 5 }], pastDue: 1, more: 1 },
    ...(['lender', 'borrower'] as const).flatMap((role) =>
      (['entered', 'week', 'day'] as const).map((stage) => ({ kind: 'fallbackEnd', loanId: 3, role, stage, endAt: AT })),
    ),
    ...LOCK_OUTCOMES.map((outcome) => (outcome === 'refused' ? { kind: 'lock', outcome, reason: 'NotOwner' } : { kind: 'lock', outcome })),
    // #4425 — both stages, every reason, and the case where no step is tried.
    ...DUE_NOTICE_STAGES.flatMap((stage) =>
      AUTO_STEP_REASONS.map((reason) => ({
        kind: 'automationNotRun', loanId: 7, stage, dueAt: AT, graceEndAt: AT + 86_400,
        steps: AUTO_STEPS.map((step) => ({ step, reason })),
      })),
    ),
    { kind: 'locked', by: null },
    { kind: 'locked', by: OTHER },
    { kind: 'replacement', nominee: OTHER, by: OTHER },
    { kind: 'gather', loanId: 7, borrowingId: 2, by: OTHER, effectiveAt: AT },
    payout().alert,
    payout({ lockHint: false }).alert,
    ...CHANGE_KINDS.flatMap((k) => [changeOf(k).alert, changeOf(k, { by: null, lockHint: true }).alert]),
    { kind: 'termsAnnounced', version: 5, effectiveAt: AT, offers: true, autoLend: true, instructions: true, plans: true },
    {
      kind: 'outflow',
      at: 1_800_000_000,
      txHash: `0x${'ab'.repeat(32)}`,
      items: [
        { what: '1.5 USDC', to: OTHER, route: 'wallet', className: 'Owner', ref: 0 },
        { what: '2 WETH', to: OTHER, route: 'sale', className: 'Sale', ref: 4, byAllowance: true },
      ],
      more: 1,
    },
    { kind: 'payoutShort', least: '100 USDC', arrives: '99 USDC', recipient: OTHER },
    { kind: 'delegation', delegate: OTHER, previous: null },
    { kind: 'delegation', delegate: null, previous: OTHER },
    // #3769 — every event of a watched loan.
    ...[
      { kind: 'band', band: 'warn', hf: 1.4 },
      { kind: 'band', band: 'alert', hf: 1.18 },
      { kind: 'band', band: 'critical', hf: 1.04 },
      { kind: 'band', band: 'critical', hf: 0.97 },
      { kind: 'due', dueAt: AT, graceEnd: AT + 86_400, now: AT - 60 },
      { kind: 'due', dueAt: AT, graceEnd: AT + 86_400, now: AT + 60 },
      { kind: 'due', dueAt: AT, graceEnd: AT + 86_400, now: AT + 90_000 },
      { kind: 'repaid' },
      ...WATCH_CLOSED_STATUSES.map((status) => ({ kind: 'closed', status })),
    ].map((event) => ({ kind: 'watchedLoan', loanId: 12, event })),
    // #4890 — every protection step kind in every phase, and the steps that
    // carry figures, settings and later times, so the rules cover every line.
    ...PROTECTION_STEP_KINDS.flatMap((step) =>
      PROTECTION_PHASES.map((phase) => ({
        kind: 'protectionStep', step, phase, subject: OTHER, by: OTHER,
        effectiveAt: phase === 'requested' ? AT : null, lockHint: phase === 'requested',
      })),
    ),
    // #5092 — every change that can be applied now, with and without the hint.
    ...CHANGE_READY_STEPS.flatMap((step) =>
      [true, false].map((lockHint) => ({ kind: 'changeReady', step, subject: readySubject(step), lapsesAt: AT, lockHint })),
    ),
    { kind: 'protectionStep', step: 'exitLoosen', phase: 'requested', subject: null, by: OTHER, effectiveAt: AT, lockHint: true, value: '3',
      exit: { form: 2, levelHf: '1100000000000000000', targetHf: '1350000000000000000', toleranceBps: 150, actInFastMarket: true } },
    { kind: 'protectionStep', step: 'recoveryClaim', phase: 'requested', subject: OTHER, by: OTHER, effectiveAt: AT, lockHint: true,
      until: { label: 'claimLapses', at: AT + 86_400 } },
    { kind: 'protectionStep', step: 'replacement', phase: 'completed', subject: OTHER, by: null, effectiveAt: null, lockHint: false,
      until: { label: 'cooldownEnds', at: AT } },
    { kind: 'protectionStep', step: 'payoutPart', phase: 'completed', subject: OTHER, by: null, effectiveAt: null, lockHint: false, value: '4',
      payout: { amount: '4 USDC', received: '3.9 USDC', remaining: '6 USDC' } },
    { kind: 'protectionStep', step: 'readyTopUp', phase: 'requested', subject: OTHER, by: null, effectiveAt: AT, lockHint: true, value: '5', amount: '5 USDC' },
    { kind: 'protectionStep', step: 'role', phase: 'completed', subject: OTHER, other: WALLET, by: null, effectiveAt: null, lockHint: false, value: '2' },
    // Every notice/change pairing the parser accepts (a reminder is about a
    // new current version only; the guardian's withdrawal has its own notice).
    ...([
      ['proposed', 'current', 3],
      ['proposed', 'revoke', 4],
      ['reminder', 'current', 3],
      ['withdrawn', 'current', 3],
      ['withdrawn', 'revoke', 4],
      ['revoked', 'guardian', 4],
    ] as const).flatMap(([notice, change, next]) =>
      [
        { pinned: 0, pinPending: false, pinDelay: 0 },
        { pinned: null, pinPending: null, pinDelay: null },
        { pinned: 2, pinPending: false, pinDelay: 86_400 },
        { pinned: 0, pinPending: true, pinDelay: 3_600 },
      ].map((pin) => ({ kind: 'vaultCode', notice, change, version: 3, next, runs: 2, effectiveAt: AT, ...pin })),
    ),
  ];

  const raw = everyAlert().map((alert) => ({ alert, m: parseAddressedAlert({ chainId: 84532, wallet: WALLET, to: OTHER, alert }) }));
  const parsed = raw.flatMap((p) => (p.m ? [p.m] : []));

  it('parses every alert in the set', () => {
    for (const p of raw) expect(p.m, JSON.stringify(p.alert)).not.toBeNull();
  });

  it('covers every alert kind and every change kind', () => {
    const kinds = new Set(parsed.map((m) => m.alert.kind));
    for (const k of ['hf', 'preGrace', 'preGraceBorrowing', 'automationNotRun', 'fallbackEnd', 'lock', 'locked', 'replacement', 'gather', 'payout', 'payoutShort', 'change', 'changeReady', 'termsAnnounced', 'outflow', 'delegation', 'vaultCode', 'watchedLoan']) {
      expect(kinds.has(k as AddressedAlert['alert']['kind']), k).toBe(true);
    }
    const changes = new Set(parsed.flatMap((m) => (m.alert.kind === 'change' ? [m.alert.change] : [])));
    for (const k of CHANGE_KINDS) expect(changes.has(k), k).toBe(true);
  });

  it('keeps rules 1 to 3 in the chat text and the Push title, in every language, with one link on the app origin', () => {
    for (const locale of [...SUPPORTED_LOCALES, null]) {
      for (const m of parsed) {
        const r = renderTelegramAlert(m, { ...ctx, locale });
        const where = `${m.alert.kind} ${JSON.stringify(m.alert)} ${locale}`;
        const english = locale === 'en' || locale === null;
        // Chat text, which is also the Push body.
        expect(alertContentProblems(r.text, { appOrigin: ctx.appOrigin, english }), where).toEqual([]);
        expect(alertContentProblems(r.title, { appOrigin: ctx.appOrigin, english }), where).toEqual([]);
        // The one view link is on the app origin, and is the link the text
        // carries wherever the text links at all.
        expect(alertContentProblems(r.link, { appOrigin: ctx.appOrigin, english: true }), where).toEqual([]);
        expect(r.link.startsWith(`${ctx.appOrigin}/`) || r.link === ctx.appOrigin, where).toBe(true);
        const linked = r.text.match(/https?:\/\/[^\s<>"'()]+/g) ?? [];
        for (const l of linked) expect(l.replace(/[.,;:!?]+$/, ''), where).toBe(r.link);
      }
    }
  });

  it('keeps rules 1 to 3 in the Push title and body, in every language, with the link on the app origin', () => {
    for (const locale of [...SUPPORTED_LOCALES, null]) {
      for (const m of parsed) {
        const p = renderPushAlert(m, { ...ctx, locale });
        const where = `push ${m.alert.kind} ${JSON.stringify(m.alert)} ${locale}`;
        // The owner alerts' short bodies are written in English whatever the
        // locale, so the English word rules apply to them too.
        const shortBody = m.alert.kind === 'outflow' || m.alert.kind === 'vaultCode' || m.alert.kind === 'delegation';
        const english = locale === 'en' || locale === null || shortBody;
        expect(alertContentProblems(p.title, { appOrigin: ctx.appOrigin, english }), where).toEqual([]);
        expect(alertContentProblems(p.body, { appOrigin: ctx.appOrigin, english }), where).toEqual([]);
        expect(p.link, where).not.toBeNull();
        expect(alertContentProblems(p.link!, { appOrigin: ctx.appOrigin, english: true }), where).toEqual([]);
        expect(p.link!.startsWith(`${ctx.appOrigin}/`) || p.link === ctx.appOrigin, where).toBe(true);
        // The body and the link together still carry one view link.
        expect(alertContentProblems(`${p.title}\n${p.body}\n${p.link}`, { appOrigin: ctx.appOrigin, english }), where).toEqual([]);
      }
    }
  });

  it('never tells the reader of a Push notice to answer it with LOCK, in any language', () => {
    const hinted = parsed.filter((m) => 'lockHint' in m.alert && m.alert.lockHint);
    expect(new Set(hinted.map((m) => m.alert.kind))).toEqual(new Set(['changeReady', 'payout', 'change', 'protectionStep']));
    for (const locale of [...SUPPORTED_LOCALES, null]) {
      for (const m of hinted) {
        const where = `${JSON.stringify(m.alert)} ${locale}`;
        expect(renderTelegramAlert(m, { ...ctx, locale }).text, where).toContain('LOCK');
        const p = renderPushAlert(m, { ...ctx, locale });
        expect(`${p.title}\n${p.body}`, where).not.toContain('LOCK');
      }
    }
  });

  it('gives a Push notice no link, and no link in its body, when the configured origin is not a plain https origin', () => {
    for (const appOrigin of ['', 'https://app.example/path', 'https://app.example?x=1', 'javascript:alert(1)']) {
      for (const m of parsed) {
        const p = renderPushAlert(m, { ...ctx, appOrigin });
        expect(p.link, appOrigin).toBeNull();
        expect(p.body, appOrigin).not.toMatch(/https?:\/\/|javascript:/);
        expect(alertContentProblems(p.body, { appOrigin: 'https://app.example', english: true }), appOrigin).toEqual([]);
      }
    }
  });

  it('names a page without linking it when the configured origin is not a plain https origin', () => {
    for (const appOrigin of ['', 'https://app.example/path', 'https://app.example?x=1', 'javascript:alert(1)']) {
      for (const m of parsed) {
        const r = renderTelegramAlert(m, { ...ctx, appOrigin });
        expect(r.text, appOrigin).not.toMatch(/https?:\/\/|javascript:/);
        expect(r.link.startsWith('/'), appOrigin).toBe(true);
      }
    }
  });
});

describe('#4890 protection step alert', () => {
  const step = (over: Record<string, unknown> = {}) => ({
    chainId: 84532,
    wallet: WALLET,
    alert: { kind: 'protectionStep', step: 'recoveryAddress', phase: 'requested', subject: OTHER, by: OTHER, effectiveAt: 1_800_000_000, lockHint: true, ...over },
  });

  it('parses every kind and phase the classifier names', () => {
    for (const k of PROTECTION_STEP_KINDS) {
      for (const p of PROTECTION_PHASES) {
        const m = parseAddressedAlert(step({ step: k, phase: p, effectiveAt: p === 'requested' ? 1_800_000_000 : null }));
        expect(m, `${k}/${p}`).not.toBeNull();
      }
    }
  });

  it('refuses an unknown kind or phase, a bad address, and a time on a phase other than requested', () => {
    expect(parseAddressedAlert(step({ step: 'nope' }))).toBeNull();
    expect(parseAddressedAlert(step({ phase: 'done' }))).toBeNull();
    expect(parseAddressedAlert(step({ subject: 'evil.example' }))).toBeNull();
    expect(parseAddressedAlert(step({ by: 42 }))).toBeNull();
    expect(parseAddressedAlert(step({ phase: 'cancelled' }))).toBeNull();
    expect(parseAddressedAlert(step({ effectiveAt: 0 }))).toBeNull();
    expect(parseAddressedAlert(step({ lockHint: 'yes' }))).toBeNull();
  });

  it('a requested step states a time no earlier than, never that it is in force', () => {
    const m = parseAddressedAlert(step()) as AddressedAlert;
    const { text } = renderTelegramAlert(m, ctx);
    expect(text).toContain('2027-01-15 08:00');
    expect(text).toContain(OTHER.toLowerCase());
    expect(text).toContain('LOCK');
    expect(text).not.toMatch(/in force/);
  });

  it('a requested step that waits on something other than time says so', () => {
    const m = parseAddressedAlert(step({ effectiveAt: null, subject: null, lockHint: false })) as AddressedAlert;
    const { text } = renderTelegramAlert(m, ctx);
    expect(text).not.toContain('UTC');
    expect(text).not.toContain('LOCK');
  });

  it('a payout step states its figures apart, and only on a payout (#4890)', () => {
    const payout = { amount: '4 USDC', received: '3.9 USDC', remaining: '6 USDC' };
    const m = parseAddressedAlert(step({ step: 'payoutPart', phase: 'completed', effectiveAt: null, payout })) as AddressedAlert;
    const { text } = renderTelegramAlert(m, ctx);
    expect(text).toContain('Amount: 4 USDC');
    expect(text).toContain('Received by the recipient: 3.9 USDC');
    expect(text).toContain('Still queued: 6 USDC');
    // Figures on a step that moves nothing, or a figure that is not plain text, are refused.
    expect(parseAddressedAlert(step({ payout }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'payout', payout: { amount: '<b>1</b>', received: null, remaining: null } }))).toBeNull();
    // A cancel says the asset stays and names no amount; a payout without figures says so.
    const cancel = parseAddressedAlert(step({ step: 'payout', phase: 'cancelled', effectiveAt: null })) as AddressedAlert;
    expect(renderTelegramAlert(cancel, ctx).text).toContain('stays in the vault');
    const bare = parseAddressedAlert(step({ step: 'payout' })) as AddressedAlert;
    expect(renderTelegramAlert(bare, ctx).text).toContain('does not state the amount');
  });

  it("states the step's own figure by the one rule (#4890)", () => {
    const text = (over: Record<string, unknown>, locale = 'en') =>
      renderTelegramAlert(parseAddressedAlert(step({ effectiveAt: null, phase: 'completed', subject: null, ...over })) as AddressedAlert, { ...ctx, locale }).text;
    expect(text({ step: 'delayLower', value: '172800' })).toContain('Delay: 2 days.');
    expect(text({ step: 'claimSetting', value: '604800' })).toContain('Claim wait: 7 days.');
    expect(text({ step: 'readyIdle', value: '3600' })).toContain('Idle period: 1 hour.');
    expect(text({ step: 'readyIdle', value: '0' })).toContain('does not expire');
    // A replacement delay of 0 is unset: the payout delay applies, never "0 seconds".
    const unset = text({ step: 'replacementDelay', value: '0' });
    expect(unset).toContain("the account's payout delay applies");
    expect(unset).not.toMatch(/second/);
    expect(text({ step: 'replacementDelay', value: '0' }, 'de')).toContain('Auszahlungsverzögerung');
    expect(text({ step: 'exitLoosen', value: '42' })).toContain('Borrowing #42.');
    expect(text({ step: 'payout', value: '7' })).toContain('Payout #7.');
    // A Ready top-up: the sender's formatted amount, or the token when it has none.
    expect(text({ step: 'readyTopUp', subject: OTHER, value: '5000000', amount: '5 USDC' })).toContain('Amount: 5 USDC.');
    const unformatted = text({ step: 'readyTopUp', subject: OTHER, value: '5000000' });
    expect(unformatted).toContain(`not stated here (token ${OTHER.toLowerCase()})`);
    expect(unformatted).not.toContain('Address:');
    expect(text({ step: 'delaySet', value: '86400' }, 'ja')).toContain('1 日');
  });

  it('names both assets of a pair consent, a role change and a gather with its loan (#4890)', () => {
    const LEND = '0x00000000000000000000000000000000000000c3';
    const text = (over: Record<string, unknown>) =>
      renderTelegramAlert(parseAddressedAlert(step({ effectiveAt: null, phase: 'completed', ...over })) as AddressedAlert, ctx).text;
    const pair = text({ step: 'pairConsentOff', subject: LEND, other: OTHER });
    expect(pair).toContain(`Lending asset: ${LEND}`);
    expect(pair).toContain(`Collateral asset: ${OTHER.toLowerCase()}`);
    expect(pair).not.toContain('Address:');
    const role = text({ step: 'role', subject: LEND, other: OTHER, value: '1' });
    expect(role).toContain(`New holder: ${LEND}`);
    expect(role).toContain(`Previous holder: ${OTHER.toLowerCase()}`);
    expect(role).toContain('Role: signer.');
    expect(text({ step: 'role', subject: null, value: '9' })).toContain('Role: code 9');
    const gather = text({ step: 'gather', phase: 'cancelled', subject: null, value: '2', ref: '7' });
    expect(gather).toContain('Borrowing #2.');
    expect(gather).toContain('Loan #7.');
    expect(text({ step: 'riskTier', subject: null, value: '3' })).toContain('New asset access level: 3.');
    // A bad second address or reference is refused.
    expect(parseAddressedAlert(step({ other: 'evil.example' }))).toBeNull();
    expect(parseAddressedAlert(step({ ref: '1e3' }))).toBeNull();
  });

  it("states an exit loosening's settings by the one rule, and only there (#4890)", () => {
    const text = (over: Record<string, unknown>, locale = 'en') =>
      renderTelegramAlert(parseAddressedAlert(step({ step: 'exitLoosen', effectiveAt: null, phase: 'completed', subject: null, ...over })) as AddressedAlert, { ...ctx, locale }).text;
    const reduce = text({ exit: { form: 2, levelHf: '1100000000000000000', targetHf: '1350000000000000000', toleranceBps: 150, actInFastMarket: false } });
    expect(reduce).toContain('brings the health factor back to 1.35.');
    expect(reduce).toContain('below 1.1.');
    expect(reduce).toContain('up to 1.5% below');
    expect(reduce).toContain('waits for calm');
    const close = text({ exit: { form: 1, levelHf: '1050000000000000000', targetHf: '0', toleranceBps: 300, actInFastMarket: true } });
    expect(close).toContain('close the borrowing');
    expect(close).not.toContain('back to');
    expect(close).toContain('sells without waiting');
    expect(text({ exit: { form: 9, levelHf: null, targetHf: null, toleranceBps: null, actInFastMarket: null } })).toContain('form code 9');
    // A loosening without settings says so; a cancel names none.
    expect(text({})).toContain('does not state them');
    expect(text({ phase: 'cancelled' })).not.toContain('Sale:');
    expect(text({ exit: { form: 2, targetHf: '1350000000000000000' } }, 'de')).toContain('1.35');
    // Settings on another step, on a cancel, or malformed are refused.
    expect(parseAddressedAlert(step({ step: 'delayLower', exit: { form: 1 } }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'exitLoosen', phase: 'cancelled', effectiveAt: null, exit: { form: 1 } }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'exitLoosen', exit: { form: 1, levelHf: 1.1 } }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'exitLoosen', exit: { actInFastMarket: 'yes' } }))).toBeNull();
  });

  it('states a later time the step names, by what it is, and refuses one the rule cannot read (#4890)', () => {
    const text = (over: Record<string, unknown>, locale = 'en') =>
      renderTelegramAlert(parseAddressedAlert(step({ step: 'recoveryClaim', ...over })) as AddressedAlert, { ...ctx, locale }).text;
    const when = new Date(1_800_086_400 * 1000).toISOString().slice(0, 16).replace('T', ' ');
    expect(text({ until: { label: 'claimLapses', at: 1_800_086_400 } })).toContain(`The claim lapses at ${when} UTC: if it has not run by then, it is void.`);
    expect(text({ phase: 'cancelled', effectiveAt: null, until: { label: 'newClaimFrom', at: 1_800_086_400 } })).toContain(`A new claim can be asked from ${when} UTC.`);
    expect(text({ step: 'replacement', phase: 'completed', effectiveAt: null, until: { label: 'cooldownEnds', at: 1_800_086_400 } })).toContain(
      `refused until ${when} UTC.`,
    );
    expect(text({ until: { label: 'claimLapses', at: 1_800_086_400 } }, 'ja')).toContain(when);
    expect(text({})).not.toContain('lapses');
    expect(parseAddressedAlert(step({ until: { label: 'someday', at: 1 } }))).toBeNull();
    expect(parseAddressedAlert(step({ until: { label: 'claimLapses', at: '1800000000' } }))).toBeNull();
  });

  it('names role 2 as the proposed new owner, never a recovery address (#4890)', () => {
    const m = parseAddressedAlert(step({ step: 'role', phase: 'completed', effectiveAt: null, value: '2' })) as AddressedAlert;
    const t = renderTelegramAlert(m, ctx).text;
    expect(t).toContain('Role: proposed new owner.');
    expect(t).not.toContain('recovery address.');
  });

  it("refuses a figure the step's kind cannot carry, or one that is not a decimal (#4890)", () => {
    expect(parseAddressedAlert(step({ step: 'signerAdd', value: '5' }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'delayLower', value: '-1' }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'delayLower', value: 3600 }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'readyTopUp', subject: null, value: '5' }))).toBeNull();
    // A formatted amount only beside a Ready top-up's amount, and only as plain text.
    expect(parseAddressedAlert(step({ step: 'delayLower', value: '60', amount: '5 USDC' }))).toBeNull();
    expect(parseAddressedAlert(step({ step: 'readyTopUp', subject: OTHER, value: '5', amount: '<b>5</b>' }))).toBeNull();
  });

  it('renders every phase in every locale', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const p of PROTECTION_PHASES) {
        const m = parseAddressedAlert(step({ phase: p, effectiveAt: p === 'requested' ? 1_800_000_000 : null })) as AddressedAlert;
        const { text, title } = renderTelegramAlert(m, { ...ctx, locale });
        expect(text.length, `${locale}/${p}`).toBeGreaterThan(20);
        expect(title.length).toBeGreaterThan(0);
      }
    }
  });
});

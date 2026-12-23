import { describe, expect, it } from 'vitest';
import { requestKeyHash } from './alertsMessage';
import {
  buildListWatchedLoansMessage,
  buildUnwatchLoanMessage,
  buildWatchLoanMessage,
  watchAlertText,
  watchBandOf,
  watchEndOf,
  type WatchEvent,
} from './watchedLoans';

const W = '0xAbC0000000000000000000000000000000000001';
const KEY_HASH = requestKeyHash(`0x${'11'.repeat(32)}`);
const TRAILER = [
  '',
  'Wallet: 0xabc0000000000000000000000000000000000001',
  'Chain id: 84532',
  'Issued at (unix): 1800000000',
  `Request key hash (only the requesting browser holds the key): ${KEY_HASH}`,
];

describe('watched-loan signed messages (#3769)', () => {
  it('are pinned verbatim', () => {
    expect(buildWatchLoanMessage(W, 84532, 7, 1_800_000_000, KEY_HASH)).toBe(
      [
        'Vaipakam — Watch a loan',
        '',
        'I request alerts about the loan below, sent to the Telegram chat',
        'linked to the wallet below. Watching a loan gives no rights over',
        'it. Signing this message proves ownership of the wallet. It is',
        'not a transaction and costs no gas.',
        '',
        'Loan id: 7',
        ...TRAILER,
      ].join('\n'),
    );
    expect(buildUnwatchLoanMessage(W, 84532, 7, 1_800_000_000, KEY_HASH)).toBe(
      [
        'Vaipakam — Stop watching a loan',
        '',
        'I request that alerts about the loan below stop for the wallet',
        'below. Signing this message proves ownership of the wallet. It is',
        'not a transaction and costs no gas.',
        '',
        'Loan id: 7',
        ...TRAILER,
      ].join('\n'),
    );
    expect(buildListWatchedLoansMessage(W, 84532, 1_800_000_000, KEY_HASH)).toBe(
      [
        'Vaipakam — Show the loans I watch',
        '',
        'I request the list of loans the wallet below watches. Signing this',
        'message proves ownership of the wallet. It is not a transaction and',
        'costs no gas.',
        ...TRAILER,
      ].join('\n'),
    );
  });

  it('never let one action, loan or request stand for another', () => {
    const other = requestKeyHash(`0x${'22'.repeat(32)}`);
    const all = [
      buildWatchLoanMessage(W, 1, 7, 1, KEY_HASH),
      buildWatchLoanMessage(W, 1, 8, 1, KEY_HASH),
      buildWatchLoanMessage(W, 1, 7, 1, other),
      buildUnwatchLoanMessage(W, 1, 7, 1, KEY_HASH),
      buildListWatchedLoansMessage(W, 1, 1, KEY_HASH),
    ];
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('watched-loan alerts', () => {
  const text = (event: WatchEvent) => watchAlertText({ event, chainName: 'Base Sepolia', loanId: 12, link: 'https://app.example/loans/12' });

  it('classify the health level into the default bands', () => {
    expect([2, 1.5, 1.2, 1.05].map(watchBandOf)).toEqual(['healthy', 'warn', 'alert', 'critical']);
  });

  it('say in every message that the wallet holds no position', () => {
    const events: WatchEvent[] = [
      { kind: 'band', band: 'alert', hf: 1.18 },
      { kind: 'due', dueAt: 2_000_000_000, graceEnd: 2_000_100_000, now: 1_999_900_000 },
      { kind: 'due', dueAt: 2_000_000_000, graceEnd: 2_000_100_000, now: 2_000_000_001 },
      { kind: 'repaid' },
      { kind: 'closed', status: 'liquidated' },
    ];
    for (const event of events) {
      expect(text(event)).toContain('Your wallet holds no position in it.');
      expect(text(event)).toContain('watched loan #12 on Base Sepolia');
      expect(text(event)).toContain('https://app.example/loans/12');
    }
  });

  it('round the health level down, and say when it is below 1.00', () => {
    expect(text({ kind: 'band', band: 'critical', hf: 0.999 })).toContain('is 0.99. Below 1.00 the loan can be liquidated.');
    expect(text({ kind: 'band', band: 'critical', hf: 1.049 })).toContain('is 1.04, close to 1.00.');
    expect(text({ kind: 'band', band: 'alert', hf: 1.15 })).toContain('is 1.15, at the alert level.');
  });

  it('say when the watch has ended with the loan', () => {
    expect(text({ kind: 'repaid' })).toContain('this watch has ended');
    expect(text({ kind: 'closed', status: 'internal_matched' })).toContain('matched against another loan');
  });

  it('take only a named final status for the end of a loan', () => {
    expect(watchEndOf('repaid')).toEqual({ kind: 'repaid' });
    for (const status of ['defaulted', 'liquidated', 'settled', 'internal_matched']) {
      expect(watchEndOf(status)).toEqual({ kind: 'closed', status });
    }
    for (const status of ['active', 'fallback_pending', 'something-new']) expect(watchEndOf(status)).toBeNull();
  });

  it('state the grace period by when it is read', () => {
    const due = { kind: 'due', dueAt: 2_000_000_000, graceEnd: 2_000_100_000 } as const;
    expect(text({ ...due, now: 1_999_999_999 })).toContain('is due by 2033-05-18 03:33 UTC.');
    expect(text({ ...due, now: 2_000_000_001 })).toContain('The grace period ends 2033-05-19 07:20 UTC.');
    expect(text({ ...due, now: 2_000_100_001 })).toContain('The grace period ended 2033-05-19 07:20 UTC.');
  });
});

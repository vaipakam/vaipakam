/**
 * One pre-grace reminder per borrowing (Raaj 2026-12-20): the plan the
 * pre-grace watcher sends from, including its fall-backs to the single-loan
 * warning when a borrowing read failed.
 */
import { describe, expect, it } from 'vitest';
import type { Address } from 'viem';
import { BORROWING_PARTS_MAX, planPreGraceNotices, type DueLoan } from '../src/preGraceGroups';

const A = '0x00000000000000000000000000000000000000aa' as Address;
const B = '0x00000000000000000000000000000000000000bb' as Address;
const DAY = 86_400;
const NOW = 1_800_000_000;

const due = (loanId: bigint, holder = A, endTime = NOW + 3600): DueLoan => ({ loanId, holder, endTime });

describe('planPreGraceNotices', () => {
  it('warns a loan in no borrowing on its own', () => {
    const plan = planPreGraceNotices({
      due: [due(1n)],
      borrowingOf: new Map([[1n, 0n]]),
      borrowingLoans: new Map(),
      pastDue: new Set(),
      endTimeOf: new Map([[1n, NOW + 3600]]),
    });
    expect(plan).toEqual([{ kind: 'loan', holder: A, loanId: 1n, endTime: NOW + 3600 }]);
  });

  it('sends one reminder for a borrowing, listing every opted-in part earliest first', () => {
    const plan = planPreGraceNotices({
      due: [due(3n, A, NOW + 7200), due(2n, A, NOW + 3600)],
      borrowingOf: new Map([
        [2n, 9n],
        [3n, 9n],
      ]),
      borrowingLoans: new Map([[9n, [2n, 3n, 4n, 5n]]]),
      // 4n is a later part (outside the window); 5n is not set to auto-refinance.
      pastDue: new Set(),
      endTimeOf: new Map([
        [2n, NOW + 3600],
        [3n, NOW + 7200],
        [4n, NOW + 2 * DAY],
      ]),
    });
    expect(plan).toEqual([
      {
        kind: 'borrowing',
        holder: A,
        borrowingId: 9n,
        parts: [
          { loanId: 2n, endTime: NOW + 3600 },
          { loanId: 3n, endTime: NOW + 7200 },
          { loanId: 4n, endTime: NOW + 2 * DAY },
        ],
        pastDue: 0,
        more: 1,
        due: [2n, 3n],
      },
    ]);
  });

  it('keeps the single-loan warning for a borrowing with one listed part and nothing more', () => {
    const plan = planPreGraceNotices({
      due: [due(2n)],
      borrowingOf: new Map([[2n, 9n]]),
      borrowingLoans: new Map([[9n, [2n]]]),
      pastDue: new Set(),
      endTimeOf: new Map([[2n, NOW + 3600]]),
    });
    expect(plan).toEqual([{ kind: 'loan', holder: A, loanId: 2n, endTime: NOW + 3600 }]);
  });

  it('still names the borrowing when one part is listed but others are not', () => {
    const plan = planPreGraceNotices({
      due: [due(2n)],
      borrowingOf: new Map([[2n, 9n]]),
      borrowingLoans: new Map([[9n, [2n, 7n]]]),
      pastDue: new Set(),
      endTimeOf: new Map([[2n, NOW + 3600]]),
    });
    expect(plan).toMatchObject([{ kind: 'borrowing', borrowingId: 9n, pastDue: 0, more: 1, due: [2n] }]);
  });

  it('counts a part already past its due date apart from the parts not listed', () => {
    const plan = planPreGraceNotices({
      due: [due(2n)],
      borrowingOf: new Map([[2n, 9n]]),
      borrowingLoans: new Map([[9n, [2n, 6n, 7n]]]),
      // 6n is past its due date and still active; 7n was not read at all.
      pastDue: new Set([6n]),
      endTimeOf: new Map([[2n, NOW + 3600]]),
    });
    expect(plan).toEqual([
      {
        kind: 'borrowing',
        holder: A,
        borrowingId: 9n,
        parts: [{ loanId: 2n, endTime: NOW + 3600 }],
        pastDue: 1,
        more: 1,
        due: [2n],
      },
    ]);
  });

  it('falls back to one warning per loan when borrowingOf did not read', () => {
    const plan = planPreGraceNotices({
      due: [due(2n), due(3n)],
      borrowingOf: new Map(),
      borrowingLoans: new Map(),
      pastDue: new Set(),
      endTimeOf: new Map([
        [2n, NOW + 3600],
        [3n, NOW + 3600],
      ]),
    });
    expect(plan.map((n) => n.kind)).toEqual(['loan', 'loan']);
  });

  it('falls back to one warning per loan when the part list did not read', () => {
    const plan = planPreGraceNotices({
      due: [due(2n), due(3n)],
      borrowingOf: new Map([
        [2n, 9n],
        [3n, 9n],
      ]),
      borrowingLoans: new Map(),
      pastDue: new Set(),
      endTimeOf: new Map([
        [2n, NOW + 3600],
        [3n, NOW + 3600],
      ]),
    });
    expect(plan.map((n) => n.kind)).toEqual(['loan', 'loan']);
  });

  it('falls back when the part list does not hold the due loan (the reads straddled a change)', () => {
    const plan = planPreGraceNotices({
      due: [due(2n)],
      borrowingOf: new Map([[2n, 9n]]),
      borrowingLoans: new Map([[9n, [3n, 4n]]]),
      pastDue: new Set(),
      endTimeOf: new Map([[2n, NOW + 3600]]),
    });
    expect(plan).toEqual([{ kind: 'loan', holder: A, loanId: 2n, endTime: NOW + 3600 }]);
  });

  it('falls back when the part list is longer than any borrowing can be', () => {
    const loans = Array.from({ length: BORROWING_PARTS_MAX + 1 }, (_, i) => BigInt(i + 2));
    const plan = planPreGraceNotices({
      due: [due(2n)],
      borrowingOf: new Map([[2n, 9n]]),
      borrowingLoans: new Map([[9n, loans]]),
      pastDue: new Set(),
      endTimeOf: new Map([[2n, NOW + 3600]]),
    });
    expect(plan.map((n) => n.kind)).toEqual(['loan']);
  });

  it('never sends one wallet a reminder for a part another wallet holds', () => {
    const plan = planPreGraceNotices({
      due: [due(2n, A), due(3n, B)],
      borrowingOf: new Map([
        [2n, 9n],
        [3n, 9n],
      ]),
      borrowingLoans: new Map([[9n, [2n, 3n]]]),
      pastDue: new Set(),
      endTimeOf: new Map([
        [2n, NOW + 3600],
        [3n, NOW + 3600],
      ]),
    });
    expect(plan).toHaveLength(2);
    expect(plan.map((n) => (n.kind === 'borrowing' ? [n.holder, n.due] : null))).toEqual([
      [A, [2n]],
      [B, [3n]],
    ]);
  });
});

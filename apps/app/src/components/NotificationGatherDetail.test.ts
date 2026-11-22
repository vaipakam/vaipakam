import { describe, expect, it } from 'vitest';
import { gatherBagOf, switchedOnLines, type BorrowingSettings } from './NotificationGatherDetail';
import { copy } from '../content/copy';
import type { IndexedNotification } from '../data/indexer';

const row = (data: Record<string, unknown> | null): IndexedNotification => ({
  id: 1,
  kind: 'borrowing_gather',
  loanId: 7,
  offerId: null,
  eventKind: 'BorrowingGatherQueued',
  data,
  createdAt: 0,
  blockNumber: 1,
  logIndex: 0,
});

const settings = (over: Partial<BorrowingSettings> = {}): BorrowingSettings => ({
  exitLive: { form: 0 },
  exitPendingAt: 0n,
  instructions: { topUpTriggerHf: 0n, payInterest: false, repayAtDue: false },
  extendCaps: { enabled: false },
  ...over,
});

describe('#3808 — the queued gather row', () => {
  it('reads a pending bag, keeping only well-formed fields', () => {
    expect(
      gatherBagOf(
        row({ state: 'pending', borrowingId: '12', effectiveAt: 1_800_000_000, setBy: '0x' + 'ab'.repeat(20) }),
      ),
    ).toEqual({ state: 'pending', borrowingId: '12', effectiveAt: 1_800_000_000, setBy: '0x' + 'ab'.repeat(20) });
    expect(gatherBagOf(row({ state: 'pending', borrowingId: '1e3', setBy: 'me', effectiveAt: 1.5 }))).toEqual({
      state: 'pending',
    });
  });

  it('refuses a bag of an unknown state or no bag at all', () => {
    expect(gatherBagOf(row({ state: 'maybe' }))).toBeNull();
    expect(gatherBagOf(row(null))).toBeNull();
  });

  it('reads the closed states with their close time', () => {
    expect(gatherBagOf(row({ state: 'joined', borrowingId: '3', closedAt: 5 }))).toEqual({
      state: 'joined',
      borrowingId: '3',
      closedAt: 5,
    });
    expect(gatherBagOf(row({ state: 'replaced' }))?.state).toBe('replaced');
  });

  it('lists nothing for a borrowing with no settings', () => {
    expect(switchedOnLines(settings())).toEqual([]);
  });

  it('lists every setting that will act on the loan, a pending exit included', () => {
    const g = copy.notifications.gather;
    expect(
      switchedOnLines(
        settings({
          exitPendingAt: 99n,
          instructions: { topUpTriggerHf: 1n, payInterest: true, repayAtDue: true },
          extendCaps: { enabled: true },
        }),
      ),
    ).toEqual([g.exit, g.topUp, g.payInterest, g.repayAtDue, g.extend]);
    expect(switchedOnLines(settings({ exitLive: { form: 1 } }))).toEqual([g.exit]);
  });
});

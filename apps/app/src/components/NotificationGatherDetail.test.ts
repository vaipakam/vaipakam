import { describe, expect, it } from 'vitest';
import { cancelledLines, gatherBagOf, switchedOnLines, type BorrowingSettings } from './NotificationGatherDetail';
import { copy } from '../content/copy';
import { shortAddr } from '../lib/termsNotification';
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

describe('#3808 — a gather cancelled at a lock', () => {
  const diamond = '0x' + 'dd'.repeat(20);
  const g = copy.notifications.gather;
  it('says a cancel by the Diamond came from a lock or replacement of the protected vault', () => {
    const bag = gatherBagOf(row({ state: 'cancelled', closedAt: 1_800_000_000, closedBy: '0x' + 'DD'.repeat(20) }))!;
    const lines = cancelledLines(bag, diamond);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('locked or replaced');
    expect(cancelledLines({ state: 'cancelled', closedBy: diamond }, diamond)).toEqual([g.cancelledByLockUndated]);
  });
  it('names any other canceller', () => {
    const owner = '0x' + 'ab'.repeat(20);
    const lines = cancelledLines({ state: 'cancelled', closedAt: 5, closedBy: owner }, diamond);
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBe(g.cancelledBy(shortAddr(owner)));
  });
  it('says nothing for a row that is not cancelled', () => {
    expect(cancelledLines({ state: 'joined', closedBy: diamond }, diamond)).toEqual([]);
  });
});

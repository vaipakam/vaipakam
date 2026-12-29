import { describe, expect, it } from 'vitest';
import { NOTIF_EVENT_KIND_RECONCILED } from '@vaipakam/lib/notificationProvenance';
import { planReserveRefillNotifications } from '@vaipakam/lib/reserveRefillNotifications';
import { IndexerUnavailable, type IndexerClient } from '../reads/world/indexerClient';
import type { CopyAccess } from '../copy/useCopy';
import { loanChangeLines } from './loanChange';
import { INBOX_PAGE, inboxTarget, parseInboxRow, readInboxNewer, readInboxPage } from './inbox';

const ACCOUNT = '0x00000000000000000000000000000000000000Aa' as const;

function client(body: unknown, seen: string[] = []): IndexerClient {
  return {
    origin: 'https://index.test',
    async getJson<T>(path: string): Promise<T> {
      seen.push(path);
      return body as T;
    },
  };
}

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: 7, kind: 'loan_repaid', loanId: 3, offerId: null, eventKind: 'LoanRepaid', data: null, createdAt: 1_800_000_000, blockNumber: 10, logIndex: 1, ...over };
}

function answer(notifications: unknown[], nextBefore: string | null = null, over: Record<string, unknown> = {}) {
  return { chainId: 84532, address: ACCOUNT.toLowerCase(), notifications, nextBefore, ...over };
}

describe('parseInboxRow', () => {
  it('reads a loan row and a reward row', () => {
    expect(parseInboxRow(row())).toEqual({ id: 7, kind: 'loan_repaid', rawKind: 'loan_repaid', loanId: 3n, createdAt: 1_800_000_000, entryId: null, reconciled: false, approval: null, refill: null, change: null });
    expect(parseInboxRow(row({ kind: 'reward_expired', loanId: null, data: { entryId: 12 } }))?.entryId).toBe('12');
  });

  it('reads the terms a loan-change row was written with, and keeps the row when it carries none', () => {
    const made = { oldRateBps: '500', newRateBps: '700', oldDurationDays: '30', newDurationDays: '45', oldStartTime: '1000', newStartTime: '1000' };
    const at = (kind: string, data: unknown) => parseInboxRow(row({ kind, data }));
    expect(at('loan_terms_agreed', made)?.change).toEqual({ kind: 'made', oldRateBps: 500n, newRateBps: 700n, addedDays: 15n, newTerm: null });
    // Another start: the term counts again, so no difference is stated.
    expect(at('loan_extended', { ...made, newStartTime: '2000' })?.change).toMatchObject({ addedDays: null, newTerm: { days: 45n, from: 2000n } });
    const p = at('loan_change_proposed', { rateBps: '600', addedDays: '0', countsFrom: '1000', until: '2000' });
    expect(p?.change).toEqual({ kind: 'proposed', rateBps: 600n, addedDays: 0n, countsFrom: 1000n, until: 2000n });
    expect(at('loan_change_withdrawn', null)).toMatchObject({ kind: 'loan_change_withdrawn', change: null });
    expect(at('loan_extended', { ...made, newRateBps: 700 })).toMatchObject({ kind: 'loan_extended', change: null });
  });

  it('says a loan change in one line per term', () => {
    const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${Object.values(v).join(',')}` } as unknown as CopyAccess;
    const made = { kind: 'made', oldRateBps: 500n, newRateBps: 500n, addedDays: 15n, newTerm: null } as const;
    expect(loanChangeLines(made, copy)).toEqual(['inbox.changeRateKept:5', 'inbox.changeDays:15']);
    expect(loanChangeLines({ ...made, newRateBps: 700n, addedDays: null, newTerm: { days: 45n, from: 2000n } }, copy)[0]).toBe('inbox.changeRateMoved:5,7');
    expect(loanChangeLines({ kind: 'proposed', rateBps: 600n, addedDays: 0n, countsFrom: 1000n, until: 2000n }, copy)).toHaveLength(3);
  });

  it('marks a row a check found, rather than an event announced', () => {
    expect(parseInboxRow(row({ kind: 'loan_ended', eventKind: NOTIF_EVENT_KIND_RECONCILED }))?.reconciled).toBe(true);
    expect(parseInboxRow(row({ eventKind: null }))?.reconciled).toBe(false);
  });

  it('reads a position-token approval row: the token and the whole address', () => {
    const to = '0x00000000000000000000000000000000000000Bb';
    const one = parseInboxRow(row({ kind: 'position_approved', loanId: null, data: { tokenId: '41', approved: to } }));
    expect(one).toMatchObject({ kind: 'position_approved', loanId: null, approval: { tokenId: '41', to } });
    expect(inboxTarget(one!)).toBe('/positions');
    const all = parseInboxRow(row({ kind: 'position_approved_all', loanId: null, data: { operator: to } }));
    expect(all?.approval).toEqual({ tokenId: null, to });
  });

  it.each([
    ['no address', { kind: 'position_approved', loanId: null, data: { tokenId: '1' } }],
    ['no token', { kind: 'position_approved', loanId: null, data: { approved: '0x00000000000000000000000000000000000000Bb' } }],
    ['a short address', { kind: 'position_approved_all', loanId: null, data: { operator: '0xBb' } }],
  ])('refuses an approval row with %s', (_why, over) => {
    expect(parseInboxRow(row(over))).toBeNull();
  });

  it('reads the refill rows as the index plans them, though they name no loan', () => {
    const owner = '0x00000000000000000000000000000000000000Aa';
    const asset = '0x00000000000000000000000000000000000000Cc';
    const base = { owner, borrowingId: 9n };
    const logs = [
      { eventName: 'ReserveRefillRuleSet', args: { ...base, asset, triggerHf: 1n, targetHf: 2n, floor: 0n, maxPerRefill: 3n, maxPerWindow: 4n, endsAt: 5n } },
      { eventName: 'ReserveRefillRun', args: { ...base, asset, amount: 6n, reserved: 7n, binding: 2 } },
      { eventName: 'ReserveRefillSkipped', args: { ...base, reason: 7, nextAt: 8n, gap: 9n } },
    ].map((l, logIndex) => ({ ...l, blockNumber: 1n, logIndex }));
    const got = planReserveRefillNotifications(84532, logs, new Map(), 1_800_000_000).map((r, i) =>
      parseInboxRow({ id: i + 1, kind: r.kind, loanId: r.loanId, eventKind: r.eventKind, data: JSON.parse(r.dataJson), createdAt: r.createdAt }),
    );
    expect(got.map((r) => r?.refill)).toEqual([
      { borrowingId: '9', moved: null, skipped: null, ended: null },
      { borrowingId: '9', moved: { asset: asset.toLowerCase(), amount: 6n, reserved: 7n }, skipped: null, ended: null },
      { borrowingId: '9', moved: null, skipped: { reason: 7, nextAt: 8 }, ended: null },
    ]);
    for (const r of got) expect(inboxTarget(r!)).toBe('/positions');
  });

  it.each([
    [1, 'holder'],
    [2, 'asset'],
    [9, 'other'],
  ])('says why the platform ended a refill rule (reason %i)', (reason, ended) => {
    const r = parseInboxRow(row({ kind: 'refill_rule_ended', loanId: null, data: { borrowingId: '9', commitment: '0x01', reason } }));
    expect(r?.refill).toEqual({ borrowingId: '9', moved: null, skipped: null, ended });
    expect(inboxTarget(r!)).toBe('/positions');
  });

  it.each([
    ['no borrowing', { kind: 'refill_rule_set', data: {} }],
    ['no amount', { kind: 'reserve_refilled', data: { borrowingId: '9', asset: '0x00000000000000000000000000000000000000Cc', reserved: '1' } }],
    ['no reason', { kind: 'refill_skipped', data: { borrowingId: '9', nextAt: 0 } }],
    ['no reason it ended', { kind: 'refill_rule_ended', data: { borrowingId: '9', commitment: '0x01' } }],
  ])('refuses a refill row with %s', (_why, over) => {
    expect(parseInboxRow(row({ loanId: null, ...over }))).toBeNull();
  });

  it('keeps a kind it has no words for, naming it', () => {
    expect(parseInboxRow(row({ kind: 'offer_matched', loanId: null }))).toMatchObject({ kind: null, rawKind: 'offer_matched' });
  });

  it.each([
    ['no id', { id: undefined }],
    ['a fractional id', { id: 1.5 }],
    ['no time', { createdAt: null }],
    ['a time past any date', { createdAt: 9e12 }],
    ['an empty kind', { kind: '' }],
    ['a loan row with no loan', { loanId: null }],
    ['a bad loan id', { loanId: 'x' }],
    ['a reward row with no entry', { kind: 'reward_final_notice', loanId: null, data: {} }],
  ])('refuses %s', (_why, over) => {
    expect(parseInboxRow(row(over))).toBeNull();
  });
});

describe('readInboxPage', () => {
  it('asks for the wallet lowercased, on the network, a page at a time', async () => {
    const seen: string[] = [];
    await readInboxPage(client(answer([]), seen), 84532, ACCOUNT, '10:1:7');
    expect(seen[0]).toBe(`/notifications/${ACCOUNT.toLowerCase()}?chainId=84532&limit=${INBOX_PAGE}&before=10%3A1%3A7`);
  });

  it('counts unreadable rows instead of dropping them in silence', async () => {
    const p = await readInboxPage(client(answer([row(), row({ id: 'x' }), row({ id: 8, kind: 'hf_alert' })], '9:0:6')), 84532, ACCOUNT);
    expect(p.rows.map((r) => r.id)).toEqual([7, 8]);
    expect(p.unreadable).toBe(1);
    expect(p.nextBefore).toBe('9:0:6');
  });

  it('keeps the id of an unreadable row when the id itself reads, so a new row it cannot show is still placed', async () => {
    const p = await readInboxPage(client(answer([row({ id: 12, createdAt: null }), row({ id: 'x' }), row({ id: 8, kind: 'hf_alert' })], null)), 84532, ACCOUNT);
    expect(p.unreadable).toBe(2);
    expect(p.unreadableIds).toEqual([12]);
  });

  it.each([
    ['another network', { chainId: 1 }],
    ['another wallet', { address: '0x0000000000000000000000000000000000000001' }],
    ['no list', { notifications: undefined }],
    ['a bad cursor', { nextBefore: 'later' }],
  ])('refuses an answer for %s', async (_why, over) => {
    await expect(readInboxPage(client(answer([], null, over)), 84532, ACCOUNT)).rejects.toBeInstanceOf(IndexerUnavailable);
  });
});

describe('readInboxNewer', () => {
  it('asks the index to count rows written after the one seen', async () => {
    const seen: string[] = [];
    const r = await readInboxNewer(client(answer([], null, { newerThan: { id: 8, count: 3, capped: false, newestId: 14 } }), seen), 84532, ACCOUNT, 8);
    expect(seen[0]).toBe(`/notifications/${ACCOUNT.toLowerCase()}?chainId=84532&limit=1&newerThan=8`);
    expect(r).toEqual({ count: 3, capped: false, newestId: 14 });
  });

  it.each([
    ['no count (an index that predates it)', {}],
    ['a count for another id', { newerThan: { id: 7, count: 3, capped: false, newestId: 14 } }],
    ['a bad count', { newerThan: { id: 8, count: -1, capped: false, newestId: 14 } }],
    ['no cap flag', { newerThan: { id: 8, count: 1, newestId: 14 } }],
    ['another wallet', { address: '0x0000000000000000000000000000000000000001', newerThan: { id: 8, count: 1, capped: false, newestId: 14 } }],
  ])('refuses an answer with %s', async (_why, over) => {
    await expect(readInboxNewer(client(answer([], null, over)), 84532, ACCOUNT, 8)).rejects.toBeInstanceOf(IndexerUnavailable);
  });
});

describe('inboxTarget', () => {
  it('opens the loan, or Claims for a reward entry', () => {
    expect(inboxTarget(parseInboxRow(row())!)).toBe('/positions/3');
    expect(inboxTarget(parseInboxRow(row({ kind: 'reward_final_notice', loanId: null, data: { entryId: '4' } }))!)).toBe('/claims');
    expect(inboxTarget(parseInboxRow(row({ kind: 'something_new', loanId: null }))!)).toBeNull();
  });
});

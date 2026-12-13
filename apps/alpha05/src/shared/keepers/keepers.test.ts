import { describe, expect, it } from 'vitest';
import { ALL_ACTIONS, KEEPER_ACTIONS, RETIRED_MASK, actionsIn, addRoom, liveKeeperCount, changeCall, liveActions, retiredIn, changeLanded, changeMoved, changeRefusal, widens, type KeeperSettings } from './keepers';
import { actionsLine, keeperName, keeperReceipt, retiredList } from './keeperReceipt';

type Hex = `0x${string}`;
const k1 = '0x00000000000000000000000000000000000000B1' as Hex;
const k2 = '0x00000000000000000000000000000000000000b2' as Hex;
const settings = (over: Partial<KeeperSettings> = {}): KeeperSettings => ({ access: true, keepers: [{ keeper: k1, actions: 0x40 | 0x20 }], blockNumber: 1n, ...over });
const copy = { text: (k: string) => k, format: (k: string, v: Record<string, string>) => `${k}:${Object.values(v).join(',')}` };

describe('the keeper actions', () => {
  it('label the extension as the borrower side’s: the protocol checks that bit for the borrower only', () => {
    expect(KEEPER_ACTIONS.find((a) => a.bit === 0x20)?.side).toBe('borrower');
  });
  it('match the protocol bits: KEEPER_ACTION_ALL is 0x1E0, with none of the retired ones', () => {
    expect(ALL_ACTIONS).toBe(0x1e0);
    expect(KEEPER_ACTIONS.some((a) => a.bit === 0x10 || (a.bit & RETIRED_MASK) !== 0)).toBe(false);
    expect(actionsIn(0x61).map((a) => a.bit)).toEqual([0x20, 0x40]);
  });
  it('name the four retired bits apart from the grantable ones, and a save keeps only the grantable', () => {
    expect(RETIRED_MASK).toBe(0x0f);
    expect(RETIRED_MASK & ALL_ACTIONS).toBe(0);
    expect(retiredIn(0x2b).map((a) => a.bit)).toEqual([0x01, 0x02, 0x08]);
    expect(liveActions(0x2b)).toBe(0x20);
    expect(liveActions(0x0f)).toBe(0);
  });
});

describe('a keeper change', () => {
  it('sends the one call that makes it', () => {
    expect(changeCall({ kind: 'access', on: true })).toEqual({ functionName: 'setKeeperAccess', args: [true] });
    expect(changeCall({ kind: 'approve', keeper: k2, actions: 0x60 })).toEqual({ functionName: 'approveKeeper', args: [k2, 0x60] });
    expect(changeCall({ kind: 'actions', keeper: k1, actions: 0x20 })).toEqual({ functionName: 'setKeeperActions', args: [k1, 0x20] });
    expect(changeCall({ kind: 'revoke', keeper: k1 })).toEqual({ functionName: 'revokeKeeper', args: [k1] });
  });
  it('widens only when it gives a keeper more', () => {
    const s = settings();
    expect(widens({ kind: 'access', on: true }, s)).toBe(true);
    expect(widens({ kind: 'access', on: false }, s)).toBe(false);
    expect(widens({ kind: 'approve', keeper: k2, actions: 0x20 }, s)).toBe(true);
    expect(widens({ kind: 'actions', keeper: k1, actions: 0x40 }, s)).toBe(false);
    expect(widens({ kind: 'actions', keeper: k1, actions: 0x40 | 0x80 }, s)).toBe(true);
    expect(widens({ kind: 'revoke', keeper: k1 }, s)).toBe(false);
  });
  it('is refused before it is offered where the protocol would refuse it', () => {
    const s = settings();
    expect(changeRefusal({ kind: 'access', on: true }, s)).toBe('keepers.already');
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0 }, s)).toBe('keepers.pickAction');
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x10 }, s)).toBe('keepers.pickAction');
    // The protocol refuses a retired bit, so the app never offers to send one.
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x01 | 0x20 }, s)).toBe('keepers.pickAction');
    expect(changeRefusal({ kind: 'actions', keeper: k1, actions: 0x08 | 0x20 }, s)).toBe('keepers.pickAction');
    expect(changeRefusal({ kind: 'approve', keeper: k1.toLowerCase() as Hex, actions: 0x20 }, s)).toBe('keepers.alreadyApproved');
    const full = settings({ keepers: [1, 2, 3, 4, 5].map((i) => ({ keeper: `0x${String(i).padStart(40, '0')}` as Hex, actions: 0x20 })) });
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x20 }, full)).toBe('keepers.full');
    // #4378 — a stopped keeper does not count toward the five, so a
    // replacement may be approved while the whole list stays under ten.
    const at = (i: number) => `0x${String(i).padStart(40, '0')}` as Hex;
    const oneStopped = settings({ keepers: [1, 2, 3, 4, 5].map((i) => ({ keeper: at(i), actions: 0x20, stopped: i === 3 })) });
    expect(liveKeeperCount(oneStopped)).toBe(4);
    expect(addRoom(oneStopped)).toBe('open');
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x20 }, oneStopped)).toBeNull();
    // An unread stop counts as live: no place is offered that cannot be shown free.
    const unread = settings({ keepers: [1, 2, 3, 4, 5].map((i) => ({ keeper: at(i), actions: 0x20, stopped: i === 3 ? null : false })) });
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x20 }, unread)).toBe('keepers.full');
    // The whole list, stopped keepers included, is bounded at ten.
    const ten = settings({ keepers: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => ({ keeper: at(i), actions: 0x20, stopped: i > 1 })) });
    expect(liveKeeperCount(ten)).toBe(1);
    expect(addRoom(ten)).toBe('listFull');
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x20 }, ten)).toBe('keepers.listFull');
    expect(changeRefusal({ kind: 'actions', keeper: k2, actions: 0x20 }, s)).toBe('keepers.notApproved');
    expect(changeRefusal({ kind: 'actions', keeper: k1, actions: 0x60 }, s)).toBe('keepers.already');
    // A grant still carrying a retired bit: the same live actions clear it, so it is a change.
    const old = settings({ keepers: [{ keeper: k1, actions: 0x01 | 0x20 }] });
    expect(changeRefusal({ kind: 'actions', keeper: k1, actions: 0x20 }, old)).toBeNull();
    expect(widens({ kind: 'actions', keeper: k1, actions: 0x20 }, old)).toBe(false);
    expect(changeRefusal({ kind: 'revoke', keeper: k2 }, s)).toBe('keepers.notApproved');
    expect(changeRefusal({ kind: 'approve', keeper: k2, actions: 0x100 }, s)).toBeNull();
  });
  it('reads as moved when what its receipt states moved, and as landed when it reads back', () => {
    const a = settings();
    expect(changeMoved({ kind: 'revoke', keeper: k1 }, a, settings({ access: false }))).toBe(true);
    expect(changeMoved({ kind: 'actions', keeper: k1, actions: 0x20 }, a, settings({ keepers: [{ keeper: k1, actions: 0x20 }] }))).toBe(true);
    expect(changeMoved({ kind: 'access', on: false }, a, settings({ keepers: [] }))).toBe(false);
    expect(changeLanded({ kind: 'approve', keeper: k2, actions: 0x60 }, settings({ keepers: [{ keeper: k2, actions: 0x60 }] }))).toBe(true);
    expect(changeLanded({ kind: 'revoke', keeper: k1 }, a)).toBe(false);
    expect(changeLanded({ kind: 'access', on: true }, a)).toBe(true);
  });
});

describe('the receipt', () => {
  it("names this app's keeper and states before and after", () => {
    expect(keeperName(k1, k1.toLowerCase(), 'Base Sepolia', copy)).toMatch(/^keepers.networkKeeper:Base Sepolia/);
    const r = keeperReceipt({ kind: 'actions', keeper: k1, actions: 0x20 }, settings(), copy, { chain: 'Base Sepolia', network: null, readAt: 0 });
    expect(r.title).toBe('keepers.titleActions');
    expect(r.rows.map((row) => row.label)).toEqual(['keepers.rowKeeper', 'keepers.rowBefore', 'keepers.rowAfter', 'keepers.rowWhere', 'risk.rowMoves']);
  });
  it('says a grant waits on access when access is off', () => {
    const r = keeperReceipt({ kind: 'approve', keeper: k2, actions: 0x20 }, settings({ access: false }), copy, { chain: 'X', network: null, readAt: 0 });
    expect(r.consequences).toContain('keepers.accessOffNote');
    expect(r.consequences).not.toContain('keepers.accountWideNote');
  });
  it('says when a grant adds an action no loan has to name the keeper for', () => {
    const adds = keeperReceipt({ kind: 'actions', keeper: k1, actions: 0x20 | 0x100 }, settings({ keepers: [{ keeper: k1, actions: 0x20 }] }), copy, { chain: 'X', network: null, readAt: 0 });
    expect(adds.consequences).toContain('keepers.accountWideNote');
    const keeps = keeperReceipt({ kind: 'actions', keeper: k1, actions: 0x100 }, settings({ keepers: [{ keeper: k1, actions: 0x120 }] }), copy, { chain: 'X', network: null, readAt: 0 });
    expect(keeps.consequences).not.toContain('keepers.accountWideNote');
  });
  it('names a retired bit a grant still holds, and says a save clears it', () => {
    expect(actionsLine(0x01 | 0x20, copy)).toBe('keepers.actExtend · keepers.retiredItem:keepers.retiredCompleteSale');
    expect(actionsLine(0x08, copy)).toBe('keepers.retiredItem:keepers.retiredStartPreclose');
    expect(retiredList(0x20, copy)).toBeNull();
    const old = settings({ keepers: [{ keeper: k1, actions: 0x04 | 0x08 | 0x20 }] });
    const r = keeperReceipt({ kind: 'actions', keeper: k1, actions: 0x20 }, old, copy, { chain: 'X', network: null, readAt: 0 });
    expect(r.consequences).toContain('keepers.retiredCleared:keepers.retiredStartSale, keepers.retiredStartPreclose');
    const plain = keeperReceipt({ kind: 'actions', keeper: k1, actions: 0x20 }, settings(), copy, { chain: 'X', network: null, readAt: 0 });
    expect(plain.consequences.some((c) => typeof c === 'string' && c.startsWith('keepers.retiredCleared'))).toBe(false);
  });
});

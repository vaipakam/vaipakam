import { describe, expect, it } from 'vitest';
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeEventTopics,
  getAbiItem,
  type Log,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { copy } from '../content/copy';
import { withdrawalDoneText, withdrawalNotes, withdrawalReceives, withdrawalRefusalText } from '../lib/withdrawalText';
import {
  ownWithdrawalPlan,
  readWithdrawLimit,
  sameWithdrawalPlan,
  withdrawalOutcome,
  withdrawalSendable,
  type LimitRead,
  type OwnWithdrawalPlan,
} from './ownWithdrawal';
import { ASSET_KIND, MAX_OPEN_ROWS, type ProtectedAccountRecord, type ProtectedAccountSnapshot } from './protectedAccount';

const ME = '0x00000000000000000000000000000000000000a1' as const;
const SAFE = '0x00000000000000000000000000000000000000b2' as const;
const CTL = '0x00000000000000000000000000000000000000c0' as const;
const TOKEN = '0x00000000000000000000000000000000000000e2' as const;
const DAY = 86_400;

type Over = { record?: Partial<ProtectedAccountRecord>; rows?: number } & Partial<Omit<ProtectedAccountSnapshot, 'record'>>;
/** An unprotected account with a vault, nothing queued and no pause. */
const snap = ({ record, rows = 0, ...over }: Over = {}) =>
  ({
    supported: true,
    recordFailed: false,
    record: { enabled: false, locked: false, retired: false, requireCosign: false, delaySeconds: 2 * DAY, controller: CTL, ...record },
    payouts: Array.from({ length: rows }),
    escapeOpen: false,
    recovery: { inForce: null, pending: null, pendingAt: 0n, recovered: false },
    vault: SAFE,
    ...over,
  }) as unknown as ProtectedAccountSnapshot;
const on = (record: Partial<ProtectedAccountRecord> = {}, rest: Over = {}) => snap({ ...rest, record: { enabled: true, ...record } });
const inForce = { inForce: SAFE, pending: null, pendingAt: 0n, recovered: false };

const CLEAR: LimitRead = { kind: 'clear' };
const waits = (delaySeconds: number): LimitRead => ({ kind: 'waits', delaySeconds });

describe('where the account\'s own withdrawal goes', () => {
  it('pays the wallet at once with protection off and nothing for the limit to hold', () => {
    expect(ownWithdrawalPlan(snap(), false, CLEAR)).toEqual({ kind: 'wallet', viaEscape: false });
    expect(ownWithdrawalPlan(snap(), false, { kind: 'notAsked' })).toEqual({ kind: 'wallet', viaEscape: false });
  });
  it('queues the whole amount for the limit\'s wait with protection off', () => {
    const plan = ownWithdrawalPlan(snap(), false, waits(DAY));
    expect(plan).toEqual({ kind: 'queued', delaySeconds: DAY, by: 'limit', limit: 'none', cosign: false });
    expect(withdrawalNotes(plan)).toEqual([copy.withdrawal.limited('1 day')]);
    expect(withdrawalReceives(plan, '5 VPFI')).toContain(copy.withdrawal.toQueue('5 VPFI'));
  });
  it('waits the later of the account\'s own delay and the limit\'s with protection on', () => {
    expect(ownWithdrawalPlan(on(), false, CLEAR)).toEqual({ kind: 'queued', delaySeconds: 2 * DAY, by: 'protection', limit: 'none', cosign: false });
    expect(ownWithdrawalPlan(on(), false, waits(DAY))).toMatchObject({ delaySeconds: 2 * DAY, limit: 'none' });
    const longer = ownWithdrawalPlan(on({ requireCosign: true }), false, waits(3 * DAY));
    expect(longer).toMatchObject({ delaySeconds: 3 * DAY, limit: 'longer', cosign: true });
    expect(withdrawalNotes(longer)).toEqual([copy.withdrawal.queued('3 days'), copy.withdrawal.limitLonger, copy.withdrawal.cosign]);
  });
  it('refuses a full queue only where the withdrawal would queue', () => {
    expect(ownWithdrawalPlan(on({}, { rows: MAX_OPEN_ROWS }), false, CLEAR).kind).toBe('queueFull');
    expect(ownWithdrawalPlan(snap({ rows: MAX_OPEN_ROWS }), false, waits(DAY)).kind).toBe('queueFull');
    expect(ownWithdrawalPlan(snap({ rows: MAX_OPEN_ROWS }), false, CLEAR).kind).toBe('wallet');
  });
  it('refuses a locked account and the old wallet of a moved one, and lets its manager withdraw', () => {
    expect(ownWithdrawalPlan(on({ locked: true }), false, CLEAR).kind).toBe('locked');
    expect(ownWithdrawalPlan(on({ retired: true }), false, CLEAR)).toEqual({ kind: 'retired', controller: CTL });
    expect(ownWithdrawalPlan(on({ retired: true }), false, CLEAR, true).kind).toBe('queued');
  });
  it('pays a recovery address in force during an emergency exit, whatever the protection, lock or queue', () => {
    const open = { escapeOpen: true, recovery: inForce };
    expect(ownWithdrawalPlan(snap(open), false, { kind: 'notAsked' })).toEqual({ kind: 'recovery', to: SAFE, viaEscape: true });
    const plan = ownWithdrawalPlan(on({ locked: true }, { ...open, rows: MAX_OPEN_ROWS }), false, { kind: 'notAsked' });
    expect(plan).toEqual({ kind: 'recovery', to: SAFE, viaEscape: false });
    expect(withdrawalNotes(plan).join(' ')).toContain(SAFE);
    expect(withdrawalReceives(plan, '5 VPFI')).not.toContain(copy.withdrawal.toWallet('5 VPFI'));
  });
  it('without one, pays an unprotected wallet through the exit and queues nothing for a protected account', () => {
    expect(ownWithdrawalPlan(snap({ escapeOpen: true }), false, { kind: 'notAsked' })).toEqual({ kind: 'wallet', viaEscape: true });
    expect(ownWithdrawalPlan(on({}, { escapeOpen: true }), false, { kind: 'notAsked' }).kind).toBe('pausedQueue');
  });
  it('does not name a recovery address outside an emergency exit', () => {
    expect(ownWithdrawalPlan(snap({ recovery: inForce }), false, CLEAR).kind).toBe('wallet');
  });
  it('says which part is unread, and never treats it as paid at once', () => {
    const what = (s: ProtectedAccountSnapshot | undefined, failed: boolean, l: LimitRead) => {
      const p = ownWithdrawalPlan(s, failed, l);
      expect(withdrawalSendable(p)).toBe(false);
      expect(withdrawalRefusalText(p)).toBeTruthy();
      return p.kind === 'unread' ? p.what : p.kind;
    };
    expect(what(snap(), true, CLEAR)).toBe('protection');
    expect(what(snap({ recordFailed: true }), false, CLEAR)).toBe('protection');
    expect(what(on({}, { payouts: null }), false, CLEAR)).toBe('protection');
    expect(what(on({}, { escapeOpen: null }), false, CLEAR)).toBe('escape');
    expect(what(snap({ escapeOpen: true, recovery: null }), false, { kind: 'notAsked' })).toBe('recovery');
    expect(what(snap(), false, { kind: 'failed' })).toBe('limit');
  });
  it('is only checking while a read is still running', () => {
    for (const p of [ownWithdrawalPlan(undefined, false, CLEAR), ownWithdrawalPlan(snap(), false, { kind: 'checking' })]) {
      expect(p.kind).toBe('checking');
      expect(withdrawalSendable(p)).toBe(false);
      expect(withdrawalRefusalText(p)).toBeNull();
    }
  });
  it('still queues a protected account when only the limit is unread, and says so', () => {
    const p = ownWithdrawalPlan(on(), false, { kind: 'failed' });
    expect(p).toMatchObject({ kind: 'queued', delaySeconds: 2 * DAY, limit: 'unread' });
    expect(withdrawalNotes(p)).toContain(copy.withdrawal.limitMaybe);
  });
  it('sees a change of destination, wait or route, and no change in the same answer', () => {
    const p = ownWithdrawalPlan(on(), false, CLEAR);
    expect(sameWithdrawalPlan(p, ownWithdrawalPlan(on(), false, CLEAR))).toBe(true);
    expect(sameWithdrawalPlan(p, ownWithdrawalPlan(on(), false, waits(3 * DAY)))).toBe(false);
    const to = (a: string): OwnWithdrawalPlan => ({ kind: 'recovery', to: a as typeof SAFE, viaEscape: true });
    expect(sameWithdrawalPlan(to(SAFE), to(CTL))).toBe(false);
    expect(sameWithdrawalPlan(to(SAFE), to(SAFE.toUpperCase().replace('0X', '0x')))).toBe(true);
  });
});

describe('the withdrawal limit read', () => {
  const ask = { kind: ASSET_KIND.ERC20, asset: TOKEN, amount: 5n };
  const client = (answer: () => unknown) => ({ readContract: async () => answer() }) as unknown as Parameters<typeof readWithdrawLimit>[0];
  const revert = (raw: `0x${string}`) =>
    new BaseError('read failed', {
      cause: new ContractFunctionRevertedError({ abi: DIAMOND_ABI_VIEM as never, data: raw, functionName: 'wouldWait' }),
    });
  it('takes the wait from the contract\'s own answer', async () => {
    expect(await readWithdrawLimit(client(() => [0, 5n, 0n]), SAFE, ME, ask)).toEqual({ kind: 'clear' });
    expect(await readWithdrawLimit(client(() => [2, 5n, 86_400n]), SAFE, ME, ask)).toEqual({ kind: 'waits', delaySeconds: DAY });
  });
  it('holds nothing where the network has no limit, and throws any other failure', async () => {
    const fail = (e: unknown) => client(() => { throw e; });
    expect(await readWithdrawLimit(fail(revert('0xa9ad62f8')), SAFE, ME, ask)).toEqual({ kind: 'clear' });
    await expect(readWithdrawLimit(fail(new Error('timeout')), SAFE, ME, ask)).rejects.toThrow('timeout');
  });
});

describe('what a confirmed withdrawal did', () => {
  const log = (eventName: 'VaultWithdrawRequested' | 'EscapeWithdrawal', args: Record<string, unknown>): Log => {
    const item = getAbiItem({ abi: DIAMOND_ABI_VIEM, name: eventName }) as {
      inputs: readonly { name: string; type: string; indexed?: boolean }[];
    };
    const data = item.inputs.filter((i) => !i.indexed);
    return {
      address: '0x0000000000000000000000000000000000000d00',
      topics: encodeEventTopics({ abi: DIAMOND_ABI_VIEM, eventName, args } as never) as Log['topics'],
      data: encodeAbiParameters(data as never, data.map((i) => args[i.name]) as never),
      blockHash: null, blockNumber: null, logIndex: null, transactionHash: null, transactionIndex: null, removed: false,
    } as Log;
  };
  const wallet: OwnWithdrawalPlan = { kind: 'wallet', viaEscape: false };
  const asked = (recipient: string, queued: boolean, account: string = ME) =>
    log('VaultWithdrawRequested', { account, asset: TOKEN, kind: 0, tokenId: 0n, amount: 5n, recipient, queued });
  it('is read from the withdrawal\'s own record, whatever was expected', () => {
    expect(withdrawalOutcome([asked(ME, false)], ME, ME, wallet)).toEqual({ kind: 'wallet' });
    expect(withdrawalOutcome([asked(ME, true)], ME, ME, wallet)).toEqual({ kind: 'queued' });
    const paid = withdrawalOutcome([asked(SAFE, false)], ME, ME, wallet);
    expect(paid?.kind).toBe('recovery');
    expect(withdrawalDoneText(paid).toLowerCase()).toContain(SAFE);
  });
  it('is null when the transaction holds no withdrawal of this account', () => {
    expect(withdrawalOutcome([], ME, ME, wallet)).toBeNull();
    expect(withdrawalOutcome([asked(CTL, false, CTL)], ME, ME, wallet)).toBeNull();
    expect(withdrawalDoneText(null)).toBe(copy.withdrawal.doneUnread);
  });
  it('takes the emergency exit\'s destination from what was confirmed, since its record names none', () => {
    const exit = log('EscapeWithdrawal', { account: ME, asset: TOKEN, tokenId: 0n, amount: 5n });
    expect(withdrawalOutcome([exit], ME, ME, { kind: 'wallet', viaEscape: true })).toEqual({ kind: 'wallet' });
    expect(withdrawalOutcome([exit], ME, ME, { kind: 'recovery', to: SAFE, viaEscape: true })).toEqual({ kind: 'recovery', to: SAFE });
  });
});

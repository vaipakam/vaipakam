import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionData, type Abi, type Log } from 'viem';
import { BALANCE, INTENT, type IntentRecord } from './autoLend';
import { hasEnded, manageBlocks, manageCall, manageLogs, manageOffers, type ManageDraft, type ManageFacts } from './manage';
import { NO_RENEWAL } from './renewal';
import { copyEntry } from '../copy/useCopy';
import { manageKey, manageReceipt, type ManageReview } from './manageReview';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const WETH = '0x2222222222222222222222222222222222222222' as Hex;
const ME = '0x3333333333333333333333333333333333333333' as Hex;
const DIAMOND = '0x4444444444444444444444444444444444444444' as Hex;
const NOW = 1_800_000_000n;
const DAY = 86_400n;

const intent = (over: Partial<IntentRecord> = {}): IntentRecord => ({
  active: true,
  maxExposure: 1000n,
  minRateBps: 500n,
  maxInitLtvBps: 6000,
  maxDurationDays: 30,
  minFillAmount: 100n,
  requiresKeeperAuth: false,
  termsSetAt: NOW - DAY,
  lendUntil: 0n,
  acceptsProRata: false,
  linkKind: 0,
  linkMarginBps: 0,
  ...over,
});
const facts = (over: Partial<ManageFacts> = {}): ManageFacts => ({
  blockNumber: 1n,
  chainNow: NOW,
  intent: intent(),
  unlent: 400n,
  lent: 600n,
  protocolPaused: false,
  escapeOpen: false,
  exit: null,
  lendingPaused: false,
  collateralPaused: false,
  balance: 1000n,
  allowance: 0n,
  vaultSpendable: 0n,
  protection: null,
  ...over,
});
const PAIR = { collateral: WETH, slot: 0 };
const draft = (kind: ManageDraft['kind'], amount: bigint): ManageDraft =>
  kind === 'add' ? { kind, lending: USDC, pair: PAIR, amount, renewal: NO_RENEWAL } : { kind, lending: USDC, pair: PAIR, amount };
/** A signed LendingBalance commitment, as the send carries it. */
const PROOF = { proof: 1, nonce: 7n, deadline: 99n, sig: '0x12' as Hex };
/** #4096 — a take-back from a balance no setting lends. */
const loose = (amount: bigint): ManageDraft => ({ kind: 'takeBack', lending: USDC, pair: null, amount });
const looseFacts = (over: Partial<ManageFacts> = {}) => facts({ intent: null, lent: null, collateralPaused: null, ...over });
const kinds = (d: ManageDraft, f: ManageFacts) => manageBlocks(d, f).map((b) => b.kind);

describe('manageBlocks', () => {
  it('adds only to a running Auto-lend that can still lend, with the money in the wallet', () => {
    expect(kinds(draft('add', 100n), facts())).toEqual([]);
    expect(kinds(draft('add', 100n), facts({ intent: intent({ active: false }) }))).toEqual(['stopped']);
    expect(kinds(draft('add', 100n), facts({ intent: intent({ lendUntil: NOW + DAY - 1n }) }))).toEqual(['ended']);
    expect(kinds(draft('add', 2000n), facts())).toEqual(['balance']);
    expect(kinds(draft('add', 0n), facts())).toEqual(['zero']);
  });

  it('needs in the wallet only what the vault does not pay (#3811)', () => {
    // The vault's spendable money is taken first, so 2000 with 1500 there
    // needs only 500 of the wallet's 1000.
    expect(kinds(draft('add', 2000n), facts({ vaultSpendable: 1500n }))).toEqual([]);
    expect(kinds(draft('add', 2000n), facts({ vaultSpendable: 500n }))).toEqual(['balance']);
  });

  it('an open escape route lets money be taken back while the protocol is paused, and nothing be added', () => {
    const open = { protocolPaused: true, escapeOpen: true };
    expect(kinds(draft('takeBack', 100n), facts(open))).toEqual([]);
    expect(kinds(draft('stop', 100n), facts(open))).toEqual([]);
    expect(kinds(draft('add', 100n), facts(open))).toEqual(['protocolPaused']);
    expect(kinds(draft('takeBack', 100n), facts({ protocolPaused: true, escapeOpen: null }))).toEqual(['unread']);
  });

  it('a paused asset stops adding but not taking back; a paused protocol stops both', () => {
    expect(kinds(draft('add', 100n), facts({ collateralPaused: true }))).toEqual(['assetPaused']);
    expect(kinds(draft('takeBack', 100n), facts({ lendingPaused: true }))).toEqual([]);
    expect(kinds(draft('add', 100n), facts({ protocolPaused: true }))).toEqual(['protocolPaused']);
    expect(kinds(draft('takeBack', 100n), facts({ protocolPaused: true }))).toEqual(['protocolPaused']);
    expect(kinds(draft('add', 100n), facts({ lendingPaused: null }))).toEqual(['unread']);
  });

  it('takes back only money set aside and not lent, even from a stopped one', () => {
    expect(kinds(draft('takeBack', 400n), facts())).toEqual([]);
    expect(kinds(draft('takeBack', 401n), facts())).toEqual(['aboveUnlent']);
    expect(kinds(draft('takeBack', 100n), facts({ intent: intent({ active: false }) }))).toEqual([]);
    expect(kinds(draft('takeBack', 0n), facts())).toEqual(['zero']);
  });

  it('a pause blocks only the take-back a stop carries, never the stop itself', () => {
    expect(kinds(draft('stop', 0n), facts({ protocolPaused: true }))).toEqual([]);
    expect(kinds(draft('stop', 400n), facts({ protocolPaused: true }))).toEqual(['protocolPaused']);
    expect(kinds(draft('stop', 0n), facts({ intent: intent({ active: false }) }))).toEqual(['stopped']);
  });
});

describe('manageCall', () => {
  it('adds and takes back with one call each', () => {
    // #3379 B3 part 2c-3a: adding carries the renewal terms and the owner's
    // signed commitment, and is never built without it.
    expect(() => manageCall(draft('add', 100n), ME)).toThrow(/LendingBalance/);
    const add = manageCall(draft('add', 100n), ME, PROOF);
    expect(decodeFunctionData({ abi: BALANCE, data: encode(add) })).toMatchObject({ functionName: 'addLendingBalance', args: [USDC, 100n, 0n, false, 0n, PROOF] });
    const back = manageCall(draft('takeBack', 50n), ME);
    expect(decodeFunctionData({ abi: BALANCE, data: encode(back) })).toMatchObject({ functionName: 'withdrawLendingBalance', args: [ME, USDC, 50n, ME, 50n] });
  });

  it('stops alone, or stops and takes back in one batch', () => {
    expect(manageCall(draft('stop', 0n), ME).functionName).toBe('cancelLenderIntent');
    const both = manageCall(draft('stop', 400n), ME);
    expect(both.functionName).toBe('multicall');
    const calls = (both.args as unknown as [readonly { callData: Hex; allowFailure: boolean }[]])[0];
    expect(calls.map((c) => decodeFunctionData({ abi: [...INTENT, ...BALANCE], data: c.callData }).functionName)).toEqual(['cancelLenderIntent', 'withdrawLendingBalance']);
    expect(calls.every((c) => c.allowFailure === false)).toBe(true);
  });
});

function encode(call: ReturnType<typeof manageCall>): Hex {
  return encodeFunctionData({ abi: call.abi as Abi, functionName: call.functionName, args: call.args as readonly unknown[] });
}

describe('manageLogs', () => {
  const cancelled = (owner: Hex, slot = 0): Log =>
    ({
      address: DIAMOND,
      topics: encodeEventTopics({ abi: INTENT, eventName: 'LenderIntentCancelled', args: { owner, lendingAsset: USDC, collateralAsset: WETH } } as never),
      data: encodeAbiParameters([{ type: 'uint8' }], [slot]),
    }) as unknown as Log;
  // #3811 — the balance events: LendingBalanceAdded(owner, lendingAsset;
  // amount, fromWallet, newBalance) and LendingBalanceWithdrawn(owner,
  // lendingAsset, by; amount, newBalance, outcome, payoutId).
  const added = (owner: Hex, asset: Hex, amount: bigint): Log =>
    ({
      address: DIAMOND,
      topics: encodeEventTopics({ abi: BALANCE, eventName: 'LendingBalanceAdded', args: { owner, lendingAsset: asset } } as never),
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [amount, amount, amount]),
    }) as unknown as Log;
  const withdrawn = (owner: Hex, amount: bigint, outcome = 0): Log =>
    ({
      address: DIAMOND,
      topics: encodeEventTopics({ abi: BALANCE, eventName: 'LendingBalanceWithdrawn', args: { owner, lendingAsset: USDC, by: owner } } as never),
      data: encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint8' }, { type: 'uint256' }], [amount, 0n, outcome, outcome === 1 ? 4n : 0n]),
    }) as unknown as Log;

  it('reads what this wallet added and took back in the asset and whether it stopped this pair and slot, and nothing else', () => {
    const other = '0x5555555555555555555555555555555555555555' as Hex;
    const logs = [
      added(ME, USDC, 100n),
      withdrawn(ME, 40n),
      cancelled(ME),
      added(other, USDC, 999n),
      added(ME, WETH, 888n),
      cancelled(ME, 1),
    ];
    expect(manageLogs(logs, DIAMOND, ME, USDC, PAIR)).toEqual({ funded: 100n, fromWallet: 100n, withdrawn: 40n, kept: 0n, stopped: true });
    expect(manageLogs([], DIAMOND, ME, USDC, PAIR)).toEqual({ funded: null, fromWallet: null, withdrawn: null, kept: 0n, stopped: false });
    // What a locked account's take-back left free in the vault is told apart.
    expect(manageLogs([withdrawn(ME, 40n, 2)], DIAMOND, ME, USDC, PAIR)).toMatchObject({ withdrawn: 40n, kept: 40n });
    expect(manageLogs([withdrawn(ME, 40n, 1)], DIAMOND, ME, USDC, PAIR)).toMatchObject({ withdrawn: 40n, kept: 0n });
    // With no setting named, no stop is read from the logs.
    expect(manageLogs(logs, DIAMOND, ME, USDC, null)).toEqual({ funded: 100n, fromWallet: 100n, withdrawn: 40n, kept: 0n, stopped: false });
  });
});

describe('a take-back with no setting (#4096)', () => {
  it('takes back from the asset balance with the one withdraw call', () => {
    const back = manageCall(loose(50n), ME);
    expect(decodeFunctionData({ abi: BALANCE, data: encode(back) })).toMatchObject({ functionName: 'withdrawLendingBalance', args: [ME, USDC, 50n, ME, 50n] });
  });

  it('names the recovery address an open escape route pays, stopped with it or not', () => {
    const paid = '0x00000000000000000000000000000000000000bb' as const;
    const back = manageCall(loose(50n), ME, null, paid);
    expect(decodeFunctionData({ abi: BALANCE, data: encode(back) }).args?.[3]).toMatch(new RegExp(paid, 'i'));
  });

  it('is blocked only by the amount and the protocol pause, never by a missing setting', () => {
    expect(kinds(loose(400n), looseFacts())).toEqual([]);
    expect(kinds(loose(0n), looseFacts())).toEqual(['zero']);
    expect(kinds(loose(401n), looseFacts())).toEqual(['aboveUnlent']);
    expect(kinds(loose(10n), looseFacts({ protocolPaused: true }))).toEqual(['protocolPaused']);
    expect(kinds(loose(10n), looseFacts({ lendingPaused: true }))).toEqual([]);
  });

  it('names the balance, not a pair, and says it changes no setting', () => {
    const copy = { text: (k: string) => k, format: (k: string) => k } as never;
    const review: ManageReview = { draft: loose(100n), identity: 'x', readAt: 0, facts: looseFacts(), blocks: [], approvalSteps: 0, route: 'wallet', short: null, verdict: { kind: 'ok' } };
    const r = manageReceipt(review, null, copy);
    expect(r.rows[0]?.value).toEqual({ kind: 'text', text: 'autoLend.mWhatBalance' });
    expect(r.consequences).toContain('autoLend.mLoseBalanceOnly');
    expect(r.consequences).not.toContain('autoLend.mLoseLent');
    expect(manageKey(review)).toBe(manageKey({ ...review }));
  });
});

describe('manageOffers and hasEnded', () => {
  it('offers the steps that fit where an Auto-lend stands', () => {
    expect(manageOffers(true, false, 10n)).toEqual(['add', 'takeBack', 'stop']);
    expect(manageOffers(true, true, 10n)).toEqual(['takeBack', 'stop']);
    expect(manageOffers(false, false, 10n)).toEqual(['takeBack']);
    expect(manageOffers(false, false, 0n)).toEqual([]);
  });

  it('ends when its date leaves no day-long loan', () => {
    expect(hasEnded(intent(), NOW)).toBe(false);
    expect(hasEnded(intent({ lendUntil: NOW + DAY }), NOW)).toBe(false);
    expect(hasEnded(intent({ lendUntil: NOW + DAY - 1n }), NOW)).toBe(true);
  });
});

describe('manageReceipt', () => {
  const copy = { text: (k: string) => k, format: (k: string) => k } as never;

  // #4944, #3379 — a limit of 0 signs "no renewal", never "no limit", and the
  // vault applies the terms: the text says that repaid money is then not lent.
  it('states a signed renewal limit of 0 as nothing lent again, and either limit as applied by the vault', () => {
    const add = (renewal: typeof NO_RENEWAL) => manageReceipt({ draft: { ...draft('add', 100n), renewal } as ManageDraft, identity: 'x', readAt: 0, facts: facts(), blocks: [], approvalSteps: 0, route: null, short: null, verdict: { kind: 'ok' } }, null, copy);
    const row = (r: ReturnType<typeof add>) => r.rows.find((x) => x.label === 'autoLend.rowRenewCeiling');
    const none = add(NO_RENEWAL);
    expect(row(none)).toMatchObject({ value: { kind: 'text', text: 'autoLend.renewNone' }, binding: true });
    const some = add({ ceiling: 500n, interest: true, until: NOW + DAY });
    expect(row(some)).toMatchObject({ value: { kind: 'amount', amount: 500n }, binding: true });
    for (const r of [none, some]) expect(r.consequences).toContain('autoLend.loseRenewalTerms');

    const zero = copyEntry('autoLend.renewNone').text;
    expect(zero).toMatch(/repaid money is not lent again/);
    for (const key of ['autoLend.renewCeilingHint', 'autoLend.renewNone', 'autoLend.loseRenewalTerms'] as const) {
      expect(copyEntry(key).text).not.toMatch(/no limit|unlimited/i);
      expect(copyEntry(key).text).not.toMatch(/not apply|not applied|alone decides/i);
    }
    for (const key of ['autoLend.renewCeilingHint', 'autoLend.loseRenewalTerms'] as const) {
      expect(copyEntry(key).text).toMatch(/[Yy]our vault applies (it|them)/);
      expect(copyEntry(key).text).toMatch(/re-lend setting must also be on/);
    }
  });

  const review = (route: ManageReview['route']): ManageReview => ({
    draft: draft('takeBack', 100n),
    identity: 'x',
    readAt: 0,
    facts: facts(),
    blocks: [],
    approvalSteps: 0,
    route,
    short: null,
    verdict: { kind: 'ok' },
  });
  const to = (route: ManageReview['route']) => manageReceipt(review(route), null, copy).rows.find((r) => r.label === 'autoLend.mRowTo')?.value;

  it('states where a take-back is paid, and leaves an unread route unknown', () => {
    expect(to('credit')).toEqual({ kind: 'text', text: 'payout.toCredit' });
    expect(to('wallet')).toEqual({ kind: 'text', text: 'autoLend.mToWallet' });
    expect(to('unknown')).toEqual({ kind: 'unknown', why: 'receipt.unknown' });
    expect(to(null)).toEqual({ kind: 'unknown', why: 'receipt.unknown' });
  });
});

describe('manageKey', () => {
  it('moves when any term of the instruction moves', () => {
    const r = (f: ManageFacts): ManageReview => ({
      draft: draft('add', 100n),
      identity: 'x',
      readAt: 0,
      facts: f,
      blocks: [],
      approvalSteps: 0,
      route: null,
      short: null,
      verdict: { kind: 'ok' },
    });
    const base = manageKey(r(facts()));
    expect(manageKey(r(facts()))).toBe(base);
    expect(manageKey(r(facts({ intent: intent({ maxExposure: 2000n }) })))).not.toBe(base);
    expect(manageKey(r(facts({ intent: intent({ termsSetAt: NOW }) })))).not.toBe(base);
  });
});

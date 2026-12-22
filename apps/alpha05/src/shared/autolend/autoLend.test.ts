import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeEventTopics, encodeAbiParameters, type Abi, type Log } from 'viem';
import { MulticallFacetABI } from '@vaipakam/contracts/abis';
import {
  autoLendDraft,
  replacedRecord,
  setupSteps,
  bpsText,
  DEFAULT_AUTOLEND_INPUT,
  earliestLendUntil,
  fillPosture,
  fundingMeasured,
  inputFromIntent,
  BALANCE,
  INTENT,
  ltvCapBlock,
  lendUntilSeconds,
  daysUntil,
  localToday,
  parseAutoLend,
  resolvedMinFill,
  setAsideAfter,
  setupBlocks,
  setupCall,
  setupLogs,
  type AutoLendInput,
  type IntentRecord,
  type SetupFacts,
} from './autoLend';
import { autoLendOption, stoppedRecord } from './lendChoice';
import { autoLendState, balanceOnly, shareLentByAsset, sortMyAutoLend, type MyAutoLend } from './myAutoLend';

type Hex = `0x${string}`;
const USDC = '0x1111111111111111111111111111111111111111' as Hex;
const WETH = '0x2222222222222222222222222222222222222222' as Hex;
const ME = '0x3333333333333333333333333333333333333333' as Hex;
const DIAMOND = '0x4444444444444444444444444444444444444444' as Hex;
const E6 = 10n ** 6n;
const NOW = 1_800_000_000n;
const DAY = 86_400n;

// The renewal limit is always typed by the owner; 0 (no renewal) here.
const input = (over: Partial<AutoLendInput> = {}): AutoLendInput => ({ ...DEFAULT_AUTOLEND_INPUT, amount: '1000', rate: '8', renewCeiling: '0', ...over });
/** A signed LendingBalance commitment, as the send carries it. */
const PROOF = { proof: 1, nonce: 7n, deadline: 99n, sig: '0x12' as Hex };
const parse = (over: Partial<AutoLendInput> = {}, advanced = false) => parseAutoLend(input(over), 6, 365, advanced, '2027-01-10');
const parsed = (over: Partial<AutoLendInput> = {}, advanced = false) => {
  const p = parse(over, advanced);
  if (!p.ok) throw new Error(JSON.stringify(p.errors));
  return p.parsed;
};

const NONE: IntentRecord = {
  active: false,
  maxExposure: 0n,
  minRateBps: 0n,
  maxInitLtvBps: 0,
  maxDurationDays: 0,
  minFillAmount: 0n,
  requiresKeeperAuth: false,
  termsSetAt: 0n,
  lendUntil: 0n,
  acceptsProRata: false,
  linkKind: 0,
  linkMarginBps: 0,
};
const RECORD: IntentRecord = {
  ...NONE,
  active: true,
  maxExposure: 2000n * E6,
  minRateBps: 550n,
  maxInitLtvBps: 6000,
  maxDurationDays: 60,
  minFillAmount: 200n * E6,
  termsSetAt: NOW - DAY,
};

function facts(over: Partial<SetupFacts> = {}): SetupFacts {
  return {
    blockNumber: 10n,
    chainNow: NOW,
    existing: null,
    record: NONE,
    unlent: 0n,
    lent: 0n,
    priority: false,
    minFillValue: 10n * 10n ** 18n,
    floor: 10n * E6,
    minTermsAgeSec: 3600n,
    gates: { protocolPaused: false, matching: false, intents: false, keepers: false, aggregators: false },
    balance: 5000n * E6,
    allowance: 0n,
    vaultSpendable: 0n,
    ...over,
  };
}

describe('the Auto-lend form', () => {
  it('parses every figure exactly, in the token’s units and in basis points', () => {
    const p = parsed({ amount: '1000.5', rate: '7.25', ltv: '65', days: '90', proRata: true });
    expect(p).toMatchObject({ fund: 1_000_500_000n, minRateBps: 725n, maxInitLtvBps: 6500, maxDurationDays: 90, acceptsProRata: true, maxExposure: null, minFill: null });
  });

  it('refuses more decimals than the token has and a term past the network’s longest, and takes a 0% lowest rate', () => {
    const p = parse({ amount: '1.0000001', rate: '0', days: '400' });
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.errors).toEqual({ amount: 'decimals', days: 'high' });
  });

  it('refuses an end date that is not after today, and keeps an empty one as none', () => {
    const past = parse({ setPeriod: true, lendUntil: '2027-01-10' });
    expect(!past.ok && past.errors.lendUntil).toBe('past');
    expect(parsed({ lendUntil: '' }).lendUntilDate).toBeNull();
    expect(parsed({ setPeriod: true, lendUntil: '2027-02-01' }).lendUntilDate).toBe('2027-02-01');
    // #3763: open-ended unless the lender chooses a set period.
    expect(parsed({ setPeriod: false, lendUntil: '2027-02-01' }).lendUntilDate).toBeNull();
    const empty = parse({ setPeriod: true, lendUntil: '' });
    expect(!empty.ok && empty.errors.lendUntil).toBe('date');
  });

  it('ignores the Advanced limits outside Advanced, so a hidden figure never reaches the protocol', () => {
    expect(parsed({ exposure: '50', minFill: '1' }, false)).toMatchObject({ maxExposure: null, minFill: null });
    expect(parsed({ exposure: '2000', minFill: '100' }, true)).toMatchObject({ maxExposure: 2000n * E6, minFill: 100n * E6 });
  });

  it('refuses a smallest loan above the most lent out at once', () => {
    const p = parse({ exposure: '50', minFill: '60' }, true);
    expect(!p.ok && p.errors.minFill).toBe('aboveExposure');
  });

  it('takes the end date as the last second of that day where the reader is', () => {
    const s = lendUntilSeconds('2027-02-01');
    expect(s).toBe(BigInt(Math.floor(new Date(2027, 1, 1, 23, 59, 59).getTime() / 1000)));
    expect(localToday(new Date(2027, 0, 5, 9))).toBe('2027-01-05');
  });
});

describe('the smallest loan', () => {
  it('defaults to a tenth of the most lent out at once, rounded up, at least the network minimum', () => {
    expect(resolvedMinFill(parsed({ amount: '1000' }), 10n * E6)).toBe(100n * E6);
    expect(resolvedMinFill(parsed({ amount: '50' }), 10n * E6)).toBe(10n * E6);
  });

  it('never exceeds the most lent out at once, and is unknown when the minimum is unread', () => {
    expect(resolvedMinFill(parsed({ amount: '5' }), 10n * E6)).toBe(5n * E6);
    expect(resolvedMinFill(parsed({ amount: '1000' }), null)).toBeNull();
  });

  it('keeps a typed smallest loan as typed', () => {
    expect(resolvedMinFill(parsed({ minFill: '42' }, true), null)).toBe(42n * E6);
  });
});

describe('what stops a setup before any dry run', () => {
  it('refuses a pair that already has an Auto-lend, since setting it again replaces its terms', () => {
    const d = autoLendDraft(USDC, WETH, parsed());
    const existing = { active: true } as SetupFacts['existing'];
    expect(setupBlocks(d, facts({ existing })).map((b) => b.kind)).toContain('exists');
  });

  it('asks for an end date the protocol takes: the terms age, then one day-long loan', () => {
    const d = { ...autoLendDraft(USDC, WETH, parsed()), lendUntil: NOW + DAY };
    const blocks = setupBlocks(d, facts());
    expect(blocks).toContainEqual({ kind: 'lendUntil', earliest: earliestLendUntil(NOW, 3600n) });
    expect(earliestLendUntil(NOW, 3600n)).toBe(NOW + 3600n + DAY);
    expect(setupBlocks({ ...d, lendUntil: NOW + 3600n + DAY }, facts()).map((b) => b.kind)).not.toContain('lendUntil');
  });

  it('names a smallest loan below the network minimum, an unread minimum and a short wallet', () => {
    const small = autoLendDraft(USDC, WETH, parsed({ amount: '5' }));
    expect(setupBlocks(small, facts())).toContainEqual({ kind: 'belowFloor', floor: 10n * E6 });
    expect(setupBlocks(autoLendDraft(USDC, WETH, parsed()), facts({ floor: null })).map((b) => b.kind)).toContain('floorUnread');
    expect(setupBlocks(autoLendDraft(USDC, WETH, parsed()), facts({ balance: 10n }))).toContainEqual({ kind: 'balance', balance: 10n });
  });

  it('stops a smallest loan above the money set aside, which no fill could meet', () => {
    // Advanced: most at once 5000, funded 100; the floor of 10 resolves under
    // the funding, an explicit smallest loan of 200 does not.
    const d = autoLendDraft(USDC, WETH, parsed({ amount: '100', exposure: '5000', minFill: '200' }, true));
    expect(setupBlocks(d, facts())).toContainEqual({ kind: 'minAboveFund', minFill: 200n * E6 });
    expect(setupBlocks(autoLendDraft(USDC, WETH, parsed({ amount: '100', exposure: '5000' }, true)), facts()).map((b) => b.kind)).not.toContain('minAboveFund');
  });

  it('stops a loan-to-value ceiling above the network’s bound for the pair, and only that', () => {
    expect(ltvCapBlock({ kind: 'cap', fits: false, approxBps: 5500 })).toEqual({ kind: 'ltvCap', capBps: 5500 });
    // A fitting ceiling is not refused, even when the rounded figure reads lower (low-decimal collateral).
    expect(ltvCapBlock({ kind: 'cap', fits: true, approxBps: 1000 })).toBeNull();
    expect(ltvCapBlock({ kind: 'none' })).toBeNull();
    expect(ltvCapBlock({ kind: 'closed' })).toEqual({ kind: 'ltvClosed' });
    // Unread is stated as a consequence, not a block.
    expect(ltvCapBlock(null)).toBeNull();
  });

  it('finds nothing to stop a setup that fits', () => {
    expect(setupBlocks(autoLendDraft(USDC, WETH, parsed()), facts())).toEqual([]);
  });
});

describe('the setup call', () => {
  it('opens another pair using the existing balance without adding funds', () => {
    const unlent = 500n * E6;
    const p = parseAutoLend(input({ amount: '1000' }), 6, 365, false, '2027-01-10', false, unlent);
    if (!p.ok) throw new Error('expected a valid setup');
    const d = autoLendDraft(USDC, WETH, p.parsed);
    const f = facts({ unlent, balance: 0n, allowance: 0n });
    const minimum = resolvedMinFill(p.parsed, f.floor, null, f.unlent);
    expect(minimum).toBe(50n * E6);
    expect(setupBlocks(d, f)).toEqual([]);
    expect(setupSteps(d, minimum!, true, 99n).map((s) => s.functionName)).toEqual(['setLenderIntent']);
    expect(setupCall(d, minimum!, 99n, null).args[3]).toBe(unlent);
    expect(setupBlocks(d, { ...f, unlent: 0n })).toContainEqual({ kind: 'minAboveFund', minFill: f.floor });
  });

  it('sends the terms and the funding as one batch, every step required, terms first', () => {
    const d = autoLendDraft(USDC, WETH, parsed({ proRata: true, setPeriod: true, lendUntil: '2027-03-01' }));
    const call = setupCall(d, 100n * E6, 99n, null, false, null, PROOF);
    expect(call.functionName).toBe('multicall');
    const steps = call.args[0] as readonly { callData: Hex; allowFailure: boolean }[];
    expect(steps.map((s) => s.allowFailure)).toEqual([false, false]);
    const set = decodeFunctionData({ abi: INTENT, data: steps[0]!.callData });
    expect(set.functionName).toBe('setLenderIntent');
    expect(set.args).toEqual([USDC, WETH, 0, 1000n * E6, 800n, 6000, 30, 100n * E6, false, d.lendUntil, true, true, { linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false }, 99n]);
    const fund = decodeFunctionData({ abi: BALANCE, data: steps[1]!.callData });
    // #3379 B3 part 2c-3a: the renewal terms (none) and the signed commitment.
    expect(fund).toEqual({ functionName: 'addLendingBalance', args: [USDC, 1000n * E6, 0n, false, 0n, PROOF] });
    // The batch ABI names the steps' errors, so a step's revert decodes.
    expect((call.abi as Abi).some((i) => i.type === 'error' && i.name === 'LenderIntentInvalidBounds')).toBe(true);
    expect((call.abi as Abi).some((i) => i.type === 'function' && i.name === 'multicall')).toBe(true);
    void MulticallFacetABI;
  });

  it('sends the terms alone for the dry run that comes before an approval', () => {
    const call = setupCall(autoLendDraft(USDC, WETH, parsed()), 100n * E6, 99n, null, true);
    expect(call.functionName).toBe('setLenderIntent');
  });
});

describe('a change of an Auto-lend', () => {
  const change = (over: Partial<AutoLendInput> = {}, advanced = false) => {
    const p = parseAutoLend(input({ amount: '', ...over }), 6, 365, advanced, '2027-01-10', true);
    if (!p.ok) throw new Error(JSON.stringify(p.errors));
    return autoLendDraft(USDC, WETH, p.parsed, true);
  };

  it('keeps a recorded 0% lowest rate, which the protocol takes as any rate', () => {
    expect(change({ rate: '0' }).parsed.minRateBps).toBe(0n);
    const fresh = parseAutoLend(input({ rate: '0' }), 6, 365, false, '2027-01-10');
    expect(fresh.ok && fresh.parsed.minRateBps).toBe(0n);
    // A zero ceiling is still refused.
    expect(parseAutoLend(input({ ltv: '0' }), 6, 365, false, '2027-01-10').ok).toBe(false);
  });

  it('may add nothing: an empty or zero amount adds none, and sends the terms alone', () => {
    expect(change().parsed.fund).toBe(0n);
    expect(change({ amount: '0' }).parsed.fund).toBe(0n);
    const call = setupCall(change(), 200n * E6, 99n, RECORD);
    expect(call.functionName).toBe('setLenderIntent');
    // The recorded most at once and the fill restriction are kept.
    expect(call.args[3]).toBe(2000n * E6);
    expect(call.args[8]).toBe(false);
    expect(setupCall(change(), 200n * E6, 99n, { ...RECORD, requiresKeeperAuth: true }).args[8]).toBe(true);
  });

  it('keeps a recorded market link, so a change never drops the slot\'s linked floor', () => {
    const linked = setupCall(change(), 200n * E6, 99n, { ...RECORD, linkKind: 1, linkMarginBps: 100 });
    expect(linked.args[12]).toEqual({ linkKind: 1, linkMarginBps: 100, rateFarFromAverageAcknowledged: false });
    expect(setupCall(change(), 200n * E6, 99n, RECORD).args[12]).toEqual({ linkKind: 0, linkMarginBps: 0, rateFarFromAverageAcknowledged: false });
  });

  it('adds money in the same batch when an amount is typed', () => {
    const call = setupCall(change({ amount: '50' }), 200n * E6, 99n, RECORD, false, null, PROOF);
    expect(call.functionName).toBe('multicall');
  });

  it('keeps the recorded smallest loan unless one is typed', () => {
    expect(resolvedMinFill(change().parsed, 10n * E6, RECORD)).toBe(200n * E6);
    expect(resolvedMinFill(change({ minFill: '300' }, true).parsed, 10n * E6, RECORD)).toBe(300n * E6);
  });

  it('counts the money already waiting, and refuses a pair with nothing to change', () => {
    const f = facts({ record: RECORD, existing: RECORD, unlent: 150n * E6 });
    expect(setAsideAfter(change({ amount: '100' }), f)).toBe(250n * E6);
    expect(setupBlocks(change(), f)).toEqual([{ kind: 'minAboveFund', minFill: 200n * E6 }]);
    expect(setupBlocks(change({ amount: '100' }), f)).toEqual([]);
    expect(setupBlocks(change(), facts()).map((b) => b.kind)).toContain('missing');
  });

  it('refuses a smallest loan above a kept most at once', () => {
    const f = facts({ record: RECORD, existing: RECORD, unlent: 5000n * E6 });
    expect(setupBlocks(change({ minFill: '2500' }, true), f)).toEqual([{ kind: 'minAboveExposure', minFill: 2500n * E6 }]);
  });

  it('opens the form on the recorded limits, exactly', () => {
    const i = inputFromIntent({ ...RECORD, lendUntil: 0n }, 6);
    expect(i).toMatchObject({ amount: '', rate: '5.5', ltv: '60', days: '60', setPeriod: false, lendUntil: '', exposure: '2000', minFill: '200' });
    expect(bpsText(725n)).toBe('7.25');
    expect(bpsText(800n)).toBe('8');
  });
});

describe('what a setup’s logs record', () => {
  const log = (name: 'LenderIntentSet', owner: Hex, data: Hex): Log =>
    ({
      address: DIAMOND,
      topics: encodeEventTopics({ abi: INTENT, eventName: name, args: { owner, lendingAsset: USDC, collateralAsset: WETH } as never }),
      data,
    }) as unknown as Log;
  const added = (owner: Hex, lendingAsset: Hex, data: Hex): Log =>
    ({
      address: DIAMOND,
      topics: encodeEventTopics({ abi: BALANCE, eventName: 'LendingBalanceAdded', args: { owner, lendingAsset } as never }),
      data,
    }) as unknown as Log;
  const setData = encodeAbiParameters(
    [
      { type: 'uint8' },
      { type: 'uint256' },
      { type: 'uint256' },
      { type: 'uint16' },
      { type: 'uint32' },
      { type: 'uint256' },
      { type: 'bool' },
      { type: 'uint64' },
      { type: 'bool' },
    ],
    [0, 1n, 1n, 1, 1, 1n, false, 0n, false],
  );
  // LendingBalanceAdded's data: amount, fromWallet, newBalance.
  const fundData = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [700n, 700n, 700n]);
  const otherAsset = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [900n, 900n, 900n]);

  it('reads the terms set on this pair and slot and the amount added in this asset, for this wallet only', () => {
    expect(setupLogs([log('LenderIntentSet', ME, setData), added(ME, WETH, otherAsset), added(ME, USDC, fundData)], DIAMOND, ME, USDC, WETH, 0)).toEqual(
      {
        set: true,
        funded: 700n,
        fromWallet: 700n,
      },
    );
    const other = '0x9999999999999999999999999999999999999999' as Hex;
    expect(setupLogs([log('LenderIntentSet', other, setData)], DIAMOND, ME, USDC, WETH, 0)).toEqual({ set: false, funded: null, fromWallet: null });
  });

  it('keeps the part of an addition that came from the wallet apart from the whole', () => {
    // 100 added, 40 of it already free in the vault: 60 came from the wallet.
    const part = encodeAbiParameters([{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }], [100n, 60n, 100n]);
    expect(setupLogs([added(ME, USDC, part)], DIAMOND, ME, USDC, WETH, 0)).toEqual({ set: false, funded: 100n, fromWallet: 60n });
  });
});

describe('fundingMeasured', () => {
  it('measures the whole addition when the wallet part matches the tokens that moved into the vault', () => {
    expect(fundingMeasured(100n, 60n, 60n)).toBe(100n);
    expect(fundingMeasured(100n, 100n, 100n)).toBe(100n);
    // All of it was already free in the vault: no token moved.
    expect(fundingMeasured(100n, 0n, 0n)).toBe(100n);
  });

  it('measures nothing when the wallet part and the moved tokens disagree, or nothing was recorded', () => {
    expect(fundingMeasured(100n, 60n, 100n)).toBe(0n);
    expect(fundingMeasured(100n, 60n, 0n)).toBe(0n);
    expect(fundingMeasured(null, null, 60n)).toBe(0n);
  });
});

describe('whether Auto-lend can run here', () => {
  const gates = (over: Partial<SetupFacts['gates']>) => ({ ...facts().gates, ...over });
  it('is halted by a pause, off by either switch, and paused when only the protocol’s own service is', () => {
    expect(fillPosture(gates({}))).toBe('on');
    expect(fillPosture(gates({ protocolPaused: true }))).toBe('halted');
    expect(fillPosture(gates({ intents: true }))).toBe('off');
    expect(fillPosture(gates({ matching: true }))).toBe('off');
    expect(fillPosture(gates({ keepers: true }))).toBe('service-paused');
    expect(fillPosture(gates({ intents: null }))).toBe('unknown');
  });

  it('closes the choice with the reason, and leaves it open when unread', () => {
    expect(autoLendOption(null)).toBe('open');
    expect(autoLendOption({ posture: 'unknown', has: false, stopped: null })).toBe('open');
    expect(autoLendOption({ posture: 'on', has: true, stopped: null })).toBe('has');
    expect(autoLendOption({ posture: 'off', has: false, stopped: null })).toBe('off');
    expect(autoLendOption({ posture: 'halted', has: false, stopped: null })).toBe('halted');
  });

  it('#4100: offers a stopped record only, never a running or never-set one', () => {
    const rec = {
      active: false,
      maxExposure: 1000n,
      minRateBps: 550n,
      maxInitLtvBps: 6000,
      maxDurationDays: 30,
      minFillAmount: 100n,
      requiresKeeperAuth: false,
      termsSetAt: 1_700_000_000n,
      lendUntil: 0n,
      acceptsProRata: true,
      linkKind: 0,
      linkMarginBps: 0,
    };
    expect(stoppedRecord(rec)).toBe(rec);
    expect(stoppedRecord({ ...rec, active: true })).toBeNull();
    expect(stoppedRecord({ ...rec, termsSetAt: 0n })).toBeNull();
  });

  it('#4100: a new setup over a stopped record keeps its fill restriction and market link, and counts the money waiting', () => {
    const stopped = { ...NONE, active: false, maxExposure: 900n * E6, minFillAmount: 50n * E6, requiresKeeperAuth: true, termsSetAt: 1_700_000_000n, linkKind: 1, linkMarginBps: 25 };
    const d = autoLendDraft(USDC, WETH, parsed());
    const f = facts({ record: stopped, unlent: 300n * E6 });
    expect(replacedRecord(d, f)).toBe(stopped);
    expect(replacedRecord(d, facts())).toBeNull();
    expect(setAsideAfter(d, f)).toBe(300n * E6 + d.parsed.fund);
    const [terms] = setupSteps(d, 10n * E6, true, NOW + DAY, replacedRecord(d, f), null, PROOF);
    const args = terms!.args as readonly unknown[];
    expect(args[8]).toBe(true);
    expect(args[12]).toMatchObject({ linkKind: 1, linkMarginBps: 25 });
  });
});

describe('the Auto-lend cards on Positions', () => {
  const row = (over: Partial<MyAutoLend['intent']> = {}, active = true): MyAutoLend => ({
    active,
    intent: {
      owner: ME,
      lendingAsset: USDC,
      collateralAsset: WETH,
      slot: 0,
      maxExposure: 1000n,
      minRateBps: 800n,
      maxInitLtvBps: 6000,
      maxDurationDays: 30,
      minFillAmount: 100n,
      requiresKeeperAuth: false,
      livePrincipal: 0n,
      couldFill: 1000n,
      lendUntil: 0n,
      acceptsProRata: false,
      ...over,
    },
  });

  it('says ended once no day-long loan fits before the end date, as the protocol’s feed does', () => {
    expect(autoLendState(row(), NOW)).toBe('active');
    expect(autoLendState(row({ lendUntil: NOW + DAY }), NOW)).toBe('active');
    expect(autoLendState(row({ lendUntil: NOW + DAY - 1n }), NOW)).toBe('ended');
    expect(autoLendState(row({}, false), NOW)).toBe('stopped');
  });

  it('lists lending first, then ended, then stopped, the one that could lend most first', () => {
    const rows = [row({ couldFill: 5n }, false), row({ couldFill: 1n }), row({ couldFill: 9n, lendUntil: NOW }), row({ couldFill: 3n })];
    expect(sortMyAutoLend(rows, NOW).map((r) => r.intent.couldFill)).toEqual([3n, 1n, 9n, 5n]);
  });

  it('counts each lending balance once per asset, never across assets, and names a balance no setting will lend', () => {
    const rows = [
      row({ livePrincipal: 300n, couldFill: 700n }),
      row({ collateralAsset: ME, livePrincipal: 200n, couldFill: 0n }),
      row({ collateralAsset: USDC, livePrincipal: 0n, couldFill: 100n }, false),
      row({ lendingAsset: WETH, livePrincipal: 1n, couldFill: 2n, lendUntil: NOW }),
      row({ lendingAsset: ME, livePrincipal: 0n, couldFill: 0n }, false),
    ];
    // One balance per asset (#3811): three USDC settings share 800, it is not
    // counted three times; WETH's only setting has ended, so its 2 is idle.
    const balances = new Map([
      [USDC.toLowerCase(), 800n],
      [WETH.toLowerCase(), 2n],
    ]);
    expect(shareLentByAsset(rows, NOW, balances)).toEqual([
      { lendingAsset: USDC, lent: 500n, waiting: 800n, idle: 0n, shareBps: 3846, settings: 3 },
      { lendingAsset: WETH, lent: 1n, waiting: 2n, idle: 2n, shareBps: 3333, settings: 1 },
    ]);
  });

  it('shows a balance in an asset with no listed setting as waiting and idle', () => {
    const balances = new Map([[ME.toLowerCase(), 50n]]);
    expect(shareLentByAsset([], NOW, balances)).toEqual([{ lendingAsset: ME.toLowerCase(), lent: 0n, waiting: 50n, idle: 50n, shareBps: 0, settings: 0 }]);
  });

  it('gives every positive balance no listed setting names its own entry, so it is never hidden (#4096)', () => {
    const balances = new Map([
      [USDC.toLowerCase(), 800n],
      [WETH.toLowerCase(), 5n],
      [ME.toLowerCase(), 70n],
      ['0x5555555555555555555555555555555555555555', 0n],
    ]);
    const active = new Map([
      [WETH.toLowerCase(), 0n],
      [ME.toLowerCase(), 2n],
    ]);
    // The last USDC setting is stopped but still listed, so USDC has its card.
    expect(balanceOnly([row({}, false)], balances, active)).toEqual([
      { lendingAsset: ME, balance: 70n, activeSlots: 2n },
      { lendingAsset: WETH, balance: 5n, activeSlots: 0n },
    ]);
    // With nothing listed (the last setting stopped, money kept set aside).
    expect(balanceOnly([], balances, active).map((b) => b.lendingAsset)).toEqual([USDC, ME, WETH]);
  });
});

describe('#3379 B3 part 2c-3a: money added carries the signed commitment', () => {
  it('refuses to build the funding without the proof, and never asks for one when nothing is added', () => {
    expect(() => setupCall(autoLendDraft(USDC, WETH, parsed()), 100n * E6, 99n, null)).toThrow(/commitment/);
    const termsOnly = setupCall(autoLendDraft(USDC, WETH, parsed()), 100n * E6, 99n, null, true);
    expect(termsOnly.functionName).toBe('setLenderIntent');
  });

  it('asks the owner for the renewal limit when money is added, and never fills it in', () => {
    expect(DEFAULT_AUTOLEND_INPUT.renewCeiling).toBe('');
    expect(inputFromIntent({ ...RECORD }, 6).renewCeiling).toBe('');
    const p = parse({ renewCeiling: '' });
    expect(p.ok).toBe(false);
    if (!p.ok) expect(p.errors.renewCeiling).toBe('empty');
    // A change adding nothing needs no renewal terms.
    expect(parseAutoLend(input({ amount: '', renewCeiling: '' }), 6, 365, false, '2027-01-10', true).ok).toBe(true);
  });

  it('signs a renewal limit with its interest choice and last day', () => {
    const d = autoLendDraft(USDC, WETH, parsed({ renewCeiling: '1500', renewInterest: true, renewUntil: '2027-06-30' }));
    const call = setupCall(d, 100n * E6, 99n, null, false, null, PROOF);
    const steps = call.args[0] as readonly { callData: Hex }[];
    const fund = decodeFunctionData({ abi: BALANCE, data: steps[1]!.callData });
    expect(fund.args?.slice(0, 4)).toEqual([USDC, 1000n * E6, 1500n * E6, true]);
    expect(fund.args?.[4]).toBe(d.parsed.renewal.until);
  });
});

it('bounds the longest new loan by the local end date and the network cap', () => {
  const now = new Date(2027, 0, 1, 12).getTime();
  expect(daysUntil('2027-01-10', now, 30)).toBe('9');
  expect(daysUntil('2027-01-10', now, 7)).toBe('7');
  expect(daysUntil('2027-01-01', now, 7)).toBe('');
  expect(daysUntil('', now, 7)).toBe('');
});

describe('Auto-lend pricing', () => {
  it('encodes a term average and a signed adjustment without changing the absolute floor', () => {
    const draft = autoLendDraft(USDC, WETH, parsed({ pricingMode: 'market', margin: '-0.75', rate: '4.5' }));
    const call = setupCall(draft, E6, 99n, null, true);
    expect(call.args[4]).toBe(450n);
    expect(call.args[12]).toEqual({ linkKind: 2, linkMarginBps: -75, rateFarFromAverageAcknowledged: false });
    expect(() => setupCall(draft, E6, 99n, null, false, null, PROOF)).not.toThrow();
  });

  it('only removes an existing link on an explicit switch to fixed pricing', () => {
    const base = { ...RECORD, linkKind: 2, linkMarginBps: 125 };
    const settings = (pricingMode: AutoLendInput['pricingMode']) =>
      setupCall(autoLendDraft(USDC, WETH, parsed({ pricingMode, margin: '+1.50' }), true), E6, 99n, base, true).args[12];
    expect(settings('keep')).toMatchObject({ linkKind: 2, linkMarginBps: 125 });
    expect(settings('fixed')).toMatchObject({ linkKind: 0, linkMarginBps: 0 });
    expect(settings('market')).toMatchObject({ linkKind: 2, linkMarginBps: 150 });
  });

  it('refuses invalid margins and ignores the hidden adjustment in fixed mode', () => {
    for (const margin of ['', '-100.01', '100.01', '0.005', '--2', '1e2']) {
      expect(parse({ pricingMode: 'market', margin })).toMatchObject({ ok: false, errors: { margin: 'invalid' } });
      expect(parse({ pricingMode: 'fixed', margin }).ok).toBe(true);
    }
  });
});

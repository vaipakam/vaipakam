import { describe, expect, it } from 'vitest';
import { keeperPreflight, lifecycleTerms, lifecycleVerdict, requestFitProblems, sizingProblems, slotLimits, STAGES } from './autolendLifecycle.mjs';

const DIAMOND = '0x8dfc4e2cb6e68a7427a165e16496cd9e7e4cd66b';
const LENDER = '0x00000000000000000000000000000000000000a1';
const BORROWER = '0x00000000000000000000000000000000000000b1';
const KEEPER = '0x00000000000000000000000000000000000000c1';
const USDC = '0x00000000000000000000000000000000000000d1';
const WETH = '0x00000000000000000000000000000000000000e1';
const E = 10n ** 18n;

const run = { lender: LENDER, borrower: BORROWER, lendingAsset: USDC, collateralAsset: WETH, slot: 0, request1: 42n, request2: 43n };

let block = 100n;
const ev = (eventName, args) => ({ eventName, args, txHash: `0x${(block++).toString(16)}`, blockNumber: block, logIndex: 0 });
const match = (req, loanId, fill, matcher = KEEPER) =>
  ev('IntentMatched', { lender: LENDER, matcher, lendingAsset: USDC, collateralAsset: WETH, slot: 0, sliceOfferId: 1n, counterpartyOfferId: req, loanId, fillAmount: fill });

/** The reference events up to the roll, without match 2 (an index filter over events, not source text). */
const beforeMatch2 = (logs) => logs.filter((_, i) => i < 5);

/** The Arbitrum Sepolia reference run of 2026-12-21, as logs. */
function reference() {
  block = 100n;
  return [
    match(42n, 10n, 120n * E),
    ev('PartialRepaid', { loanId: 10n, payer: BORROWER, amountRepaid: 30n * E, newPrincipal: 90n * E, accruedInterest: 0n }),
    ev('HeldRecommittedToIntent', { owner: LENDER, roller: KEEPER, loanId: 10n, collateralAsset: WETH, slot: 0, amount: 30n * E, newBalance: 110n * E }),
    ev('LoanRepaid', { loanId: 10n, repayer: BORROWER }),
    ev('IntentLoanRolled', { owner: LENDER, roller: KEEPER, loanId: 10n, lendingAsset: USDC, collateralAsset: WETH, slot: 0, rolledAmount: 90n * E, newBalance: 200n * E }),
    match(43n, 11n, 120n * E),
  ];
}

describe('lifecycleVerdict', () => {
  it('accepts the reference run, every stage in order', () => {
    const v = lifecycleVerdict(run, reference());
    expect(v.ready).toBe(true);
    expect(v.stages.map((s) => s.stage)).toEqual([...STAGES]);
    expect(v.stages.find((s) => s.stage === 'roll').balanceAfter).toBe(200n * E);
    expect(v.reuse.ok).toBe(true);
  });

  it('refuses a second loan the pre-roll balance could fill alone', () => {
    const logs = reference();
    logs[5] = { ...logs[5], args: { ...logs[5].args, fillAmount: 100n * E } };
    const v = lifecycleVerdict(run, logs);
    expect(v.ready).toBe(false);
    expect(v.reuse.detail).toMatch(/does not prove reuse/);
  });

  it('refuses a run where the lender added funds in between', () => {
    const logs = reference();
    const add = { ...ev('LendingBalanceAdded', { owner: LENDER, lendingAsset: USDC, amount: 50n * E, fromWallet: 50n * E, newBalance: 160n * E }), blockNumber: logs[3].blockNumber, logIndex: 1 };
    const v = lifecycleVerdict(run, [...logs, add]);
    expect(v.ready).toBe(false);
    expect(v.reuse.detail).toMatch(/added funds/);
  });

  it('refuses a recommit the lender did by hand', () => {
    const logs = reference();
    logs[2] = { ...logs[2], args: { ...logs[2].args, roller: LENDER } };
    const v = lifecycleVerdict(run, logs);
    expect(v.ready).toBe(false);
    expect(v.stages.find((s) => s.stage === 'recommit').detail).toMatch(/not the keeper/);
  });

  it('stops at the first missing stage and marks the rest not reached', () => {
    const logs = reference().filter((e) => e.eventName !== 'IntentLoanRolled');
    const v = lifecycleVerdict(run, logs);
    expect(v.ready).toBe(false);
    expect(v.stages.find((s) => s.stage === 'roll').detail).toMatch(/not rolled/);
    expect(v.stages.find((s) => s.stage === 'match2').detail).toMatch(/not reached/);
  });

  it('ignores a match of another request or another slot', () => {
    const logs = reference();
    logs[0] = { ...logs[0], args: { ...logs[0].args, slot: 1 } };
    expect(lifecycleVerdict(run, logs).stages[0].ok).toBe(false);
  });

  it('does not take a match that happened before the roll as the second loan', () => {
    const logs = reference();
    const early = { ...logs[5], blockNumber: logs[1].blockNumber, logIndex: 5 };
    const v = lifecycleVerdict(run, [...beforeMatch2(logs), early]);
    expect(v.stages.find((s) => s.stage === 'match2').ok).toBe(false);
  });
});

describe('sizingProblems', () => {
  const ok = { startBalance: 0n, funding: 200n, request1: 120n, partial: 30n, request2: 120n, interestMargin: 1n };
  it('accepts the reference sizes', () => expect(sizingProblems(ok)).toEqual([]));
  it('refuses a second request the pre-roll balance covers', () =>
    expect(sizingProblems({ ...ok, request2: 100n }).join()).toMatch(/larger than the slot's balance/));
  it('counts a balance the lender already had', () =>
    expect(sizingProblems({ ...ok, startBalance: 50n }).join()).toMatch(/larger than the slot's balance/));
  it('refuses a partial that is the whole loan', () =>
    expect(sizingProblems({ ...ok, partial: 120n }).join()).toMatch(/less than the first loan/));
});

describe('keeperPreflight', () => {
  const row = (step, extra = {}) => ({ pass: 'matcher', step, diamond: DIAMOND, observedAt: 1, armed: true, running: true, ...extra });
  const want = { chainId: 97, diamond: DIAMOND.toUpperCase().replace('0X', '0x') };

  it('blocks a running roll row alone: the re-commit has its own switch (Codex #4862 r6)', () => {
    const v = keeperPreflight({ chainId: 97, steps: [row('roll')] }, want);
    expect(v.blockers.join()).toMatch(/HELD_RECOMMIT_ENABLED.*HELD_RECOMMIT_CONFIRMED=1/);
  });
  it('passes on the operator\'s word while no recommit row is published, and says so', () => {
    const v = keeperPreflight({ chainId: 97, steps: [row('roll')] }, want, { recommitConfirmed: true });
    expect(v.blockers).toEqual([]);
    expect(v.notes.join()).toMatch(/operator's word.*matcher match/);
  });
  it('lets a published recommit row decide, over the operator\'s word', () => {
    const off = keeperPreflight({ chainId: 97, steps: [row('roll'), row('recommit', { armed: false })] }, want, { recommitConfirmed: true });
    expect(off.blockers.join()).toMatch(/matcher\/recommit: not armed/);
    expect(keeperPreflight({ chainId: 97, steps: [row('roll'), row('recommit')] }, want).blockers).toEqual([]);
  });
  it('reads only the reason field, and blocks on any reason even if armed', () => {
    const v = keeperPreflight({ chainId: 97, steps: [row('roll', { reason: 'GAS_PRICE_UNAVAILABLE', armed: false })] }, want);
    expect(v.blockers.join()).toMatch(/GAS_PRICE_UNAVAILABLE.*current price/);
    expect(keeperPreflight({ chainId: 97, steps: [row('roll', { reason: null })] }, want, { recommitConfirmed: true }).blockers).toEqual([]);
  });
  it('blocks on a named gas reason', () => {
    const v = keeperPreflight({ chainId: 97, steps: [row('roll', { reason: 'GAS_TOKEN_UNCONFIGURED' })] }, want);
    expect(v.blockers.join()).toMatch(/GAS_TOKEN_UNCONFIGURED.*wrapped gas token/);
  });
  it('blocks when the roll step is missing, stale or for another Diamond', () => {
    expect(keeperPreflight({ chainId: 97, steps: [] }, want).blockers.join()).toMatch(/not published/);
    expect(keeperPreflight({ chainId: 97, steps: [row('roll', { running: false })] }, want).blockers.join()).toMatch(/no recent scan/);
    expect(keeperPreflight({ chainId: 97, steps: [row('roll', { diamond: '0x1' })] }, want).blockers.join()).toMatch(/another Diamond/);
  });
  it('blocks a roll step that is off (it also carries the re-commit)', () => {
    const v = keeperPreflight({ chainId: 97, steps: [row('roll', { armed: false, running: false })] }, want);
    expect(v.blockers.join()).toMatch(/matcher\/roll: not armed/);
  });
  it('blocks an unreadable or wrong-chain answer', () => {
    expect(keeperPreflight({ error: 'unavailable' }, want).blockers.length).toBe(1);
    expect(keeperPreflight({ chainId: 84532, steps: [] }, want).blockers.join()).toMatch(/not 97/);
  });
});

describe('reuse with other loans returning money (Codex #4862 r1)', () => {
  it('counts another loan rolled back after this roll, so reuse is not proven', () => {
    const logs = reference();
    const other = ev('IntentLoanRolled', { owner: LENDER, roller: KEEPER, loanId: 7n, lendingAsset: USDC, collateralAsset: WETH, slot: 1, rolledAmount: 100n * E, newBalance: 300n * E });
    const v = lifecycleVerdict(run, [...beforeMatch2(logs), other, { ...logs[5], blockNumber: block + 1n }]);
    expect(v.reuse.ok).toBe(false);
    expect(v.reuse.detail).toMatch(/other loans returned/);
  });

  it('ignores another lender, and another asset rolled back', () => {
    const logs = reference();
    const stranger = ev('IntentLoanRolled', { owner: KEEPER, roller: KEEPER, loanId: 7n, lendingAsset: USDC, collateralAsset: WETH, slot: 0, rolledAmount: 100n * E, newBalance: 100n * E });
    const otherAsset = ev('IntentLoanRolled', { owner: LENDER, roller: KEEPER, loanId: 8n, lendingAsset: WETH, collateralAsset: USDC, slot: 0, rolledAmount: 100n * E, newBalance: 100n * E });
    const v = lifecycleVerdict(run, [...beforeMatch2(logs), stranger, otherAsset, { ...logs[5], blockNumber: block + 1n }]);
    expect(v.reuse.ok).toBe(true);
  });
});

describe('slot limits and the least partial repayment (Codex #4862 r3)', () => {
  it('sizes the slot from the two requests, whatever the balance', () => {
    expect(slotLimits({ request1: 120n, request2: 280n })).toEqual({ maxExposure: 400n, minFill: 120n });
  });

  it('refuses a partial repayment below the asset minimum', () => {
    const base = { startBalance: 0n, funding: 200n, request1: 120n, partial: 30n, request2: 120n, interestMargin: 1n };
    expect(sizingProblems({ ...base, minPartialBps: 2500n })).toEqual([]);
    expect(sizingProblems({ ...base, minPartialBps: 3000n }).join()).toMatch(/least partial repayment/);
  });
});

describe('slot and request terms (Codex #4862 r7)', () => {
  const base = { rateBps: 605n, minRateBps: 500n, durationDays: 7 };
  it('the default terms fit', () => {
    const t = lifecycleTerms(base);
    expect(requestFitProblems(t.slot, t.request)).toEqual([]);
    expect(t.slot.maxDurationDays).toBe(30);
  });
  it('refuses a least rate above the request rate', () => {
    const t = lifecycleTerms({ ...base, minRateBps: 700n });
    expect(requestFitProblems(t.slot, t.request).join()).toMatch(/MIN_RATE_BPS 700.*RATE_BPS 605/);
  });
  it('widens the slot term to fit a long request', () => {
    const t = lifecycleTerms({ ...base, durationDays: 60 });
    expect(requestFitProblems(t.slot, t.request)).toEqual([]);
  });
  it('mirrors the keeper lifecycle rule', () => {
    const t = lifecycleTerms(base);
    expect(requestFitProblems({ ...t.slot, acceptsProRata: false }, t.request).join()).toMatch(/interest by time/);
    expect(requestFitProblems(t.slot, { ...t.request, useFullTermInterest: true }).join()).toMatch(/partial repayment/);
  });
});


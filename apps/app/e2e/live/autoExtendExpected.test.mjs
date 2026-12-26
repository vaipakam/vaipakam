import { beforeEach, describe, expect, it } from 'vitest';
import { createWalletClient, custom, encodeFunctionData } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { randomCommitmentNonce, signatureProofTypedData } from '@vaipakam/lib/offerPostCommitment';
import { reserveCommitment } from '@vaipakam/lib/vaultFundingCommitment';
import { capsArgs } from '../../src/data/autoExtend.ts';
import { structMismatches } from './expectedPayload.mjs';
import { namedCall } from './refinanceExpected.mjs';
import { consumedSends, createWritePlan } from './writePlan.mjs';
import {
  MAX_INTEREST_BPS,
  RESERVE_TYPES,
  autoExtendPlanSteps,
  capsMismatches,
  expectedCapsCall,
  fill,
  formatBpsAsPercent,
  formatTokenAmount,
  formatTokenAmountExact,
  fundedRowFor,
  reserveFigureMismatches,
} from './autoExtendExpected.mjs';

const DIAMOND = '0x63816B149266C9dBFB7683dfd02D851915238049';
const WETH = '0x4200000000000000000000000000000000000006';
const B = '0xC86BB89f8ddF703c34724Cf11137498bC69F039D';
const L = '0x648897f2c549956eFfF626D57fBc3E39761e6792';
const AMOUNT = 10n ** 13n;
const FEE = 5n;

const VAULT = '0x1111111111111111111111111111111111111111';
const SIG = `0x${'ab'.repeat(65)}`;

const tx = (from, to, functionName, args) => ({ from, to, data: { functionName, args }, value: 0n, chainId: 84532 });

/** The Reserve request the app's `signReserveProof` makes, captured from a
 *  viem wallet, and the proof the deposit then carries. */
async function reserveRequest({ amount = AMOUNT, borrowingId = 7n, loanId = 0n, vault = VAULT, deadline } = {}) {
  const calls = [];
  const wallet = createWalletClient({
    account: B,
    transport: custom({
      async request({ method, params }) {
        calls.push({ method, params });
        return SIG;
      },
    }),
  });
  const dl = deadline ?? BigInt(Math.floor(Date.now() / 1000)) + 30n * 60n;
  const nonce = randomCommitmentNonce();
  const c = reserveCommitment({ asset: WETH, amount, borrowingId, loanId, kind: 0 }, { nonce, deadline: dl });
  await wallet.signTypedData({ account: B, ...signatureProofTypedData(c, 84532, vault) });
  const call = calls.find((x) => x.method === 'eth_signTypedData_v4');
  return {
    params: call.params,
    actual: { signer: call.params[0], typedData: JSON.parse(call.params[1]) },
    proof: { proof: 1, nonce, deadline: dl, sig: SIG },
  };
}

const fundTx = (proof, amount = AMOUNT) => tx(B, DIAMOND, 'fundBorrowingReserve', { borrowingId: 7n, loanId: 0n, kind: 0, amount, proof });

/** Offer the sign step, record its signature as the gate does, then return
 *  the proof the deposit must carry. */
async function signOn(plan, opts) {
  const req = await reserveRequest(opts);
  const r = plan.offer('borrower', 'typed', req.actual);
  if (r.ok) plan.record(r.index, { params: req.params, signature: SIG });
  return { r, proof: req.proof };
}

describe('expectedCapsCall mirrors capsArgs', () => {
  it('bounds the borrower from above and leaves the floor open', () => {
    const call = (borrowing) =>
      expectedCapsCall({ side: 'borrower', loanId: 1, borrowingId: () => borrowing, rateBps: 1200, latestEnd: 99, maxExtensionFee: FEE });
    const limits = { enabled: true, minRateBps: 0, maxRateBps: 1200, maxNewExpiry: 99n, maxExtensionFee: FEE };
    expect(call(0n)).toEqual({ functionName: 'setAutoExtendBorrowerCaps', args: { borrowingId: 0n, loanId: 1n, ...limits } });
    expect(call(7n)).toEqual({ functionName: 'setAutoExtendBorrowerCaps', args: { borrowingId: 7n, loanId: 0n, ...limits } });
    expect(call(null)).toBeNull();
  });
  it('is the call the app encodes, whether or not the loan counts in a borrowing', () => {
    for (const borrowing of [0n, 7n]) {
      const args = capsArgs('borrower', 1, borrowing, { enabled: true, rateBps: 1200, latestEnd: 99, maxExtensionFee: FEE }, MAX_INTEREST_BPS);
      const sent = namedCall(DIAMOND_ABI_VIEM, encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'setAutoExtendBorrowerCaps', args }));
      const want = expectedCapsCall({ side: 'borrower', loanId: 1, borrowingId: () => borrowing, rateBps: 1200, latestEnd: 99, maxExtensionFee: FEE });
      expect(structMismatches(want, sent)).toEqual([]);
    }
  });
  it('bounds the lender from below and leaves the ceiling at the protocol maximum', () => {
    expect(expectedCapsCall({ side: 'lender', loanId: 1, rateBps: 800, latestEnd: 99 }).args).toEqual({
      loanId: 1n,
      enabled: true,
      minRateBps: 800,
      maxRateBps: MAX_INTEREST_BPS,
      maxNewExpiry: 99n,
    });
  });
  it('refuses an unknown side', () => {
    expect(() => expectedCapsCall({ side: 'keeper', loanId: 1, rateBps: 1, latestEnd: 1 })).toThrow();
  });
});

describe('capsMismatches', () => {
  const want = { side: 'borrower', rateBps: 1200, latestEnd: 99, maxExtensionFee: FEE, setter: B };
  it('accepts the getter answer for exactly those limits from that setter', () => {
    expect(capsMismatches(want, { enabled: true, minRateBps: 0, maxRateBps: 1200, maxNewExpiry: 99n, maxExtensionFee: FEE, setter: B.toLowerCase() })).toEqual([]);
  });
  it('names every field that differs, the setter included', () => {
    const bad = capsMismatches(want, { enabled: false, minRateBps: 0, maxRateBps: 1100, maxNewExpiry: 98n, maxExtensionFee: 1n, setter: L });
    expect(bad.map((l) => l.split(' ')[0])).toEqual(['enabled', 'maxRateBps', 'maxNewExpiry', 'maxExtensionFee', 'setter']);
  });
});

describe('the Reserve commitment', () => {
  it('matches the contract type string', async () => {
    const { readFileSync } = await import('node:fs');
    const sol = readFileSync(new URL('../../../../contracts/src/vault/LibVaultCommitmentTypes.sol', import.meta.url), 'utf8');
    const m = sol.match(/string internal constant RESERVE_TYPE =([\s\S]*?);/);
    const want = [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
    expect(`Reserve(${RESERVE_TYPES.Reserve.map((f) => `${f.type} ${f.name}`).join(',')})`).toBe(want);
  });
});

describe('the ordered plan', () => {
  let plan = null;
  /** The loan's borrowing as the drive last read it: none at the start, the
   *  one its limits opened from then on. */
  let borrowing = 7n;
  beforeEach(() => {
    borrowing = 7n;
  });
  const signed = (id) => plan?.steps().find((st) => st.id === id && st.status === 'consumed')?.record ?? null;
  const steps = () =>
    autoExtendPlanSteps({
      vault: () => VAULT,
      signed,
      borrower: B,
      lender: L,
      diamond: DIAMOND,
      asset: WETH,
      loanId: 1,
      borrowingId: () => borrowing,
      amount: AMOUNT,
      chainId: 84532,
      borrowerCaps: { rateBps: 1200, latestEnd: 99, maxExtensionFee: FEE },
      lenderCaps: { rateBps: 800, latestEnd: 88 },
    });
  /** The plan from the first deposit on: the two limits steps left out. */
  const reserveSteps = () => steps().filter((s) => !s.id.endsWith('-caps'));
  const caps = (who, fn, rate, end) =>
    tx(who, DIAMOND, fn, {
      ...(fn.includes('Borrower') && borrowing !== 0n ? { borrowingId: borrowing, loanId: 0n } : { loanId: 1n }),
      ...(fn.includes('Borrower') && borrowing === 0n ? { borrowingId: 0n } : {}),
      ...(fn.includes('Borrower') ? { maxExtensionFee: FEE } : {}),
      enabled: true,
      minRateBps: fn.includes('Borrower') ? 0 : rate,
      maxRateBps: fn.includes('Borrower') ? rate : MAX_INTEREST_BPS,
      maxNewExpiry: end,
    });

  it('allows the whole drive in order, skipping approvals the allowance does not need', async () => {
    borrowing = 0n;
    plan = createWritePlan(steps());
    plan.arm('borrower');
    expect(plan.offer('borrower', 'tx', caps(B, 'setAutoExtendBorrowerCaps', 1200, 99n)).ok).toBe(true);
    // The limits opened borrowing 7 for the loan; every later step names it.
    borrowing = 7n;
    plan.arm('lender');
    expect(plan.offer('lender', 'tx', caps(L, 'setAutoExtendLenderCaps', 800, 88n)).ok).toBe(true);
    plan.arm('borrower');
    expect(plan.offer('borrower', 'tx', tx(B, WETH, 'approve', { spender: DIAMOND, amount: AMOUNT })).ok).toBe(true);
    const first = await signOn(plan);
    expect(first.r.ok).toBe(true);
    expect(plan.offer('borrower', 'tx', fundTx(first.proof)).ok).toBe(true);
    expect(plan.offer('borrower', 'tx', tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: B, borrowingId: 7n, kind: 0, amount: AMOUNT })).ok).toBe(true);
    // The second deposit with no approval (an allowance already covering it).
    const second = await signOn(plan);
    expect(second.r.ok).toBe(true);
    expect(plan.offer('borrower', 'tx', fundTx(second.proof)).ok).toBe(true);
    expect(plan.offer('borrower', 'tx', tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: B, borrowingId: 7n, kind: 0, amount: AMOUNT })).ok).toBe(true);
    expect(plan.complete()).toBe(true);
    expect(plan.steps().filter((s) => s.status === 'skipped').map((s) => s.id)).toEqual(['b-approve-reset', 'b-approve-reset-2', 'b-approve-set-2']);
    // Its two signatures are steps of the plan, and no send.
    const consumed = plan.steps().filter((s) => s.role === 'borrower' && s.status === 'consumed');
    expect(consumed.filter((s) => s.kind === 'typed')).toHaveLength(2);
    expect(consumedSends(plan.steps(), 'borrower').map((s) => s.id)).toEqual(['b-caps', 'b-approve-set', 'b-fund', 'b-withdraw', 'b-fund-2', 'b-withdraw-2']);
    expect(consumedSends(plan.steps(), 'lender')).toHaveLength(1);
    expect(consumedSends(plan.steps())).toHaveLength(7);
  });

  it('refuses limits other than the ones typed, and latches', () => {
    plan = createWritePlan(steps());
    plan.arm('borrower');
    const v = plan.offer('borrower', 'tx', caps(B, 'setAutoExtendBorrowerCaps', 1300, 99n));
    expect(v.ok).toBe(false);
    expect(v.why).toMatch(/maxRateBps/);
    expect(plan.offer('borrower', 'tx', caps(B, 'setAutoExtendBorrowerCaps', 1200, 99n)).ok).toBe(false);
  });

  it('refuses an approval above the deposit, and a commitment or a deposit of another amount', async () => {
    const over = createWritePlan(reserveSteps());
    over.arm('borrower');
    expect(over.offer('borrower', 'tx', tx(B, WETH, 'approve', { spender: DIAMOND, amount: AMOUNT + 1n })).ok).toBe(false);
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    expect((await signOn(plan, { amount: AMOUNT * 2n })).r.ok).toBe(false);
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    const { proof } = await signOn(plan);
    expect(plan.offer('borrower', 'tx', fundTx(proof, AMOUNT * 2n)).ok).toBe(false);
  });

  it('refuses a commitment in another vault domain, for the loan by itself or for another borrowing', async () => {
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    expect((await signOn(plan, { vault: L })).r.ok).toBe(false);
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    expect((await signOn(plan, { borrowingId: 0n, loanId: 1n })).r.ok).toBe(false);
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    expect((await signOn(plan, { borrowingId: 8n })).r.ok).toBe(false);
  });

  it('refuses a deposit before its commitment is signed, or carrying another signature', async () => {
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    const unsigned = (await reserveRequest()).proof;
    expect(plan.offer('borrower', 'tx', fundTx(unsigned)).ok).toBe(false);
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    const { proof } = await signOn(plan);
    expect(plan.offer('borrower', 'tx', fundTx({ ...proof, sig: `0x${'cd'.repeat(65)}` })).ok).toBe(false);
  });

  it('refuses a commitment whose deadline is not the transaction deadline', async () => {
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    expect((await signOn(plan, { deadline: BigInt(Math.floor(Date.now() / 1000)) + 86_400n })).r.ok).toBe(false);
  });

  it('refuses a withdrawal for another account or of a different amount', () => {
    const w = steps().find((s) => s.id === 'b-withdraw');
    expect(structMismatches(w.expected, tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: L, borrowingId: 7n, kind: 0, amount: AMOUNT }))).not.toEqual([]);
    expect(structMismatches(w.expected, tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: B, borrowingId: 7n, kind: 0, amount: 1n }))).not.toEqual([]);
    expect(structMismatches(w.expected, tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: B, borrowingId: 7n, kind: 0, amount: AMOUNT }))).toEqual([]);
    expect(structMismatches(w.expected, tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: B, borrowingId: 8n, kind: 0, amount: AMOUNT }))).not.toEqual([]);
  });

  it('refuses every withdrawal while the borrowing is not yet known', () => {
    const w = autoExtendPlanSteps({
      vault: () => VAULT,
      signed: () => null,
      borrower: B,
      lender: L,
      diamond: DIAMOND,
      asset: WETH,
      loanId: 1,
      borrowingId: () => null,
      amount: AMOUNT,
      chainId: 84532,
      borrowerCaps: { rateBps: 1200, latestEnd: 99, maxExtensionFee: FEE },
      lenderCaps: { rateBps: 800, latestEnd: 88 },
    }).find((s) => s.id === 'b-withdraw');
    expect(structMismatches(w.expected, tx(B, DIAMOND, 'withdrawBorrowingReserve', { account: B, borrowingId: 0n, kind: 0, amount: AMOUNT }))).not.toEqual([]);
  });

  it('refuses a reset that is not followed by its set', async () => {
    plan = createWritePlan(reserveSteps());
    plan.arm('borrower');
    expect(plan.offer('borrower', 'tx', tx(B, WETH, 'approve', { spender: DIAMOND, amount: 0n })).ok).toBe(true);
    expect((await signOn(plan)).r.ok).toBe(false);
  });
});

describe('the app formatting, mirrored', () => {
  it('formats percentages and amounts as src/lib/format.ts does', () => {
    expect(formatBpsAsPercent(1200)).toBe('12%');
    expect(formatBpsAsPercent(825)).toBe('8.25%');
    expect(formatTokenAmount(0n, 18)).toBe('0');
    expect(formatTokenAmount(821917808219n, 18)).toBe('0.0000008219');
    expect(formatTokenAmount(12345n * 10n ** 14n, 18)).toBe('1.2345');
    expect(formatTokenAmountExact(10n ** 13n, 18)).toBe('0.00001');
    expect(formatTokenAmountExact(1234n * 10n ** 18n, 18)).toBe('1,234');
  });
  it('fills templates and refuses a missing value', () => {
    expect(fill('From {{min}} to {{ max }}.', { min: 'a', max: 'b' })).toBe('From a to b.');
    expect(() => fill('{{x}}', {})).toThrow(/"x" missing/);
  });
});

describe('reserveFigureMismatches', () => {
  const T = { reserved: 'Reserved: {{amount}}', otherFree: 'Other: {{amount}}', chargeNow: 'Now: {{amount}}', chargeAtEnd: 'End: {{amount}}' };
  const lines = ['Reserved: 0 WETH', 'Other: 0 WETH', 'Now: 0.0000008219 WETH', 'End: 0.000003322 WETH'];
  const ok = { reserved: [0n, 0n], otherFree: [0n, 0n], chargeNow: [821917808219n, 821990000000n], chargeAtEnd: [3321917808219n, 3321917808219n] };
  it('passes when each line matches a bracketing chain value', () => {
    expect(reserveFigureMismatches(lines, T, ok, 18, 'WETH')).toEqual([]);
  });
  it('passes a charge the page read between the two chain reads', () => {
    // The page polls on its own clock: its read can land strictly inside the
    // bracket, so its rounded figure need equal neither end.
    const inside = { ...ok, chargeNow: [821000000000n, 823000000000n] };
    expect(reserveFigureMismatches(lines, T, inside, 18, 'WETH')).toEqual([]);
  });
  it('names a line outside its bracket', () => {
    const bad = reserveFigureMismatches(lines, T, { ...ok, reserved: [10n ** 13n, 10n ** 13n] }, 18, 'WETH');
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/^reserved:/);
  });
  it('requires a "now" charge to be absent when its bound is null, and names one that is listed', () => {
    const noNow = lines.filter((l) => !l.startsWith('Now:'));
    expect(reserveFigureMismatches(noNow, T, { ...ok, chargeNow: null }, 18, 'WETH')).toEqual([]);
    const bad = reserveFigureMismatches(lines, T, { ...ok, chargeNow: null }, 18, 'WETH');
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/^chargeNow: must not be listed/);
  });
  it('names a missing line', () => {
    // not-a-source-region: drops the first ROW of a fixture array
    const bad = reserveFigureMismatches(lines.slice(1), T, ok, 18, 'WETH');
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/^reserved:/);
  });
});

describe('fundedRowFor', () => {
  const row = { kind: 'BorrowingReserveFunded', loanId: null, args: { borrowingId: '7' }, txHash: '0xAB', actor: B.toLowerCase() };
  it('finds the deposit by kind, borrowing, transaction and depositor', () => {
    expect(fundedRowFor([row], { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(row);
    const asText = { ...row, args: JSON.stringify({ borrowingId: '7' }) };
    expect(fundedRowFor([asText], { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(asText);
  });
  it('ignores another borrowing, transaction, depositor or kind', () => {
    expect(fundedRowFor([{ ...row, args: { borrowingId: '8' } }], { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(null);
    expect(fundedRowFor([{ ...row, txHash: '0xcd' }], { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(null);
    expect(fundedRowFor([{ ...row, actor: L }], { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(null);
    expect(fundedRowFor([{ ...row, kind: 'BorrowingReserveWithdrawn' }], { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(null);
    expect(fundedRowFor(null, { borrowingId: 7n, txHash: '0xab', holder: B })).toBe(null);
  });
});

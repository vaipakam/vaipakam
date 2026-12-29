import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, recoverTypedDataAddress } from 'viem';
import {
  SAFETY_STEP_DOMAIN_NAME,
  SAFETY_PAYOUT_STEP_KINDS,
  SAFETY_STEP_KINDS,
  parseSafetyStep,
  safetyStepDigest,
  safetyStepSide,
  safetyStepTypeString,
  safetyStepTypedData,
  safetyStepWire,
  type SafetyPayoutStep,
  type SafetyStep,
} from './safetyStep';

// A throwaway key used only to produce a signature in a test; it holds nothing.
const account = privateKeyToAccount(`0x${'42'.repeat(32)}`);
const DIAMOND = getAddress('0x00000000000000000000000000000000000000dd');
const ASSET = getAddress('0x00000000000000000000000000000000000000aa');

/** The type strings exactly as the design (SignedSafetyStepDesign §3.3) writes them. */
const DESIGN_TYPE_STRINGS = {
  repay:
    'SafetyRepay(address signer,uint256 loanId,address asset,uint256 principalAmount,uint256 maxTotal,uint256 nonce,uint256 deadline)',
  addCollateral:
    'SafetyAddCollateral(address signer,uint256 loanId,address asset,uint256 amount,uint256 nonce,uint256 deadline)',
  claim: 'SafetyClaim(address signer,uint256 loanId,uint8 side,uint256 transferCount,uint256 nonce,uint256 deadline)',
  cosignPayout:
    'SafetyCosignPayout(address signer,address account,uint256 payoutId,uint8 kind,address asset,uint256 tokenId,uint256 maxAmount,address recipient,uint256 nonce,uint256 deadline)',
  cancelPayout: 'SafetyCancelPayout(address signer,address account,uint256 payoutId,uint256 nonce,uint256 deadline)',
} as const;

const payoutCommon = { signer: account.address, account: ASSET, payoutId: 4n, nonce: 1n, deadline: 1_900_000_000n };
const PAYOUT_STEPS: SafetyPayoutStep[] = [
  {
    kind: 'cosignPayout',
    chainId: 84532,
    diamond: DIAMOND,
    message: { ...payoutCommon, kind: 0, asset: ASSET, tokenId: 0n, maxAmount: 10n ** 18n, recipient: DIAMOND },
  },
  { kind: 'cancelPayout', chainId: 84532, diamond: DIAMOND, message: payoutCommon },
];

function unsigned(kind: SafetyStep['kind']): Omit<SafetyStep, 'signature'> {
  const common = { signer: account.address, loanId: 7n, nonce: 2n ** 200n + 5n, deadline: 1_900_000_000n };
  if (kind === 'repay') {
    return { kind, chainId: 84532, diamond: DIAMOND, message: { ...common, asset: ASSET, principalAmount: 0n, maxTotal: 10n ** 21n } };
  }
  if (kind === 'addCollateral') {
    return { kind, chainId: 84532, diamond: DIAMOND, message: { ...common, asset: ASSET, amount: 123_456n } };
  }
  return { kind, chainId: 84532, diamond: DIAMOND, message: { ...common, side: 0, transferCount: 1n } };
}

async function signed(kind: SafetyStep['kind']): Promise<SafetyStep> {
  const u = unsigned(kind);
  const signature = await account.signTypedData(safetyStepTypedData(u) as never);
  return { ...u, signature } as SafetyStep;
}

describe('the safety-step messages (#4201)', () => {
  it('states each type string exactly as the design does', () => {
    for (const kind of [...SAFETY_STEP_KINDS, ...SAFETY_PAYOUT_STEP_KINDS]) expect(safetyStepTypeString(kind)).toBe(DESIGN_TYPE_STRINGS[kind]);
    expect(SAFETY_STEP_DOMAIN_NAME).toBe('Vaipakam SafetyStep');
  });

  it('computes the digest of a payout step, and never lets it into the queue', async () => {
    for (const step of PAYOUT_STEPS) {
      const typed = safetyStepTypedData(step);
      const signature = await account.signTypedData(typed as never);
      expect(await recoverTypedDataAddress({ ...(typed as never), signature })).toBe(account.address);
      const message = Object.fromEntries(Object.entries(step.message).map(([k, v]) => [k, typeof v === 'bigint' ? v.toString() : v]));
      const read = parseSafetyStep({ ...step, message, signature });
      expect('refused' in read && read.refused.field).toBe('kind');
      expect('refused' in read && read.refused.problem).toContain(step.kind);
    }
  });

  it('computes the digest the wallet signs, so the signer is recovered from it', async () => {
    for (const kind of SAFETY_STEP_KINDS) {
      const step = await signed(kind);
      const who = await recoverTypedDataAddress({ ...(safetyStepTypedData(step) as never), signature: step.signature });
      expect(who).toBe(account.address);
      expect(safetyStepDigest(step)).toMatch(/^0x[0-9a-f]{64}$/);
    }
  });

  it('binds the digest to the network, the Diamond and every field', () => {
    const base = unsigned('repay');
    const d = safetyStepDigest(base);
    expect(safetyStepDigest({ ...base, chainId: 1 })).not.toBe(d);
    expect(safetyStepDigest({ ...base, diamond: ASSET })).not.toBe(d);
    expect(safetyStepDigest({ ...base, message: { ...base.message, maxTotal: 1n } } as never)).not.toBe(d);
  });

  it('round-trips through the wire form unchanged', async () => {
    for (const kind of SAFETY_STEP_KINDS) {
      const step = await signed(kind);
      const back = parseSafetyStep(JSON.parse(safetyStepWire(step)));
      expect('step' in back && back.step).toEqual({ ...step, signature: step.signature.toLowerCase() });
      expect('step' in back && safetyStepDigest(back.step)).toBe(safetyStepDigest(step));
    }
  });

  it('writes amounts as decimal strings and addresses in lower case', async () => {
    const wire = JSON.parse(safetyStepWire(await signed('repay')));
    expect(wire.message.nonce).toBe((2n ** 200n + 5n).toString());
    expect(wire.message.asset).toBe(ASSET.toLowerCase());
    expect(wire.diamond).toBe(DIAMOND.toLowerCase());
  });

  it('names the position each step needs', async () => {
    expect(safetyStepSide(await signed('repay'))).toBe(1);
    expect(safetyStepSide(await signed('addCollateral'))).toBe(1);
    expect(safetyStepSide(await signed('claim'))).toBe(0);
  });
});

describe('reading a wire message refuses any other shape', () => {
  async function wire(kind: SafetyStep['kind']) {
    return JSON.parse(safetyStepWire(await signed(kind))) as Record<string, any>;
  }
  const refusedField = (r: ReturnType<typeof parseSafetyStep>) => ('refused' in r ? r.refused.field : null);

  it('refuses a field the wallet never showed', async () => {
    const w = await wire('repay');
    expect(refusedField(parseSafetyStep({ ...w, extra: 1 }))).toBe('extra');
    expect(refusedField(parseSafetyStep({ ...w, message: { ...w.message, memo: 'x' } }))).toBe('message.memo');
  });

  it('refuses a missing field, an unknown kind and a field of another kind', async () => {
    const w = await wire('addCollateral');
    const { amount: _a, ...noAmount } = w.message;
    expect(refusedField(parseSafetyStep({ ...w, message: noAmount }))).toBe('message.amount');
    expect(refusedField(parseSafetyStep({ ...w, kind: 'withdraw' }))).toBe('kind');
    expect(refusedField(parseSafetyStep({ ...w, kind: 'claim' }))).toBe('message.asset');
  });

  it('refuses a number that is not a decimal string, or is beyond a uint256', async () => {
    const w = await wire('repay');
    for (const bad of [5, '05', '-1', '0x10', '1.5', '']) {
      expect(refusedField(parseSafetyStep({ ...w, message: { ...w.message, loanId: bad } }))).toBe('message.loanId');
    }
    const over = (2n ** 256n).toString();
    expect(refusedField(parseSafetyStep({ ...w, message: { ...w.message, maxTotal: over } }))).toBe('message.maxTotal');
    const max = (2n ** 256n - 1n).toString();
    expect('step' in parseSafetyStep({ ...w, message: { ...w.message, maxTotal: max } })).toBe(true);
  });

  it('refuses a claim side other than 0 or 1, and a bad address', async () => {
    const w = await wire('claim');
    expect(refusedField(parseSafetyStep({ ...w, message: { ...w.message, side: 2 } }))).toBe('message.side');
    expect(refusedField(parseSafetyStep({ ...w, message: { ...w.message, side: '1' } }))).toBe('message.side');
    expect(refusedField(parseSafetyStep({ ...w, message: { ...w.message, signer: '0x12' } }))).toBe('message.signer');
  });

  it('refuses a bad network id, a bad Diamond and a bad signature', async () => {
    const w = await wire('repay');
    expect(refusedField(parseSafetyStep({ ...w, chainId: 0 }))).toBe('chainId');
    expect(refusedField(parseSafetyStep({ ...w, chainId: '84532' }))).toBe('chainId');
    expect(refusedField(parseSafetyStep({ ...w, diamond: 'nope' }))).toBe('diamond');
    expect('step' in parseSafetyStep({ ...w, signature: '0x' })).toBe(true);
    expect(refusedField(parseSafetyStep({ ...w, signature: '0xabc' }))).toBe('signature');
    expect(refusedField(parseSafetyStep({ ...w, signature: `0x${'ab'.repeat(4097)}` }))).toBe('signature');
    expect('step' in parseSafetyStep({ ...w, signature: `0x${'ab'.repeat(4096)}` })).toBe(true);
  });

  it('refuses a body that is not an object', () => {
    for (const b of [null, [], 'x', 3]) expect(refusedField(parseSafetyStep(b))).toBe('body');
  });
});

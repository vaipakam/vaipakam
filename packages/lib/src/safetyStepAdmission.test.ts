import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import { getAddress, serializeErc6492Signature, type Address, type Hex } from 'viem';
import { safetyStepTypedData, type SafetyStep } from './safetyStep';
import {
  MAX_SAFETY_DEADLINE_AHEAD_SEC,
  admitSafetyStep,
  describeSafetyRefusal,
  type SafetyStepAdmissionContext,
  type SafetyStepReader,
} from './safetyStepAdmission';

// Throwaway test keys; they hold nothing.
const holder = privateKeyToAccount(`0x${'42'.repeat(32)}`);
const other = privateKeyToAccount(`0x${'43'.repeat(32)}`);
const DIAMOND = getAddress('0x00000000000000000000000000000000000000dd');
const SAFE = getAddress('0x00000000000000000000000000000000000000ee');
const NOW = 1_800_000_000n;

async function step(opts: { signer?: Address; by?: typeof holder; deadline?: bigint; signature?: Hex } = {}): Promise<SafetyStep> {
  const u = {
    kind: 'claim' as const,
    chainId: 84532,
    diamond: DIAMOND,
    message: { signer: opts.signer ?? holder.address, loanId: 3n, side: 1 as const, transferCount: 1n, nonce: 9n, deadline: opts.deadline ?? NOW + 600n },
  };
  const signature = opts.signature ?? (await (opts.by ?? holder).signTypedData(safetyStepTypedData(u) as never));
  return { ...u, signature };
}

function reader(over: Partial<SafetyStepReader> = {}): SafetyStepReader & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    checkSignature: async (s, d, sig) => (
      calls.push('account'), over.checkSignature ? over.checkSignature(s, d, sig) : { ok: false, reason: 'mismatch' }
    ),
    hasCode: async (s) => (calls.push('code'), over.hasCode ? over.hasCode(s) : true),
    nonceUsed: async (s, n) => (calls.push('nonce'), over.nonceUsed ? over.nonceUsed(s, n) : false),
  };
}

function ctx(r: SafetyStepReader, over: Partial<SafetyStepAdmissionContext> = {}): SafetyStepAdmissionContext {
  return { nowSec: NOW, diamondFor: (id) => (id === 84532 ? DIAMOND : undefined), reader: r, ...over };
}

const code = (a: Awaited<ReturnType<typeof admitSafetyStep>>) => (a.ok ? 'ok' : a.refused.code);

describe('admitting a signed safety step (#4201)', () => {
  it('admits a plain wallet signature without asking the account', async () => {
    const r = reader();
    const a = await admitSafetyStep(await step(), ctx(r));
    expect(a.ok && a.via).toBe('ecdsa');
    expect(r.calls).toEqual(['nonce']);
  });

  it('asks the account when the signature is not the signer key, and refuses on its no', async () => {
    const s = await step({ by: other });
    expect(code(await admitSafetyStep(s, ctx(reader())))).toBe('bad-signature');
    const yes = await admitSafetyStep(s, ctx(reader({ checkSignature: async () => ({ ok: true, via: 'chain' }) })));
    expect(yes.ok && yes.via).toBe('account');
  });

  it('lets a contract wallet with an empty signature through its own check', async () => {
    const s = await step({ signer: SAFE, signature: '0x' });
    let asked: Hex | null = null;
    const a = await admitSafetyStep(s, ctx(reader({ checkSignature: async (_s, d) => ((asked = d), { ok: true, via: 'chain' }) })));
    expect(a.ok && a.digest).toBe(asked);
  });

  it('refuses a network it serves no Diamond on, and another Diamond', async () => {
    const s = await step();
    expect(code(await admitSafetyStep({ ...s, chainId: 1 }, ctx(reader())))).toBe('unknown-network');
    expect(code(await admitSafetyStep(s, ctx(reader(), { diamondFor: () => SAFE })))).toBe('wrong-diamond');
  });

  it('refuses a passed deadline and one further ahead than the queue takes', async () => {
    expect(code(await admitSafetyStep(await step({ deadline: NOW - 1n }), ctx(reader())))).toBe('expired');
    expect(code(await admitSafetyStep(await step({ deadline: NOW }), ctx(reader())))).toBe('ok');
    const far = NOW + BigInt(MAX_SAFETY_DEADLINE_AHEAD_SEC) + 1n;
    expect(code(await admitSafetyStep(await step({ deadline: far }), ctx(reader())))).toBe('deadline-too-far');
  });

  it('refuses a used nonce', async () => {
    expect(code(await admitSafetyStep(await step(), ctx(reader({ nonceUsed: async () => true }))))).toBe('nonce-used');
  });

  it('reports no answer as unavailable, never as a refusal of the message', async () => {
    const down = async () => {
      throw new Error('rpc down');
    };
    expect(code(await admitSafetyStep(await step(), ctx(reader({ nonceUsed: down }))))).toBe('unavailable');
    const blind = async () => ({ ok: false, reason: 'unavailable' }) as const;
    expect(code(await admitSafetyStep(await step({ by: other }), ctx(reader({ checkSignature: blind }))))).toBe('unavailable');
  });

  it('makes no chain read once the caller budget is spent', async () => {
    const r = reader();
    const a = await admitSafetyStep(await step({ by: other }), ctx(r, { chainReadAllowed: async () => false }));
    expect(code(a)).toBe('limited');
    expect(r.calls).toEqual([]);
  });

  describe('an EIP-6492 wrapped signature', () => {
    const FACTORY = getAddress('0x00000000000000000000000000000000000000fa');
    const wrap = (inner: Hex) => serializeErc6492Signature({ address: FACTORY, data: '0x1234', signature: inner });

    it('checks and queues the inner signature once the account has code', async () => {
      const plain = await step({ signer: SAFE, signature: '0x' });
      const inner = await holder.signTypedData(safetyStepTypedData(plain) as never);
      let checked: Hex | null = null;
      const r = reader({ checkSignature: async (_s, _d, sig) => ((checked = sig), { ok: true, via: 'chain' }) });
      const a = await admitSafetyStep({ ...plain, signature: wrap(inner) }, ctx(r));
      expect(a.ok && a.signature).toBe(inner);
      expect(checked).toBe(inner);
      expect(r.calls).toEqual(['code', 'account', 'nonce']);
    });

    it('never takes the free path for a wrapped signature', async () => {
      const plain = await step();
      const r = reader({ hasCode: async () => false });
      const a = await admitSafetyStep({ ...plain, signature: wrap(plain.signature) }, ctx(r));
      expect(code(a)).toBe('account-not-set-up');
    });

    it('refuses an account with no code here in words', async () => {
      const plain = await step({ signer: SAFE, signature: '0x' });
      const r = reader({ hasCode: async () => false });
      const a = await admitSafetyStep({ ...plain, signature: wrap(`0x${'11'.repeat(65)}`) }, ctx(r));
      expect(code(a)).toBe('account-not-set-up');
      expect(!a.ok && describeSafetyRefusal(a.refused)).toContain('not set up on this network yet');
      expect(r.calls).toEqual(['code']);
    });

    it('reports a failed code read as unavailable', async () => {
      const plain = await step({ signer: SAFE, signature: '0x' });
      const r = reader({
        hasCode: async () => {
          throw new Error('rpc down');
        },
      });
      expect(code(await admitSafetyStep({ ...plain, signature: wrap('0x') }, ctx(r)))).toBe('unavailable');
    });

    it('refuses a malformed wrapper as a bad signature', async () => {
      const plain = await step({ signer: SAFE, signature: '0x' });
      const bad = `0xdeadbeef${'6492'.repeat(16)}` as Hex;
      expect(code(await admitSafetyStep({ ...plain, signature: bad }, ctx(reader())))).toBe('bad-signature');
    });
  });

  it('says every refusal in words', async () => {
    const a = await admitSafetyStep(await step({ deadline: NOW - 5n }), ctx(reader()));
    expect(!a.ok && describeSafetyRefusal(a.refused)).toContain('has passed');
  });
});

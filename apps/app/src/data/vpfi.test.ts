/** The VPFI figures are one block's, each vault figure is its own, and a
 *  figure that could not be read is never a zero. */
import { describe, expect, it, vi } from 'vitest';
import type { PublicClient } from 'viem';
import { copy } from '../content/copy';
import { tierReasonText } from '../lib/tierReason';
import { assertVpfiTokenLive, readVpfiSnapshot } from './vpfi';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const ME = '0x00000000000000000000000000000000000000a1' as const;
const TOKEN = '0x0000000000000000000000000000000000000071' as const;
const NONE = '0x0000000000000000000000000000000000000000' as const;

const EXPLAIN = {
  canonical: true, countedBalance: 30n, balanceTier: 2, stakeStartSec: 1000, minHoldingEndsSec: 2000,
  twa: 10n, rawTier: 1, lookbackTier: 2, effTier: 1, effBps: 1000, heldBy: 3,
};

function client(over: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    getVPFIToken: TOKEN,
    getVPFIBalanceOf: 5n,
    getEffectiveDiscount: [1, 1000],
    getVPFIDiscountTier: [2, 100n, 1000n],
    getVPFIDiscountConsent: true,
    withdrawableNow: 40n,
    freeHolding: 60n,
    explainTier: EXPLAIN,
    ...over,
  };
  const readContract = vi.fn(async ({ functionName }: { functionName: string; blockNumber?: bigint }) => {
    const answer = answers[functionName];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  return { readContract, pub: { getBlockNumber: async () => 77n, readContract } as unknown as PublicClient };
}

describe('the VPFI snapshot', () => {
  it('reads the token and every figure at one block', async () => {
    const { pub, readContract } = client();
    await readVpfiSnapshot(pub, DIAMOND, ME);
    expect(readContract).toHaveBeenCalledTimes(8);
    expect(new Set(readContract.mock.calls.map(([call]) => call.blockNumber))).toEqual(new Set([77n]));
  });

  it('keeps held, counted, withdrawable and chargeable apart', async () => {
    const { pub } = client();
    const s = await readVpfiSnapshot(pub, DIAMOND, ME);
    expect([s.vaultBalance, s.explain?.counted, s.withdrawable, s.chargeable]).toEqual([100n, 30n, 40n, 60n]);
  });

  it('states an unread figure as unread, never as zero', async () => {
    const down = new Error('node');
    const { pub } = client({ withdrawableNow: down, freeHolding: down, explainTier: down });
    const s = await readVpfiSnapshot(pub, DIAMOND, ME);
    expect([s.withdrawable, s.chargeable, s.explain]).toEqual([null, null, null]);
    expect(s.vaultBalance).toBe(100n);
  });

  it('asks only for the token without a wallet, or where VPFI is not registered', async () => {
    const guest = client();
    expect((await readVpfiSnapshot(guest.pub, DIAMOND, undefined)).token).toBe(TOKEN);
    expect(guest.readContract).toHaveBeenCalledTimes(1);
    const absent = client({ getVPFIToken: NONE });
    expect(await readVpfiSnapshot(absent.pub, DIAMOND, ME)).toMatchObject({ registered: false, token: null });
    expect(absent.readContract).toHaveBeenCalledTimes(1);
  });

  it('stops a step whose reviewed token is no longer the network’s', async () => {
    await expect(assertVpfiTokenLive(client().pub, DIAMOND, TOKEN)).resolves.toBeUndefined();
    await expect(assertVpfiTokenLive(client({ getVPFIToken: ME }).pub, DIAMOND, TOKEN)).rejects.toThrow(copy.vpfi.tokenChanged);
    await expect(assertVpfiTokenLive(client({ getVPFIToken: new Error('node') }).pub, DIAMOND, TOKEN)).rejects.toThrow(copy.vpfi.tokenCheckRetry);
  });
});

describe('why the discount is what it is', () => {
  const words = copy.vpfi.tierReason;
  const discountOf = (tier: number) => ({ 1: '10%', 2: '15%' })[tier];
  const down = { kind: 'held-down', tier: 1, bps: 1000n, counted: 2 } as const;

  it('says nothing when the counted VPFI’s own discount applies', () => {
    expect(tierReasonText({ kind: 'applies', tier: 1, bps: 1000n, explained: true }, discountOf)).toBeNull();
  });
  it('names the average and the look-back as the two rules they are', () => {
    expect(tierReasonText({ ...down, held: { by: 'average', averageTier: 1 } }, discountOf)).toBe(
      words.average('15% off', '10% off'),
    );
    expect(tierReasonText({ ...down, held: { by: 'lookback-dip', lookbackTier: 0 } }, discountOf)).toBe(
      words.lookback('15% off', words.noDiscount),
    );
  });
  it('says the switch is off, and what would apply with it on', () => {
    expect(tierReasonText({ kind: 'consent-off', would: { tier: 1, bps: 1000n } }, discountOf)).toContain('10%');
    expect(tierReasonText({ kind: 'consent-off', would: null }, discountOf)).toBe(words.consentOff);
  });
  it('names a tier by number when the table is unread, and says so when the reason is', () => {
    expect(tierReasonText({ ...down, held: { by: 'unnamed' } }, () => undefined)).toContain('tier 2');
    expect(tierReasonText({ kind: 'unread' }, discountOf)).toBe(words.unread);
    expect(tierReasonText({ kind: 'copy', tier: 1, bps: 1000n }, discountOf)).toBe(words.mirror);
  });
});

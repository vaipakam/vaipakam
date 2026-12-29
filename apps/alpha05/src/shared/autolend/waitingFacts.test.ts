import { describe, expect, it } from 'vitest';
import { type PublicClient, decodeFunctionData, encodeEventTopics, encodeAbiParameters, encodeFunctionData, getAddress, type Log } from 'viem';
import {
  FLASH,
  consentLogged,
  consentReviewOpen,
  feesFor,
  feeWithin,
  flashConsentCall,
  flashStanding,
  readWaitingFacts,
  receivesNothing,
  type FlashConsent,
  type FlashNetwork,
  type Known,
} from './waitingFacts';

type Hex = `0x${string}`;
const USDC: Hex = '0x00000000000000000000000000000000000000a1';
const DIAMOND: Hex = '0x00000000000000000000000000000000000000d1';
const OWNER: Hex = '0x00000000000000000000000000000000000000e1';
const net = (p: Partial<FlashNetwork> = {}): Known<FlashNetwork> => ({ known: true, value: { enabled: true, autoLendOn: true, platformPaused: false, minFeeBps: 1, maxFeeBps: 100, platformShareBps: 0, ...p } });
const consent = (p: Partial<FlashConsent> = {}): Known<FlashConsent> => ({ known: true, value: { on: false, feeBps: 0, eligible: true, assetPaused: false, drawableNow: null, ...p } });

describe('flashStanding', () => {
  it('says not here when the step is not deployed', () => {
    expect(flashStanding({ known: false, why: 'absent' }, { known: false, why: 'absent' })).toEqual({ kind: 'not-here' });
  });
  it('says unknown when a read failed', () => {
    expect(flashStanding({ known: false, why: 'unreadable' }, consent()).kind).toBe('unknown');
    expect(flashStanding(net(), { known: false, why: 'unreadable' }).kind).toBe('unknown');
  });
  it('names a consent the network or the asset does not let take draws', () => {
    expect(flashStanding(net({ enabled: false }), consent({ on: true }))).toEqual({ kind: 'network-off', consentOn: true });
    expect(flashStanding(net(), consent({ on: true, eligible: false }))).toEqual({ kind: 'asset-not-eligible', consentOn: true });
    // flashLoan refuses every loan under the platform pause or the asset's own pause.
    expect(flashStanding(net({ platformPaused: true }), consent({ on: true, drawableNow: 10n }))).toEqual({ kind: 'paused', which: 'platform', consentOn: true });
    expect(flashStanding(net(), consent({ on: true, assetPaused: true, drawableNow: 10n }))).toEqual({ kind: 'paused', which: 'asset', consentOn: true });
    // FlashLoanFacet skips every lender while the network's Auto-lend switch is off.
    expect(flashStanding(net({ autoLendOn: false }), consent({ on: true, feeBps: 5 }))).toEqual({ kind: 'auto-lend-off', consentOn: true });
  });
  it('states on with its fee, and off', () => {
    expect(flashStanding(net(), consent({ on: true, feeBps: 5, drawableNow: 10n }))).toEqual({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100, drawsNow: true });
    // The protocol's own source rule draws nothing (a fresh consent, an owner who may not open): said, never "may draw".
    expect(flashStanding(net(), consent({ on: true, feeBps: 5, drawableNow: 0n }))).toMatchObject({ kind: 'on', drawsNow: false });
    expect(flashStanding(net(), consent({ on: true, feeBps: 5 }))).toMatchObject({ kind: 'on', drawsNow: null });
    expect(flashStanding(net(), consent()).kind).toBe('off');
  });
});

describe('consentReviewOpen and receivesNothing', () => {
  it('offers turning on only where it can take draws, and turning off whenever a consent is on', () => {
    expect(consentReviewOpen({ kind: 'off', minFeeBps: 1, maxFeeBps: 100 })).toEqual({ turnOn: true, change: false, turnOff: false });
    expect(consentReviewOpen({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100, drawsNow: true })).toEqual({ turnOn: false, change: true, turnOff: true });
    expect(consentReviewOpen({ kind: 'network-off', consentOn: true })).toEqual({ turnOn: false, change: false, turnOff: true });
    expect(consentReviewOpen({ kind: 'network-off', consentOn: false })).toEqual({ turnOn: false, change: false, turnOff: false });
    expect(consentReviewOpen({ kind: 'auto-lend-off', consentOn: true })).toEqual({ turnOn: false, change: false, turnOff: true });
    expect(consentReviewOpen({ kind: 'unknown' })).toEqual({ turnOn: false, change: false, turnOff: false });
  });
  it('says the balance receives nothing only when that is known', () => {
    expect(receivesNothing({ kind: 'off', minFeeBps: 1, maxFeeBps: 100 })).toBe(true);
    expect(receivesNothing({ kind: 'not-here' })).toBe(true);
    expect(receivesNothing({ kind: 'auto-lend-off', consentOn: true })).toBe(true);
    expect(receivesNothing({ kind: 'paused', which: 'asset', consentOn: true })).toBe(true);
    expect(receivesNothing({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100, drawsNow: false })).toBe(true);
    expect(receivesNothing({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100, drawsNow: null })).toBe(false);
    expect(receivesNothing({ kind: 'asset-not-eligible', consentOn: true })).toBe(true);
    expect(receivesNothing({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100, drawsNow: true })).toBe(false);
    expect(receivesNothing({ kind: 'unknown' })).toBe(false);
  });
});

describe('feesFor', () => {
  const answer = {
    chainId: 1,
    address: OWNER,
    asOf: 1000,
    windowDays: 30 as const,
    notice: 'past-facts-not-a-forecast' as const,
    assets: [{ asset: USDC, toDate: 9n, last30Days: 4n, draws: 2 }],
  };
  it('reads the asset row, and zero where the asset has none', () => {
    expect(feesFor(answer, null, USDC)).toEqual({ kind: 'known', toDate: 9n, last30Days: 4n, asOf: 1000 });
    expect(feesFor(answer, null, DIAMOND)).toEqual({ kind: 'known', toDate: 0n, last30Days: 0n, asOf: 1000 });
    expect(feesFor({ ...answer, asOf: null, assets: [] }, null, USDC)).toEqual({ kind: 'known', toDate: 0n, last30Days: null, asOf: null });
  });
  it('states unknown with the failure', () => {
    expect(feesFor(null, 'down', USDC)).toEqual({ kind: 'unknown', reason: 'down' });
  });
});

describe('feeWithin', () => {
  it('takes a whole bps inside the bounds only', () => {
    expect(feeWithin(5, 1, 100)).toBe(5);
    expect(feeWithin(0, 1, 100)).toBeNull();
    expect(feeWithin(101, 1, 100)).toBeNull();
    expect(feeWithin(null, 1, 100)).toBeNull();
  });
});

describe('flashConsentCall', () => {
  it('sends the fee and the consent on, and neither off', () => {
    const on = flashConsentCall(USDC, true, 5, true, 99n);
    expect(decodeFunctionData({ abi: FLASH, data: encodeFunctionData(on) }).args).toEqual([getAddress(USDC), true, 5, true, 99n]);
    const off = flashConsentCall(USDC, false, 5, true, 99n);
    expect(decodeFunctionData({ abi: FLASH, data: encodeFunctionData(off) }).args).toEqual([getAddress(USDC), false, 0, false, 99n]);
  });
});

describe('consentLogged', () => {
  const log = (lender: Hex, asset: Hex, on: boolean, fee: number, address: Hex = DIAMOND): Log =>
    ({
      address,
      topics: encodeEventTopics({ abi: FLASH, eventName: 'FlashConsentSet', args: { lender, lendingAsset: asset } }),
      data: encodeAbiParameters([{ type: 'bool' }, { type: 'uint16' }, { type: 'uint16' }], [on, fee, 0]),
      blockNumber: 1n,
      blockHash: '0x' + '0'.repeat(64),
      logIndex: 0,
      transactionHash: '0x' + '0'.repeat(64),
      transactionIndex: 0,
      removed: false,
    }) as unknown as Log;
  it('reads the owner’s consent for the asset from the Diamond’s log', () => {
    expect(consentLogged([log(OWNER, USDC, true, 5)], DIAMOND, OWNER, USDC)).toEqual({ on: true, feeBps: 5 });
  });
  it('ignores another lender, another asset and another contract', () => {
    expect(consentLogged([log(DIAMOND, USDC, true, 5), log(OWNER, DIAMOND, true, 5), log(OWNER, USDC, true, 5, USDC)], DIAMOND, OWNER, USDC)).toBeNull();
  });
});

describe('readWaitingFacts', () => {
  const client = (reads: Record<string, unknown>) =>
    ({
      getBlockNumber: async () => 7n,
      readContract: async ({ functionName }: { functionName: string }) => {
        const v = reads[functionName];
        if (v instanceof Error) throw v;
        return v;
      },
    }) as unknown as PublicClient;
  const all = {
    getFlashLendingConfig: [true, 1, 100, 8],
    getFlashPlatformShare: [0, 0n],
    isLenderIntentEnabled: false,
    getLendingWaitingSince: 0n,
    getFlashConsent: [true, 5, 0n, 0n, 0],
    isFlashEligible: true,
    isAssetPaused: false,
    paused: false,
    maxFlashLoan: 0n,
  };
  it('fails the read when a balance cannot be read, never drops the row', async () => {
    await expect(readWaitingFacts(client({ ...all, getLendingBalance: new Error('rpc down') }), DIAMOND, OWNER, [USDC])).rejects.toThrow('rpc down');
  });
  it('answers every asset asked for, an empty balance included, with the Auto-lend switch', async () => {
    const got = await readWaitingFacts(client({ ...all, getLendingBalance: 0n }), DIAMOND, OWNER, [USDC]);
    expect(got.assets.map((a) => a.balance)).toEqual([0n]);
    expect(got.network.known && got.network.value.autoLendOn).toBe(false);
    expect(flashStanding(got.network, got.assets[0]!.consent).kind).toBe('auto-lend-off');
  });
});

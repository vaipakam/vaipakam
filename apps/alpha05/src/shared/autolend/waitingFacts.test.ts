import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeEventTopics, encodeAbiParameters, encodeFunctionData, getAddress, type Log } from 'viem';
import {
  FLASH,
  consentLogged,
  consentReviewOpen,
  feesFor,
  feeWithin,
  flashConsentCall,
  flashStanding,
  receivesNothing,
  type FlashConsent,
  type FlashNetwork,
  type Known,
} from './waitingFacts';

type Hex = `0x${string}`;
const USDC: Hex = '0x00000000000000000000000000000000000000a1';
const DIAMOND: Hex = '0x00000000000000000000000000000000000000d1';
const OWNER: Hex = '0x00000000000000000000000000000000000000e1';
const net = (p: Partial<FlashNetwork> = {}): Known<FlashNetwork> => ({ known: true, value: { enabled: true, minFeeBps: 1, maxFeeBps: 100, platformShareBps: 0, ...p } });
const consent = (p: Partial<FlashConsent> = {}): Known<FlashConsent> => ({ known: true, value: { on: false, feeBps: 0, eligible: true, ...p } });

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
  });
  it('states on with its fee, and off', () => {
    expect(flashStanding(net(), consent({ on: true, feeBps: 5 }))).toEqual({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100 });
    expect(flashStanding(net(), consent()).kind).toBe('off');
  });
});

describe('consentReviewOpen and receivesNothing', () => {
  it('offers turning on only where it can take draws, and turning off whenever a consent is on', () => {
    expect(consentReviewOpen({ kind: 'off', minFeeBps: 1, maxFeeBps: 100 })).toEqual({ turnOn: true, change: false, turnOff: false });
    expect(consentReviewOpen({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100 })).toEqual({ turnOn: false, change: true, turnOff: true });
    expect(consentReviewOpen({ kind: 'network-off', consentOn: true })).toEqual({ turnOn: false, change: false, turnOff: true });
    expect(consentReviewOpen({ kind: 'network-off', consentOn: false })).toEqual({ turnOn: false, change: false, turnOff: false });
    expect(consentReviewOpen({ kind: 'unknown' })).toEqual({ turnOn: false, change: false, turnOff: false });
  });
  it('says the balance receives nothing only when that is known', () => {
    expect(receivesNothing({ kind: 'off', minFeeBps: 1, maxFeeBps: 100 })).toBe(true);
    expect(receivesNothing({ kind: 'not-here' })).toBe(true);
    expect(receivesNothing({ kind: 'asset-not-eligible', consentOn: true })).toBe(true);
    expect(receivesNothing({ kind: 'on', feeBps: 5, minFeeBps: 1, maxFeeBps: 100 })).toBe(false);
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
      data: encodeAbiParameters([{ type: 'bool' }, { type: 'uint16' }], [on, fee]),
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

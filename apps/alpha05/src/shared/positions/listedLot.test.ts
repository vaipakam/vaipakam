import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Abi, type AbiEvent, type Log, type PublicClient } from 'viem';
import { VaultDepositoryFacetABI } from '@vaipakam/contracts/abis';
import { lotBlockers, lotCall, lotChanged, lotReceipt, lotSubject, measureLot, readLotAway, type LotAway, type LotReview } from './listedLot';

type Hex = `0x${string}`;
const ABI = VaultDepositoryFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000' as Hex;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const OWNER = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const LOCKER = '0x00000000000000000000000000000000000000c1' as Hex;
const NFT = '0x00000000000000000000000000000000000000c0' as Hex;
const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const ref = { owner: OWNER, offerKeyed: false, ref: 9n };
const lot: LotAway = { ...ref, locker: LOCKER, asset: NFT, tokenId: 7n, units: 1n, released: 1n };
const review = (over: Partial<LotReview> = {}): LotReview => ({ identity: 'x', subject: lotSubject(ref), readAt: 1, ref, lot, dryRun: null, ...over });
const client = (v: readonly unknown[]) => ({ readContract: async () => v }) as unknown as PublicClient;
const returned = (owner: Hex, address = DIAMOND): Log => {
  const ev = ABI.find((e) => e.type === 'event' && e.name === 'ReleasedLotReturned') as AbiEvent;
  const known: Record<string, unknown> = { owner };
  const args = Object.fromEntries(ev.inputs.map((i) => [i.name!, known[i.name!] ?? (i.type === 'address' ? OTHER : i.type === 'bool' ? false : i.type === 'bytes32' ? `0x${'00'.repeat(32)}` : 0n)]));
  const data = ev.inputs.filter((i) => !i.indexed);
  return { address, topics: encodeEventTopics({ abi: [ev], eventName: ev.name, args } as never), data: encodeAbiParameters(data, data.map((i) => args[i.name!])) } as unknown as Log;
};

describe('an NFT left in an ended listing’s locker', () => {
  it('is shown only once the listing has ended and something is still there', async () => {
    expect(await readLotAway(client([LOCKER, false, NFT, 7n, 1n, 1n]), DIAMOND, ref)).toEqual(lot);
    expect(await readLotAway(client([ZERO, false, ZERO, 0n, 0n, 0n]), DIAMOND, ref)).toBeNull();
    expect(await readLotAway(client([LOCKER, true, NFT, 7n, 1n, 0n]), DIAMOND, ref)).toBeNull();
    expect(await readLotAway(client([LOCKER, false, NFT, 7n, 0n, 0n]), DIAMOND, ref)).toBeNull();
  });
  it('goes to the vault it came from, which the review names in full', () => {
    expect(lotCall(ref, DIAMOND)).toMatchObject({ address: DIAMOND, functionName: 'bringBackListedLot', args: [OWNER, false, 9n] });
    const r = lotReceipt(review(), '#7', copy);
    expect(r.rows[1]!.value).toEqual({ kind: 'text', text: OWNER });
    expect(r.consequences[0]).toBe('listedLot.becomesFree');
    expect(lotReceipt(review({ lot: { ...lot, released: 0n } }), '#7', copy).consequences[0]).toBe('listedLot.staysHeld');
  });
  it('stops while the token still refuses, or once it is home', () => {
    expect(lotBlockers(review(), copy)).toEqual([]);
    expect(lotBlockers(review({ lot: null }), copy)).toEqual(['listedLot.home']);
    expect(lotBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['reviewedStep.dryRunUnread']);
    expect(lotBlockers(review({ dryRun: { code: 'X', reason: 'no', reopensAt: null, remedy: null } }), copy)).toEqual(['listedLot.refusesStill{"reason":"no"}']);
    expect(lotChanged(review(), review({ lot: { ...lot, locker: OTHER } }), copy)).toBe('reviewedStep.changedState');
    expect(lotChanged(review(), review(), copy)).toBeNull();
  });
  it('is said to be home only when nothing of it is left away', () => {
    const status = (logs: Log[], after: LotAway | null | 'unread') => measureLot(review(), logs, DIAMOND, after, copy)[0]!.status;
    expect(status([], null)).toBe('done');
    expect(status([returned(OWNER)], 'unread')).toBe('done');
    expect(status([returned(OTHER), returned(OWNER, OTHER)], 'unread')).toBe('unknown');
    expect(status([returned(OWNER)], lot)).toBe('unknown');
  });
});

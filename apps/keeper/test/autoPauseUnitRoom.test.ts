/**
 * The auto-pause watcher's alert for a payment past what every vault together
 * had left of an asset: told once with its figures, read again after a failed
 * read, and never a pause.
 */
import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import { readUnitRoomCrossings } from '../host/autoPauseChain';
import { runAssetWatch, type UnitRoomCrossing } from '../src/autoPause';
import { adoptedHere, ASSET, DIAMOND, fakeChain, memMarks, memStore, settings } from './helpers/autoPauseRun';

const ACCOUNT = '0x5555555555555555555555555555555555555555' as Address;
const TX = `0x${'aa'.repeat(32)}` as Hex;
const crossing = (over: Partial<UnitRoomCrossing> = {}): UnitRoomCrossing => ({ hash: TX, block: 101n, logIndex: 4, account: ACCOUNT, asset: ASSET, amount: 900n, roomLeft: 250n, ...over });

function setup(list: UnitRoomCrossing[]) {
  const marks = memMarks({ diamond: DIAMOND.toLowerCase(), 'unit-room-scan': '100', 'unit-room-scan-hash': '0x64' });
  const chain = fakeChain({});
  chain.unitRoomCrossings = async (from, to) => list.filter((c) => c.block >= from && c.block <= to);
  chain.next();
  const alerts: { key: string; text: string }[] = [];
  const deps = {
    chains: [chain], store: memStore(), marks, settings: settings(), armed: true, adopted: adoptedHere, holdLease: async () => true,
    alert: async (_c: number | null, key: string, text: string) => void alerts.push({ key, text }), nowSec: () => 1_000, log: () => {},
  };
  return { chain, alerts, marks, run: () => runAssetWatch(deps) };
}

describe("a payment past the platform's room", () => {
  it('is posted with who was paid, how much and what was left, and never pauses', async () => {
    const t = setup([crossing()]);
    await t.run();
    expect(t.alerts.map((a) => a.key)).toEqual([`auto-pause:unit-room:1:${ASSET.toLowerCase()}:${TX}:4`]);
    expect(t.alerts[0].text).toMatch(/^PAST THE PLATFORM'S ROOM on testnet: 1 payment of 0x1111.*, 900 base units in all.*900 to account 0x5555.* with 250 left, at block 101/);
    expect(t.alerts[0].text).toContain('the emergency exit that opens in a long platform pause');
    expect(t.alerts[0].text).toContain('Nothing was paused');
    expect(t.chain.sent).toEqual([]);
    await t.run();
    expect(t.alerts, 'told once').toHaveLength(1);
  });

  it('is one post per asset and range, with the count, the total and the three largest', async () => {
    const other = '0x4444444444444444444444444444444444444444' as Address;
    const t = setup([...[10n, 40n, 20n, 30n].map((amount, i) => crossing({ logIndex: i, amount, roomLeft: i === 0 ? 6n : 0n })), crossing({ logIndex: 9, asset: other, amount: 7n })]);
    await t.run();
    expect(t.alerts).toHaveLength(2);
    expect(t.alerts[0].text).toMatch(/4 payments of 0x1111.*, 100 base units in all.*\(6 before the first\).*The 3 largest: 40 to .*; 30 to .*; 20 to /);
    expect(t.alerts[0].text).not.toContain('10 to account');
    expect(t.alerts[1].text).toContain(`1 payment of ${other}`);
  });

  it('says blocks it could not read and reads them again', async () => {
    const t = setup([crossing()]);
    const read = t.chain.unitRoomCrossings;
    t.chain.unitRoomCrossings = async () => { throw new Error('no answer'); };
    await t.run();
    expect(t.alerts.at(-1)?.text).toMatch(/payments past the platform's room for an asset from block 101 could not be read/);
    expect(t.marks.m.get('1|unit-room-scan')).toBe('100');
    t.chain.unitRoomCrossings = read;
    await t.run();
    expect(t.alerts.at(-1)?.key).toContain('unit-room:');
    expect(t.marks.m.get('1|unit-room-scan')).toBe('101');
  });
});

describe('the chain read', () => {
  const log = (args: object) => ({ transactionHash: TX, blockNumber: 101n, logIndex: 4, eventName: 'OutflowPastUnitRoom', args });
  it('reads the Diamond only, for the one event, in bounded requests', async () => {
    const asked: { address: Address; events: { name: string }[]; fromBlock: bigint; toBlock: bigint }[] = [];
    const client = { getLogs: async (a: (typeof asked)[number]) => { asked.push(a); return a.fromBlock === 1n ? [log({ account: ACCOUNT, asset: ASSET, amount: 900n, roomLeft: 250n })] : []; } };
    expect(await readUnitRoomCrossings(client, DIAMOND, 1n, 2_500n)).toEqual([crossing()]);
    expect(asked.map((a) => [a.fromBlock, a.toBlock])).toEqual([[1n, 2_000n], [2_001n, 2_500n]]);
    expect(asked[0].address).toBe(DIAMOND);
    expect(asked[0].events.map((e) => e.name)).toEqual(['OutflowPastUnitRoom']);
  });

  it('refuses a log that lacks a figure rather than leaving it out', async () => {
    const client = { getLogs: async () => [log({ account: ACCOUNT, asset: ASSET, amount: 900n })] };
    await expect(readUnitRoomCrossings(client, DIAMOND, 1n, 2n)).rejects.toThrow(/has no roomLeft/);
  });
});

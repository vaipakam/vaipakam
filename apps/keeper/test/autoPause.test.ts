/**
 * #4190 — the auto-pause watcher's rules and run: the settings and their
 * bounds, when each signal trips, the on-chain reason's one form, the key
 * check, the code-change placement, the vault read plan and the gates in
 * front of the one send.
 */
import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import {
  ALERT_ONLY,
  AUTO_PAUSE_DEFAULTS,
  MAX_SEEN_GAP_SEC,
  REASON_MAX_BYTES,
  SETTING_BOUNDS,
  SETTING_ENV,
  judge,
  ledgerShort,
  pauseReason,
  readAutoPauseSettings,
  roleRefusal,
  ROOM_STATE_NONE,
  roomBelowFloor,
  roomReading,
  runAssetWatch,
  runAutoPause,
  type AutoPauseSettings,
  type MarkStore,
  type Observation,
  type SignalId,
  type SignalRow,
} from '../src/autoPause';
import { MAX_SCAN_BLOCKS, checkCode, ownerCallIsChange, parseAnchor, placeCodeChange, type ChangeTx, type CodeCheck, type Explanation, type OwnershipChange } from '../src/autoPauseCode';
import { MOVED_PER_RUN, openLedgerQueue, sweepBudget, type VaultSource } from '../src/autoPauseLedger';
import { autoPauseArmed, autoPauseEnvRefusal, extraLedgerAssets } from '../host/autoPauseHost';
import { relayerEnvRefusal } from '../host/safetyRelayerHost';
import { adoptedHere, ASSET, DIAMOND, fakeChain, memMarks, memStore, settings, status, VAULT, vaultSource } from './helpers/autoPauseRun';

const KEY = `0x${'11'.repeat(32)}`;
const FP = `0x${'cd'.repeat(32)}` as Hex;

function obs(signal: SignalId, block: bigint, holding = true, extra: Partial<Observation> = {}): Observation {
  return { signal, subject: ASSET, asset: ASSET, holding, figures: 'f', block, ...extra };
}

/** Feed one signal through `judge` read by read, as the run stores it. */
function feed(signal: SignalId, reads: { at: number; block: bigint }[], s = settings()) {
  let row: SignalRow | undefined;
  let last = judge(obs(signal, reads[0].block), undefined, reads[0].at, s);
  for (const r of reads) {
    last = judge(obs(signal, r.block), row, r.at, s);
    if (last.kind !== 'clear') row = last.row;
  }
  return last;
}

describe('settings (#4190)', () => {
  it('takes the defaults when nothing is set, and refuses a value out of bounds or not whole, by name', () => {
    expect(readAutoPauseSettings({})).toEqual({ settings: settings(), refused: [] });
    for (const [key, [lo, hi]] of Object.entries(SETTING_BOUNDS) as [keyof typeof SETTING_BOUNDS, [number, number]][]) {
      const env = SETTING_ENV[key];
      expect(readAutoPauseSettings({ [env]: String(lo) }).settings[key]).toBe(lo);
      expect(readAutoPauseSettings({ [env]: String(hi) }).settings[key]).toBe(hi);
      expect(readAutoPauseSettings({ [env]: String(lo - 1) }).refused, env).toEqual([`${env} must be from ${lo} to ${hi}`]);
      expect(readAutoPauseSettings({ [env]: String(hi + 1) }).refused, env).toEqual([`${env} must be from ${lo} to ${hi}`]);
      expect(readAutoPauseSettings({ [env]: '1.5' }).refused, env).toEqual([`${env} is not a whole number`]);
    }
  });

  it('reads the alert-only list as chainId:0xaddress, lowercased and deduplicated, and refuses anything else', () => {
    const a = '0xAbCdEf0000000000000000000000000000000001';
    const r = readAutoPauseSettings({ AUTO_PAUSE_ALERT_ONLY_ASSETS: ` 84532:${a}, 84532:${a.toLowerCase()} ,` });
    expect(r.refused).toEqual([]);
    expect(r.settings.alertOnlyAssets).toEqual([`84532:${a.toLowerCase()}`]);
    expect(readAutoPauseSettings({ AUTO_PAUSE_ALERT_ONLY_ASSETS: a }).refused).toHaveLength(1);
    expect(readAutoPauseSettings({ AUTO_PAUSE_LEDGER_EXTRA_ASSETS: `97:${a}` }).settings.ledgerExtraAssets).toEqual([`97:${a.toLowerCase()}`]);
    expect(readAutoPauseSettings({ AUTO_PAUSE_LEDGER_EXTRA_ASSETS: 'x' }).refused).toEqual(['AUTO_PAUSE_LEDGER_EXTRA_ASSETS entry "x" is not chainId:0xaddress']);
    expect(extraLedgerAssets(97, { ledgerExtraAssets: [`97:${a.toLowerCase()}`, `1:${a.toLowerCase()}`] }, [VAULT, undefined])).toEqual([VAULT, a.toLowerCase()]);
  });
});

describe('when a signal trips (#4190)', () => {
  it('signal 1 trips after the hold AND the reads, not before', () => {
    const s = settings();
    // Three reads, the last exactly at the hold.
    expect(feed('price', [{ at: 0, block: 1n }, { at: 450, block: 2n }, { at: s.priceHoldSec, block: 3n }]).kind).toBe('tripped');
    // One second short.
    expect(feed('price', [{ at: 0, block: 1n }, { at: 450, block: 2n }, { at: s.priceHoldSec - 1, block: 3n }]).kind).toBe('watching');
    // The hold reached in two reads only.
    expect(feed('price', [{ at: 0, block: 1n }, { at: s.priceHoldSec, block: 2n }]).kind).toBe('watching');
  });

  /** Reads every five minutes up to `end`, as the minute loop gives and more. */
  const every = (end: number) => [...Array.from({ length: Math.floor(end / 300) }, (_, i) => ({ at: i * 300, block: BigInt(i + 1) })), { at: end, block: 1000n }];

  it('signal 2 trips after its hold', () => {
    const s = settings();
    expect(feed('room', every(s.roomHoldSec)).kind).toBe('tripped');
    expect(feed('room', every(s.roomHoldSec - 1)).kind).toBe('watching');
  });

  it('signals 1 and 2 never pause before the per-asset entry (#4498): their trip carries the reason', () => {
    const v = feed('price', [{ at: 0, block: 1n }, { at: 450, block: 2n }, { at: 900, block: 3n }]);
    expect(v.kind === 'tripped' && v.withheld).toBe(ALERT_ONLY.price);
    const r = feed('room', every(1800));
    expect(r.kind === 'tripped' && r.withheld).toBe(ALERT_ONLY.room);
  });

  it('signal 3 trips on the second read only in a later block', () => {
    expect(feed('code', [{ at: 0, block: 5n }, { at: 60, block: 6n }]).kind).toBe('tripped');
    expect(feed('code', [{ at: 0, block: 5n }, { at: 60, block: 5n }]).kind).toBe('watching');
  });

  it('signal 4 trips on two reads at least the confirm time apart, in different blocks', () => {
    const s = settings();
    expect(feed('vault-ledger', [{ at: 0, block: 5n }, { at: s.ledgerConfirmSec, block: 6n }]).kind).toBe('tripped');
    expect(feed('vault-ledger', [{ at: 0, block: 5n }, { at: s.ledgerConfirmSec - 1, block: 6n }]).kind).toBe('watching');
    expect(feed('vault-ledger', [{ at: 0, block: 5n }, { at: s.ledgerConfirmSec, block: 5n }]).kind).toBe('watching');
  });

  it('a gap between reads longer than the limit starts the count again', () => {
    const v = feed('vault-ledger', [{ at: 0, block: 5n }, { at: MAX_SEEN_GAP_SEC + 1, block: 6n }]);
    expect(v.kind === 'watching' && v.started).toBe(true);
  });

  it('a reading that no longer holds clears', () => {
    expect(judge(obs('code', 1n, false), { since: 0, lastSeen: 0, reads: 1, firstBlock: 1n }, 10, settings()).kind).toBe('clear');
  });

  it('the room and ledger tests', () => {
    expect(roomBelowFloor(10_000n, 499n, 500)).toBe(true);
    expect(roomBelowFloor(10_000n, 500n, 500)).toBe(false);
    expect(roomBelowFloor(0n, 0n, 500)).toBe(false);
    expect(ledgerShort(60n, 41n, 100n)).toBe(true);
    expect(ledgerShort(60n, 40n, 100n)).toBe(false);
  });
  it('says that no room applies, and never reads its zeros as a room run dry', () => {
    expect(roomReading(0n, 0n, ROOM_STATE_NONE, 500)).toEqual({
      holding: false,
      figures: 'no withdrawal room applies to the asset',
    });
    // The room stands as stated in every other state.
    for (const state of [0, 2, 3]) {
      expect(roomReading(10_000n, 499n, state, 500)).toEqual({ holding: true, figures: 'room 499 of 10000, floor 500 bps' });
      expect(roomReading(10_000n, 500n, state, 500).holding).toBe(false);
    }
  });
});

describe('the on-chain reason (#4190)', () => {
  it('has one form and never passes 160 bytes; the figures are cut, never the head or the block', () => {
    const r = pauseReason(obs('vault-ledger', 0n, true, { figures: 'x'.repeat(400) }), 123456789n);
    expect(Buffer.byteLength(r)).toBeLessThanOrEqual(REASON_MAX_BYTES);
    expect(r.startsWith(`auto-pause s4 ${ASSET} `)).toBe(true);
    expect(r.endsWith('~ b123456789')).toBe(true);
    expect(pauseReason(obs('code', 0n, true, { asset: null, figures: 'é\n' }), 7n)).toBe('auto-pause s3 - ?? b7');
  });
});

describe('the watcher key (#4190)', () => {
  it('may hold WATCHER_ROLE and nothing else', () => {
    expect(roleRefusal({ watcher: true, others: [] })).toBeNull();
    expect(roleRefusal({ watcher: false, others: [] })).toMatch(/does not hold WATCHER_ROLE/);
    expect(roleRefusal({ watcher: true, others: ['PAUSER_ROLE'] })).toMatch(/holds PAUSER_ROLE/);
  });

  it('never runs beside the keeper or relayer key, and they never run beside it', () => {
    expect(autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: KEY })).toBeNull();
    expect(autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: KEY, KEEPER_PRIVATE_KEY: KEY })).toMatch(/KEEPER_PRIVATE_KEY/);
    expect(autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: KEY, SAFETY_RELAYER_PRIVATE_KEY: KEY })).toMatch(/SAFETY_RELAYER_PRIVATE_KEY/);
    expect(autoPauseEnvRefusal({})).toMatch(/not set/);
    const retired = autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: KEY, AUTO_PAUSE_SECOND_RPC_84532: 'https://two.invalid/SECRET' });
    expect(retired).toMatch(/AUTO_PAUSE_SECOND_RPC_84532 is retired/);
    expect(retired).not.toMatch(/SECRET\b|invalid/);
    const unusable = autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: KEY, RPC_BASE_SEPOLIA: 'https://one.invalid two.invalid/SECRET' });
    expect(unusable).toMatch(/not an http\(s\) URL in the network's RPC setting: .+ provider 2$/);
    expect(unusable).not.toMatch(/SECRET\b|invalid/);
    expect(autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: '0x12' })).toMatch(/32-byte/);
    expect(autoPauseEnvRefusal({ AUTO_PAUSE_PRIVATE_KEY: KEY, AUTO_PAUSE_ROOM_FLOOR_BPS: '0' })).toMatch(/settings refused/);
    expect(relayerEnvRefusal({ SAFETY_RELAYER_PRIVATE_KEY: KEY, AUTO_PAUSE_PRIVATE_KEY: KEY })).toMatch(/AUTO_PAUSE_PRIVATE_KEY/);
    expect(autoPauseArmed({ AUTO_PAUSE_ENABLED: 'true' })).toBe(true);
    expect(autoPauseArmed({ AUTO_PAUSE_ENABLED: '1' })).toBe(false);
  });
});

const tx = (hash: string, block: bigint): ChangeTx => ({ hash: hash as Hex, block, emitter: DIAMOND, event: 'DiamondCut' });

describe('placing a code change (#4190)', () => {
  const run = (marks: MarkStore, block: bigint, txs: ChangeTx[], explain: (t: ChangeTx) => Explanation) =>
    placeCodeChange({ chainId: 1, block, marks, changes: async (f, t) => txs.filter((x) => x.block >= f && x.block <= t), explain: async (t) => explain(t), blockHash: async (b) => `0x${b.toString(16)}` });

  it('cannot place a change with no block where the code last matched: alert only', async () => {
    expect((await run(memMarks(), 100n, [], () => ({ kind: 'explained', how: '' }))).kind).toBe('unplaceable');
  });

  it('a change the recorded owner executed is explained, and says a record update is owed', async () => {
    const p = await run(memMarks({ 'code-match': '10' }), 100n, [tx('0xaa', 50n), tx('0xaa', 50n)], () => ({ kind: 'explained', how: 'timelock' }));
    expect(p.kind).toBe('explained');
    expect(p.kind === 'explained' && p.detail).toMatch(/1 transaction\b.*Record update owed/);
  });

  it('one change without the owner makes the whole change unexplained, and the mark keeps it', async () => {
    const marks = memMarks({ 'code-match': '10' });
    const p = await run(marks, 100n, [tx('0xaa', 50n), tx('0xbb', 60n)], (t) => (t.hash === '0xbb' ? { kind: 'unexplained', why: 'not the owner' } : { kind: 'explained', how: 'x' }));
    expect(p.kind).toBe('unexplained');
    // The next run, with nothing new found, still reads it as unexplained.
    expect((await run(marks, 101n, [], () => ({ kind: 'explained', how: 'x' }))).kind).toBe('unexplained');
  });

  it('code that moved with no change transaction at all is unexplained', async () => {
    expect((await run(memMarks({ 'code-match': '10' }), 100n, [], () => ({ kind: 'explained', how: '' }))).kind).toBe('unexplained');
  });

  it('a long gap is scanned a step a run, counted neither way until it is done', async () => {
    const marks = memMarks({ 'code-match': '0' });
    const end = MAX_SCAN_BLOCKS * 2n + 5n;
    expect((await run(marks, end, [], () => ({ kind: 'explained', how: '' }))).kind).toBe('placing');
    expect(marks.m.get('1|code-scan')).toBe(MAX_SCAN_BLOCKS.toString());
    expect((await run(marks, end, [], () => ({ kind: 'explained', how: '' }))).kind).toBe('placing');
    expect((await run(marks, end, [], () => ({ kind: 'explained', how: '' }))).kind).toBe('unexplained');
  });
});

describe('placing a code change: every change in a transaction (#4190 Codex r1)', () => {
  it('drops what the scan found when a reorg replaces a scanned block, explained or not', async () => {
    const A = `0x${'a1'.repeat(32)}`;
    const B = `0x${'b2'.repeat(32)}`;
    const marks = memMarks({ 'code-match': '10' });
    let fork = 'x';
    const run = (block: bigint, txs: ChangeTx[], e: (t: ChangeTx) => Explanation) =>
      placeCodeChange({ chainId: 1, block, marks, changes: async (f, t) => txs.filter((x) => x.block >= f && x.block <= t), explain: async (t) => e(t), blockHash: async (b) => `0x${fork}${b}` });
    // An explained change, scanned through block 100.
    expect((await run(100n, [tx(A, 99n)], () => ({ kind: 'explained', how: 'timelock' }))).kind).toBe('explained');
    // A reorg replaces block 99 with an unexplained change: the range is placed again.
    fork = 'y';
    const again = await run(101n, [tx(B, 99n)], () => ({ kind: 'unexplained', why: 'no owner step' }));
    expect(again).toMatchObject({ kind: 'unexplained', tx: B });
    // And back: the unexplained change a reorg dropped is forgotten.
    fork = 'z';
    expect((await run(102n, [tx(A, 99n)], () => ({ kind: 'explained', how: 'timelock' }))).kind).toBe('explained');
    expect(await marks.get(1, 'code-unexplained')).toBeNull();
  });

  it('moves nothing when the last block is replaced while it is read', async () => {
    const marks = memMarks({ 'code-match': '10' });
    let n = 0;
    const p = await placeCodeChange({ chainId: 1, block: 100n, marks, changes: async () => [tx('0xaa', 50n)], explain: async () => ({ kind: 'explained', how: 't' }), blockHash: async () => `0x${n++}` });
    expect(p.kind).toBe('placing');
    expect(await marks.get(1, 'code-scan')).toBeNull();
  });

  it('judges each emitter in one transaction on its own, and counts the transaction once', async () => {
    const BEACON = '0x3333333333333333333333333333333333333333' as Address;
    const both: ChangeTx[] = [tx('0xaa', 50n), { hash: '0xaa' as Hex, block: 50n, emitter: BEACON, event: 'CurrentVaultVersionSet' }];
    const marks = memMarks({ 'code-match': '10' });
    const p = await placeCodeChange({
      chainId: 1,
      block: 100n,
      marks,
      changes: async () => both,
      explain: async (t) => (t.emitter === BEACON ? { kind: 'unexplained', why: 'no owner step' } : { kind: 'explained', how: 'timelock' }),
      blockHash: async (b) => `0x${b.toString(16)}`,
    });
    expect(p.kind).toBe('unexplained');
    expect(p.kind === 'unexplained' && p.detail).toMatch(/CurrentVaultVersionSet/);
    expect(marks.m.get('1|code-found')).toBe('1');
  });
});

describe('placing a code change: each log and the baseline (#4190 Codex r6)', () => {
  it('judges two upgrades of one proxy in one transaction separately', async () => {
    const PROXY = '0x4444444444444444444444444444444444444444' as Address;
    const GOOD = '0x5555555555555555555555555555555555555555' as Address;
    const BAD = '0x6666666666666666666666666666666666666666' as Address;
    const up = (impl: Address, logIndex: number): ChangeTx => ({ hash: '0xaa' as Hex, block: 50n, emitter: PROXY, event: 'Upgraded', implementation: impl, logIndex });
    const p = await placeCodeChange({
      chainId: 1,
      block: 100n,
      marks: memMarks({ 'code-match': '10', 'code-match-hash': '0xa' }),
      changes: async () => [up(GOOD, 1), up(BAD, 2)],
      explain: async (t) => (t.implementation === BAD ? { kind: 'unexplained', why: 'not the template' } : { kind: 'explained', how: 'template' }),
      blockHash: async (b) => `0x${b.toString(16)}`,
    });
    expect(p.kind).toBe('unexplained');
  });

  it('steps the baseline back when a reorg replaced the block where the code last matched', async () => {
    const marks = memMarks({ 'code-match': '300', 'code-match-hash': '0xold', 'code-scan': '400', 'code-scan-hash': '0x190', 'code-found': '1' });
    const seen: bigint[] = [];
    const p = await placeCodeChange({
      chainId: 1,
      block: 400n,
      marks,
      changes: async (f, t) => {
        seen.push(f, t);
        return [tx(`0x${'cc'.repeat(32)}`, 100n)];
      },
      explain: async () => ({ kind: 'unexplained', why: 'no owner step' }),
      blockHash: async (b) => `0x${b.toString(16)}`,
    });
    // The change below the old baseline is found: the scan restarts at 300 - 256.
    expect(await marks.get(1, 'code-match')).toBe('44');
    expect(await marks.get(1, 'code-match-hash')).toBe('0x2c');
    expect(seen[0]).toBe(45n);
    expect(p.kind).toBe('unexplained');
  });
});

describe('an owner call explains only the change it makes (#4190 Codex r2)', () => {
  const PROXY = '0x4444444444444444444444444444444444444444' as Address;
  const IMPL = '0x5555555555555555555555555555555555555555' as Address;
  it('a Diamond change needs a call to the Diamond', () => {
    expect(ownerCallIsChange({ emitter: DIAMOND }, DIAMOND, DIAMOND.toUpperCase(), '0x1f931c1c')).toBe(true);
    expect(ownerCallIsChange({ emitter: DIAMOND }, DIAMOND, PROXY, '0x')).toBe(false);
  });
  it('a proxy upgrade needs a call to the proxy or the Diamond that names the new implementation', () => {
    const named = `0x3659cfe6000000000000000000000000${IMPL.slice(2)}`;
    expect(ownerCallIsChange({ emitter: PROXY, implementation: IMPL }, DIAMOND, PROXY, named)).toBe(true);
    expect(ownerCallIsChange({ emitter: PROXY, implementation: IMPL }, DIAMOND, DIAMOND, named)).toBe(true);
    // An unrelated ready Timelock call to the Diamond in the same transaction.
    expect(ownerCallIsChange({ emitter: PROXY, implementation: IMPL }, DIAMOND, DIAMOND, '0x12345678')).toBe(false);
    expect(ownerCallIsChange({ emitter: PROXY, implementation: IMPL }, DIAMOND, ASSET, named)).toBe(false);
    expect(ownerCallIsChange({ emitter: PROXY, implementation: IMPL }, DIAMOND, null, named)).toBe(false);
  });
});

describe('the code comparison (#4190)', () => {
  const reader = {
    facetAddress: async () => DIAMOND,
    facetAddresses: async () => [DIAMOND],
    vaultBeacon: async () => '0x0000000000000000000000000000000000000000' as Address,
    beaconImplementation: async () => DIAMOND,
    adapterTemplate: async () => '0x0000000000000000000000000000000000000000' as Address,
    implementationOf: async () => DIAMOND,
    codeHash: async () => `0x${'00'.repeat(32)}` as Hex,
  };
  const anchor = parseAnchor({
    diamond: DIAMOND,
    cutFacet: ASSET,
    vaultTemplate: ASSET,
    adapterTemplate: ASSET,
    proxies: [],
    implementations: [],
    facetsFingerprint: `0x${'01'.repeat(32)}`,
    codeHashes: `0x${'02'.repeat(32)}`,
    codeFingerprint: `0x${'03'.repeat(32)}`,
  });

  it('reports no record without an anchor, or with one for another Diamond', async () => {
    expect((await checkCode(DIAMOND, null, reader)).state).toBe('no-record');
    expect((await checkCode(VAULT, anchor, reader)).state).toBe('no-record');
  });

  it('names the parts that moved', async () => {
    const c = (await checkCode(DIAMOND, anchor, reader)) as Extract<CodeCheck, { state: 'mismatch' }>;
    expect(c.state).toBe('mismatch');
    expect(c.moved.join('; ')).toMatch(/diamondCut facet.*the facet list.*vault template.*adapter template.*the code/);
  });

  it('refuses an anchor with a missing part or unequal proxy lists', () => {
    expect(parseAnchor({ diamond: DIAMOND })).toBeNull();
    expect(parseAnchor({ ...(anchor as object), proxies: [ASSET] })).toBeNull();
  });
});

describe('which vaults are read (#4190)', () => {
  it('sweeps at least 5 and at most 200 a run, a whole pass within 12 hours of runs', () => {
    expect(sweepBudget(0)).toBe(5);
    expect(sweepBudget(7200)).toBe(10);
    expect(sweepBudget(10_000_000)).toBe(200);
  });

  it('asks for more of the sweep when runs come further apart', () => {
    expect(sweepBudget(7200, 4)).toBe(40);
  });

  const at = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}` as Address;
  /** Vaults that moved, as the database gives them. */
  const movedFrom = (rows: { vault: Address; block: number }[]): VaultSource['movedVaults'] => async (_c, after, done, to, limit) =>
    rows.filter((r) => r.block > after && r.block <= to && !(r.block === after + 1 && r.vault <= done)).slice(0, limit);
  /** One run that reads at most `most` vaults. */
  const take = async (marks: ReturnType<typeof memMarks>, source: VaultSource, most = Infinity, nowSec = 1000) => {
    const queue = await openLedgerQueue({ chainId: 1, marks, source, nowSec, sinceLastRunSec: 60 });
    const read: Address[] = [];
    for (let v = queue.next(); v !== null && read.length < most; v = queue.next()) {
      read.push(v);
      queue.done();
    }
    await queue.save(nowSec);
    return { read, queue };
  };

  it('takes the moved vaults and the sweep slice in turn, and moves the marks only over what was read', async () => {
    const all = Array.from({ length: 12 }, (_, i) => at(i));
    const marks = memMarks({ 'ledger-moved-block': '10' });
    const source = vaultSource({ all, latestActivityBlock: async () => 20, movedVaults: movedFrom([{ vault: all[9], block: 15 }, { vault: all[10], block: 15 }, { vault: all[11], block: 17 }]) });
    expect((await take(marks, source, 3)).read).toEqual([all[9], all[0], all[10]]);
    expect(marks.m.get('1|ledger-moved-block')).toBe(`14:${all[10]}`);
    expect(marks.m.get('1|sweep-offset')).toBe('1');
    expect((await take(marks, source)).read).toEqual([all[11], all[1], all[2], all[3], all[4], all[5]]);
    expect(marks.m.get('1|ledger-moved-block')).toBe('20');
    expect(marks.m.get('1|sweep-offset')).toBe('6');
  });

  it('a run cut at its first vault keeps its place', async () => {
    const marks = memMarks({ 'ledger-moved-block': '10', 'sweep-offset': '3' });
    await take(marks, vaultSource({ all: [at(0), at(1), at(2), at(3), at(4)], latestActivityBlock: async () => 20, movedVaults: movedFrom([{ vault: at(7), block: 12 }]) }), 0);
    expect(marks.m.get('1|ledger-moved-block')).toBe('10');
    expect(marks.m.get('1|sweep-offset')).toBe('3');
  });

  it.each([
    ['two a block', (i: number) => Math.floor(i / 2) + 1],
    ['all in one block', () => 7],
  ])('reads at most 100 moved vaults a run, and every one of them once (%s)', async (_name, block) => {
    const rows = Array.from({ length: 250 }, (_, i) => ({ vault: at(i), block: block(i) }));
    const marks = memMarks({ 'ledger-moved-block': '0' });
    const source = vaultSource({ latestActivityBlock: async () => 200, movedVaults: movedFrom(rows) });
    const seen: Address[] = [];
    for (let i = 0; i < 3; i++) {
      const { read } = await take(marks, source);
      expect(read.length).toBeLessThanOrEqual(MOVED_PER_RUN);
      seen.push(...read);
    }
    expect(seen).toEqual(rows.map((r) => r.vault));
    expect(marks.m.get('1|ledger-moved-block')).toBe('200');
  });

  it('says how old the sweep is, and restarts the age when a pass completes', async () => {
    const marks = memMarks({ 'sweep-started': '100' });
    const { queue } = await take(marks, vaultSource({ all: [VAULT] }), Infinity, 500);
    expect(queue.sweepAgeSec).toBe(400);
    expect(marks.m.get('1|sweep-completed')).toBe('500');
  });
});

// ---------------------------------------------------------------- the run

async function twoRuns(chain: ReturnType<typeof fakeChain>, armed = true, marks = memMarks({ 'code-match': '50' }), store = memStore()) {
  const alerts: string[] = [];
  let now = 0;
  const deps = {
    chains: [chain],
    store,
    marks,
   
    settings: settings(),
    armed,
    adopted: adoptedHere,
    holdLease: async () => true,
    alert: async (_c: number | null, _k: string, text: string) => void alerts.push(text),
    nowSec: () => now,
    log: () => {},
  };
  await runAutoPause(deps);
  chain.next();
  now += 60;
  await runAutoPause(deps);
  return { store, alerts };
}

describe('the run (#4190)', () => {
  it('pauses once an unexplained code change is confirmed in a later block, and says when the window ends', async () => {
    const chain = fakeChain({ code: { state: 'mismatch', moved: ['the facet list'], fingerprint: FP } });
    const { alerts, store } = await twoRuns(chain);
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]).toMatch(/^auto-pause s3 - /);
    expect(store.sends).toHaveLength(1);
    expect(alerts.join('\n')).toMatch(/Pauser Safe must put a standing pause in place before then/);
  });

  it('never sends while not armed, or when the platform is already paused, or the key holds more than WATCHER_ROLE', async () => {
    for (const chain of [
      fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP } }),
      fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP }, st: status({ paused: true }) }),
      fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP }, roles: { watcher: true, others: ['PAUSER_ROLE'] } }),
    ]) {
      const { alerts } = await twoRuns(chain, false);
      expect(chain.sent).toEqual([]);
      expect(alerts.join('\n')).toMatch(/Not sent/);
    }
    const paused = fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP }, st: status({ paused: true }) });
    expect((await twoRuns(paused)).alerts.join('\n')).toMatch(/already paused/);
    const wide = fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP }, roles: { watcher: true, others: ['PAUSER_ROLE'] } });
    await twoRuns(wide);
    expect(wide.sent).toEqual([]);
  });

  it('a code change it cannot place alerts and never pauses', async () => {
    const chain = fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP } });
    const { alerts } = await twoRuns(chain, true, memMarks());
    expect(chain.sent).toEqual([]);
    expect(alerts.join('\n')).toMatch(/No pause: The change cannot be placed/);
  });

  it('with no record, signal 3 reports and never pauses', async () => {
    const chain = fakeChain({ code: { state: 'no-record', why: 'no anchor' } });
    const { alerts } = await twoRuns(chain);
    expect(chain.sent).toEqual([]);
    expect(alerts.join('\n')).toMatch(/no record: no anchor/);
  });

  it('a price signal that trips alerts and never pauses (#4498)', async () => {
    const chain = fakeChain({ readings: [obs('price', 100n, true, { figures: 'divergent' })] });
    const store = memStore();
    store.rows.set(`price|${ASSET}`, { since: -10_000, lastSeen: -60, reads: 5, firstBlock: 1n });
    const alerts: string[] = [];
    await runAssetWatch({
      chains: [chain],
      store,
      marks: memMarks({ diamond: DIAMOND }),
      settings: settings(),
      armed: true,
      adopted: adoptedHere,
      holdLease: async () => true,
      alert: async (_c, _k, t) => void alerts.push(t),
      nowSec: () => 0,
      log: () => {},
    });
    expect(chain.sent).toEqual([]);
    expect(alerts.join('\n')).toMatch(/No pause: one asset only; the per-asset pause entry is not on chain yet \(#4498\)/);
  });

  it('keeps the block and fingerprint it last verified', async () => {
    const marks = memMarks();
    await twoRuns(fakeChain(), false, marks);
    expect(marks.m.get('1|code-match')).toBe('101');
    expect(marks.m.get('1|code-match-fp')).toBe(`0x${'ab'.repeat(32)}`);
  });

  it('alerts at once on any ownership move after its first run, and never pauses for it', async () => {
    const move: OwnershipChange = { hash: '0xfeed' as Hex, block: 101n, emitter: DIAMOND, event: 'OwnershipTransferStarted', detail: 'transfer started from a to b' };
    const chain = fakeChain({ owners: [move, { ...move, block: 100n, detail: 'before the first run' }] });
    const { alerts } = await twoRuns(chain);
    const said = alerts.filter((a) => a.startsWith('OWNERSHIP'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/OwnershipTransferStarted .*transfer started from a to b/);
    expect(chain.sent).toEqual([]);
  });

  it('reads ownership moves again when a reorg replaces a block already scanned (#4190 Codex r7)', async () => {
    const move: OwnershipChange = { hash: '0xbeef' as Hex, block: 101n, emitter: DIAMOND, event: 'RoleGranted', detail: 'ADMIN_ROLE granted to d' };
    const chain = fakeChain({ owners: [] });
    chain.next();
    let fork = 'a';
    chain.blockHash = async (b) => `0x${fork}${b}`;
    const marks = memMarks({ 'code-match': '50', 'owner-scan': '100', 'owner-scan-hash': '0xa100' });
    const said: string[] = [];
    const base = { chains: [chain], store: memStore(), marks, settings: settings(), armed: false, adopted: adoptedHere, holdLease: async () => true, nowSec: () => 0, log: () => {} };
    await runAutoPause({ ...base, alert: async (_c, _k, t) => void said.push(t) });
    expect(marks.m.get('1|owner-scan')).toBe('101');
    expect(said.filter((a) => a.startsWith('OWNERSHIP'))).toHaveLength(0);
    // Block 101 is replaced by one carrying a role grant: it is read and posted.
    fork = 'b';
    chain.ownershipChanges = async (from, to) => [move].filter((o) => o.block >= from && o.block <= to);
    await runAutoPause({ ...base, alert: async (_c, _k, t) => void said.push(t) });
    expect(said.filter((a) => a.startsWith('OWNERSHIP'))).toHaveLength(1);
    expect(said.find((a) => a.startsWith('OWNERSHIP'))).toMatch(/ADMIN_ROLE granted to d/);
  });

  it('keeps a notice that was not delivered in the outbox and posts it on a later run', async () => {
    const move: OwnershipChange = { hash: '0xfeed' as Hex, block: 101n, emitter: DIAMOND, event: 'RoleGranted', detail: 'ADMIN_ROLE granted to c' };
    const chain = fakeChain({ owners: [move] });
    chain.next();
    const marks = memMarks({ 'code-match': '50', 'owner-scan': '100' });
    const base = { chains: [chain], store: memStore(), marks, settings: settings(), armed: false, adopted: adoptedHere, holdLease: async () => true, nowSec: () => 0, log: () => {} };
    await runAutoPause({ ...base, alert: async (_c, _k, t) => !t.startsWith('OWNERSHIP') });
    expect(marks.m.get('1|owner-scan')).toBe('101');
    expect(marks.m.get('1|outbox')).toMatch(/ADMIN_ROLE granted to c/);
    const said: string[] = [];
    await runAutoPause({ ...base, alert: async (_c, _k, t) => void said.push(t) });
    expect(said.filter((a) => a.startsWith('OWNERSHIP'))).toHaveLength(1);
    expect(marks.m.get('1|outbox')).toBeUndefined();
  });

  it('says when it read nothing for longer than the gap limit', async () => {
    const marks = memMarks({ 'code-match': '50', 'last-run': String(-MAX_SEEN_GAP_SEC - 1) });
    const { alerts } = await twoRuns(fakeChain(), false, marks);
    expect(alerts.filter((a) => /did not finish a run that reads the code from/.test(a))).toHaveLength(1);
  });

  it('posts the settings once, and again only when they change', async () => {
    const marks = memMarks();
    const alerts: string[] = [];
    const deps = {
      chains: [],
      store: memStore(),
      marks,
      settings: settings(),
      armed: false,
      adopted: adoptedHere,
      holdLease: async () => true,
      alert: async (_c: number | null, _k: string, t: string) => void alerts.push(t),
      nowSec: () => 0,
      log: () => {},
    };
    await runAutoPause(deps);
    await runAutoPause(deps);
    expect(alerts).toHaveLength(1);
    await runAutoPause({ ...deps, settings: { ...settings(), roomFloorBps: 300 } });
    expect(alerts).toHaveLength(2);
    expect(alerts[1]).toMatch(/settings changed/);
  });

  it('a change first read as explained and later found unexplained needs its own later-block confirmation', async () => {
    const chain = fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP } });
    chain.codeChanges = async () => [tx('0xaa', 60n)];
    chain.explainChange = async () => ({ kind: 'explained', how: 'timelock' });
    const marks = memMarks({ 'code-match': '50' });
    const store = memStore();
    await twoRuns(chain, true, marks, store);
    expect(chain.sent).toEqual([]);
    expect([...store.rows.keys()]).toEqual([`code|${DIAMOND.toLowerCase()}:explained`]);
    // A later scan finds a change without the owner's step.
    const BB = `0x${'bb'.repeat(32)}`;
    marks.m.set('1|code-unexplained', `${BB} (DiamondCut on x, block 102): not the owner`);
    const deps = { chains: [chain], store, marks, settings: settings(), armed: true, adopted: adoptedHere, holdLease: async () => true, alert: async () => {}, nowSec: () => 120, log: () => {} };
    chain.next();
    await runAutoPause(deps);
    expect(chain.sent).toEqual([]);
    expect([...store.rows.keys()]).toEqual([`code|${DIAMOND.toLowerCase()}:unexplained:${BB}`]);
    chain.next();
    await runAutoPause({ ...deps, nowSec: () => 180 });
    expect(chain.sent).toHaveLength(1);
  });

  it('writes nothing on a network until the keeper has adopted the configured Diamond', async () => {
    for (const adopted of [null, '0x9999999999999999999999999999999999999999']) {
      const chain = fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP } });
      const marks = memMarks();
      const store = memStore();
      const alerts: { chain: number | null; text: string }[] = [];
      await runAutoPause({ chains: [chain], store, marks, settings: settings(), armed: true, adopted: async () => adopted, holdLease: async () => true, alert: async (c, _k, text) => void alerts.push({ chain: c, text }), nowSec: () => 0, log: () => {} });
      expect([...marks.m.keys()].filter((k) => k.startsWith('1|'))).toEqual([]);
      expect(store.rows.size).toBe(0);
      const said = alerts.find((a) => /NOT watching/.test(a.text));
      expect(said?.chain).toBeNull();
      expect(chain.sent).toEqual([]);
    }
  });

  it('drops rows written for another Diamond before reading', async () => {
    const marks = memMarks({ diamond: '0x9999999999999999999999999999999999999999', 'code-match': '7', 'owner-scan': '5' });
    const store = memStore();
    store.rows.set('price|0xold', { since: 0, lastSeen: 0, reads: 9, firstBlock: 1n });
    await twoRuns(fakeChain(), false, marks, store);
    expect(store.rows.size).toBe(0);
    expect(marks.m.get('1|diamond')).toBe(DIAMOND.toLowerCase());
    expect(marks.m.get('1|owner-scan')).toBe('101');
  });

  it('still says a pause was sent when its audit record cannot be written, and writes it on a later run', async () => {
    const chain = fakeChain({ code: { state: 'mismatch', moved: ['the facet list'], fingerprint: FP } });
    const store = memStore();
    store.failSends = true;
    const marks = memMarks({ 'code-match': '50' });
    const { alerts } = await twoRuns(chain, true, marks, store);
    expect(chain.sent).toHaveLength(1);
    expect(alerts.join('\n')).toMatch(/AUTO-PAUSE SENT.*The audit record could not be written \(.*\); a later run writes it/);
    expect(marks.m.get('1|send-pending')).toBeDefined();
    store.failSends = false;
    await runAutoPause({ chains: [chain], store, marks, settings: settings(), armed: false, adopted: adoptedHere, holdLease: async () => true, alert: async () => {}, nowSec: () => 120, log: () => {} });
    expect(store.sends).toHaveLength(1);
    expect(marks.m.get('1|send-pending')).toBeUndefined();
  });

  it('posts the clearance when the code matches its record again', async () => {
    let code: CodeCheck = { state: 'mismatch', moved: ['x'], fingerprint: FP };
    const chain = fakeChain();
    chain.checkCode = async () => code;
    const store = memStore();
    const { alerts } = await twoRuns(chain, false, memMarks({ 'code-match': '50' }), store);
    expect(store.rows.size).toBe(1);
    code = { state: 'match', fingerprint: FP };
    const said: string[] = [];
    chain.next();
    await runAutoPause({ chains: [chain], store, marks: memMarks({ 'code-match': '50' }), settings: settings(), armed: false, adopted: adoptedHere, holdLease: async () => true, alert: async (_c, _k, t) => void said.push(t), nowSec: () => 120, log: () => {} });
    expect(store.rows.size).toBe(0);
    expect(said.filter((t) => /code for .*:unexplained has cleared/.test(t))).toHaveLength(1);
    expect(alerts.length).toBeGreaterThan(0);
  });

  it('counts a code change only when both providers asked to confirm it read the same code', async () => {
    const chain = fakeChain({ code: { state: 'mismatch', moved: ['x'], fingerprint: FP } });
    const same = { state: 'mismatch' as const, moved: ['x'], fingerprint: FP };
    chain.confirmCode = async () => [same, { state: 'mismatch', moved: ['y'], fingerprint: `0x${'ef'.repeat(32)}` as Hex }];
    const store = memStore();
    const { alerts } = await twoRuns(chain, true, memMarks({ 'code-match': '50' }), store);
    expect(chain.sent).toEqual([]);
    expect(store.rows.size).toBe(0);
    expect(alerts.join('\n')).toMatch(/asked to confirm it reads different code \(y\); not counted until two providers read the same code/);
    // One of the two still reading the recorded code is a disagreement too.
    chain.confirmCode = async () => [{ state: 'match', fingerprint: FP }, same];
    expect((await twoRuns(chain, true, memMarks({ 'code-match': '50' }))).alerts.join('\n')).toMatch(/reads match; not counted/);
    chain.confirmCode = async () => {
      throw new Error('no answer');
    };
    await twoRuns(chain, true, memMarks({ 'code-match': '50' }));
    expect(chain.sent).toEqual([]);
    chain.confirmCode = async () => [same, same];
    await twoRuns(chain, true, memMarks({ 'code-match': '50' }));
    expect(chain.sent).toHaveLength(1);
  });
});

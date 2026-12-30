/**
 * #3237 — the governance queue reader proves every call it reports against
 * the id the timelock stores, and says so when it cannot.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { decodeFunctionResult, encodeFunctionData, encodeFunctionResult, getAbiItem, getAddress, keccak256, toHex, type Abi, type Address, type Hex } from 'viem';
import { DIAMOND_ABI_VIEM, VaipakamTimelockABI } from '@vaipakam/contracts/abis';
import {
  CALL_SALT_EVENT,
  CALL_SCHEDULED_EVENT,
  describeGovernanceCall,
  englishSummary,
  FEATURE_SWITCHES,
  firstBlockAtOrAfter,
  hashOperation,
  hashOperationBatch,
  readGovernanceQueue,
  roleName,
  type GovernanceCall,
} from './governanceQueue';

const timelockAbi = VaipakamTimelockABI as Abi;
const TIMELOCK = '0x00000000000000000000000000000000000071c0' as Address;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Address;
const ZERO32 = `0x${'0'.repeat(64)}` as Hex;
const GENESIS = 1_800_000_000n;
const BLOCK_TIME = 2n;
const HEAD = 100_000n;
const MIN_DELAY = 172_800n; // 48h = 86_400 blocks at 2s
const FLOOR = 172_800n;

const tsOf = (n: bigint) => GENESIS + n * BLOCK_TIME;

interface Scheduled {
  id: Hex;
  index: bigint;
  call: GovernanceCall;
  predecessor: Hex;
  delay: bigint;
  block: bigint;
  tx: Hex;
  logIndex: number;
}
interface Salt {
  id: Hex;
  salt: Hex;
  block: bigint;
  tx: Hex;
}

interface Pending {
  id: Hex;
  eta: bigint;
  ready: boolean;
  void_?: boolean;
  predecessor?: Hex;
  lapsesAt?: bigint;
}

function fakeChain(opts: { pending: Pending[]; scheduled: Scheduled[]; salts?: Salt[]; minDelay?: bigint; done?: Hex[]; standard?: { current: bigint; floor: bigint }; failRead?: string }) {
  const calls = { getLogs: 0, getBlock: 0, ranges: [] as [bigint, bigint][] };
  const answer = (args: { functionName: string; args?: readonly unknown[] }): unknown => {
    if (opts.failRead === args.functionName) throw new Error(`read ${args.functionName} failed`);
    if (args.functionName === 'getPendingProposalsCount') return BigInt(opts.pending.length);
    if (args.functionName === 'getMinDelay') return opts.minDelay ?? MIN_DELAY;
    if (args.functionName === 'MIN_DELAY_FLOOR') return FLOOR;
    // The standard wait (#3828); by default equal to the restart wait, so
    // the one-wait cases below search exactly as before.
    if (args.functionName === 'standardDelay') return (opts.standard ?? { current: opts.minDelay ?? MIN_DELAY }).current;
    if (args.functionName === 'STANDARD_DELAY_FLOOR') return opts.standard?.floor ?? FLOOR;
    if (args.functionName === 'isOperationDone') return (opts.done ?? []).includes((args.args as [Hex])[0]);
    if (args.functionName === 'getPendingProposals') {
      const [offset, limit] = args.args as [number, number];
      return opts.pending.slice(offset, offset + limit).map((p) => ({ void_: false, predecessor: ZERO32, lapsesAt: p.eta + LIFETIME, ...p }));
    }
    throw new Error(`unexpected read ${args.functionName}`);
  };
  const client = {
    async getBlock(args: { blockNumber?: bigint; blockTag?: string }) {
      calls.getBlock++;
      const n = args.blockNumber ?? HEAD;
      return { number: n, timestamp: tsOf(n) };
    },
    // The chain answers in the compiled contract's encoding and the reader
    // decodes with the ABI it was given, so a second copy of a row shape
    // fails here as it would on a chain.
    async readContract(args: { abi: Abi; functionName: string; args?: readonly unknown[] }) {
      const result = answer(args);
      return decodeFunctionResult({ abi: args.abi, functionName: args.functionName, data: encodeFunctionResult({ abi: timelockAbi, functionName: args.functionName, result }) });
    },
    async getLogs(args: { event: { name: string }; args: { id: Hex }; fromBlock: bigint; toBlock: bigint }) {
      calls.getLogs++;
      if (args.toBlock - args.fromBlock + 1n > 2000n) throw new Error('range too wide');
      calls.ranges.push([args.fromBlock, args.toBlock]);
      const inRange = (b: bigint) => b >= args.fromBlock && b <= args.toBlock;
      if (args.event.name === 'CallScheduled') {
        return opts.scheduled
          .filter((s) => s.id === args.args.id && inRange(s.block))
          .map((s) => ({
            args: { id: s.id, index: s.index, target: s.call.target, value: s.call.value, data: s.call.data, predecessor: s.predecessor, delay: s.delay },
            blockNumber: s.block,
            transactionHash: s.tx,
            logIndex: s.logIndex,
          }));
      }
      return (opts.salts ?? [])
        .filter((s) => s.id === args.args.id && inRange(s.block))
        .map((s) => ({ args: { id: s.id, salt: s.salt }, blockNumber: s.block, transactionHash: s.tx, logIndex: 0 }));
    },
  };
  return { client: client as never, calls };
}

/** `OPERATION_LIFETIME`: how long an operation may run after its wait. */
const LIFETIME = 14n * 86_400n;

const pauseCall: GovernanceCall = { target: DIAMOND, value: 0n, data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'pause' }) };
const tx = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;

describe('the schedule events', () => {
  it('match the committed VaipakamTimelock ABI', () => {
    for (const ev of [CALL_SCHEDULED_EVENT, CALL_SALT_EVENT]) {
      const theirs = getAbiItem({ abi: VaipakamTimelockABI as Abi, name: ev.name }) as unknown as { inputs: unknown[] };
      expect(JSON.stringify(ev.inputs.map((i) => [i.name, i.type, (i as { indexed?: boolean }).indexed === true]))).toBe(
        JSON.stringify((theirs.inputs as { name: string; type: string; indexed: boolean }[]).map((i) => [i.name, i.type, i.indexed])),
      );
    }
  });
});

describe('firstBlockAtOrAfter', () => {
  it('finds the exact block on regular and irregular block times', async () => {
    const irregular = (n: bigint) => 1_000n + n * 3n + (n % 7n === 0n ? 0n : 1n);
    for (const time of [tsOf, irregular]) {
      const client = { getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ timestamp: time(blockNumber) }) };
      for (const target of [5n, 12_345n, 99_998n]) {
        const ts = time(target);
        const got = await firstBlockAtOrAfter(client as never, ts, 0n, HEAD);
        expect(time(got)).toBeGreaterThanOrEqual(ts);
        if (got > 0n) expect(time(got - 1n)).toBeLessThan(ts);
      }
    }
  });
});

describe('readGovernanceQueue', () => {
  it('proves a single call scheduled with the minimum delay from one window', async () => {
    const block = 10_000n;
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const eta = tsOf(block) + MIN_DELAY;
    const { client, calls } = fakeChain({
      pending: [{ id, eta, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: MIN_DELAY, block, tx: tx(1), logIndex: 3 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n });
    expect(q.block.number).toBe(HEAD);
    expect(q.minDelay).toBe(MIN_DELAY);
    expect(q.operations).toHaveLength(1);
    const d = q.operations[0].details;
    expect(d.kind).toBe('proved');
    if (d.kind === 'proved') {
      expect(d.form).toBe('single');
      expect(d.calls).toEqual([pauseCall]);
      expect(d.scheduledBlock).toBe(block);
    }
    expect(calls.getLogs).toBe(2); // one window: the schedule and salt reads
  });

  it('proves a batch with a salt', async () => {
    const block = 20_000n;
    const salt = `0x${'ab'.repeat(32)}` as Hex;
    const second: GovernanceCall = { target: DIAMOND, value: 0n, data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'unpause' }) };
    const id = hashOperationBatch([pauseCall, second], ZERO32, salt);
    const { client } = fakeChain({
      pending: [{ id, eta: tsOf(block) + MIN_DELAY, ready: true }],
      scheduled: [
        { id, index: 1n, call: second, predecessor: ZERO32, delay: MIN_DELAY, block, tx: tx(2), logIndex: 5 },
        { id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: MIN_DELAY, block, tx: tx(2), logIndex: 4 },
      ],
      salts: [{ id, salt, block, tx: tx(2) }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n });
    const d = q.operations[0].details;
    expect(d.kind === 'proved' && d.form).toBe('batch');
    expect(d.kind === 'proved' && d.calls).toEqual([pauseCall, second]);
    expect(q.operations[0].ready).toBe(true);
  });

  it('walks back to an operation scheduled with a longer delay', async () => {
    const block = 3_000n;
    const delay = MIN_DELAY + 3_600n * 2n; // 7_200 s = 3_600 blocks further back
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client } = fakeChain({
      pending: [{ id, eta: tsOf(block) + delay, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay, block, tx: tx(3), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n });
    expect(q.operations[0].details.kind).toBe('proved');
  });

  it('finds an operation queued before the minimum delay was raised', async () => {
    const block = 60_000n;
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client } = fakeChain({
      minDelay: FLOOR + 86_400n, // raised from 48h to 72h after it was queued
      pending: [{ id, eta: tsOf(block) + FLOOR, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: FLOOR, block, tx: tx(6), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 1 });
    expect(q.operations[0].details.kind === 'proved' && q.operations[0].details.scheduledBlock).toBe(block);
  });

  // The two waits (#3828): every change but a restart waits the standard
  // delay, so its schedule block sits a week before its eta, not 48h.
  const WEEK = 604_800n;
  const TWO_WAITS = { current: WEEK, floor: WEEK };

  it('proves a change scheduled with the standard delay from one window', async () => {
    const block = 40_000n;
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client, calls } = fakeChain({
      standard: TWO_WAITS,
      pending: [{ id, eta: tsOf(block) + WEEK, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: WEEK, block, tx: tx(7), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 1 });
    expect(q.standardDelay).toBe(WEEK);
    expect(q.operations[0].details.kind === 'proved' && q.operations[0].details.scheduledBlock).toBe(block);
    expect(calls.getLogs).toBe(2); // the standard candidate's window, first try
  });

  it('finds a change queued before the standard delay was raised', async () => {
    const block = 30_000n;
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client } = fakeChain({
      standard: { current: WEEK + 86_400n, floor: WEEK },
      pending: [{ id, eta: tsOf(block) + WEEK, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: WEEK, block, tx: tx(8), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 1 });
    expect(q.operations[0].details.kind === 'proved' && q.operations[0].details.scheduledBlock).toBe(block);
  });

  it('walks back from the standard floor to a change scheduled longer than a week', async () => {
    const block = 20_000n;
    const delay = WEEK + 3_600n * 2n; // 3_600 blocks before the week candidate
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client } = fakeChain({
      standard: TWO_WAITS,
      pending: [{ id, eta: tsOf(block) + delay, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay, block, tx: tx(9), logIndex: 0 }],
    });
    // Three windows per wait: the restart floor's walk alone (48h back from
    // the eta) never reaches a block a week and two hours back.
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 3 });
    expect(q.operations[0].details.kind === 'proved' && q.operations[0].details.scheduledBlock).toBe(block);
  });

  it('still proves a restart scheduled with the restart delay on a two-wait timelock', async () => {
    const block = 50_000n;
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client } = fakeChain({
      standard: TWO_WAITS,
      pending: [{ id, eta: tsOf(block) + MIN_DELAY, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: MIN_DELAY, block, tx: tx(10), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 1 });
    expect(q.operations[0].details.kind === 'proved' && q.operations[0].details.scheduledBlock).toBe(block);
  });

  it('fails the read, never guessing a wait, when a standard-wait read fails', async () => {
    for (const name of ['standardDelay', 'STANDARD_DELAY_FLOOR']) {
      const { client } = fakeChain({ pending: [], scheduled: [], standard: TWO_WAITS, failRead: name });
      await expect(readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n })).rejects.toThrow(name);
    }
  });

  it('does not take a cancelled earlier scheduling of the same calls for the live one', async () => {
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const old = 5_000n; // scheduled with 48h, then cancelled
    const live = 1_000n; // the same calls rescheduled... with a far longer delay
    const liveDelay = FLOOR + 2n * (old - live) * BLOCK_TIME;
    const eta = tsOf(live) + liveDelay;
    const { client } = fakeChain({
      pending: [{ id, eta, ready: false }],
      scheduled: [
        { id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: FLOOR, block: old, tx: tx(7), logIndex: 0 },
        { id, index: 0n, call: pauseCall, predecessor: ZERO32, delay: liveDelay, block: live, tx: tx(8), logIndex: 0 },
      ],
    });
    // A stale hint at the cancelled scheduling.
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, hints: new Map([[id, old]]), maxWindowsPerOperation: 40 });
    const d = q.operations[0].details;
    expect(d.kind === 'proved' && d.scheduledTx).toBe(tx(8));
    expect(d.kind === 'proved' && d.delay).toBe(liveDelay);
  });

  it('reads whether a predecessor has run, since the timelock waits for it', async () => {
    const before = `0x${'11'.repeat(32)}` as Hex;
    const after = `0x${'22'.repeat(32)}` as Hex;
    const ops = [before, after].map((pred, i) => {
      const block = 10_000n + BigInt(i) * 5_000n;
      const id = hashOperation(pauseCall, pred, ZERO32);
      return { id, block, pred };
    });
    const { client } = fakeChain({
      done: [before],
      pending: ops.map((o) => ({ id: o.id, eta: tsOf(o.block) + MIN_DELAY, ready: o.pred === before, predecessor: o.pred })),
      scheduled: ops.map((o, i) => ({ id: o.id, index: 0n, call: pauseCall, predecessor: o.pred, delay: MIN_DELAY, block: o.block, tx: tx(20 + i), logIndex: 0 })),
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n });
    expect(q.operations.map((o) => o.details.kind)).toEqual(['proved', 'proved']);
    expect(q.operations.map((o) => [o.predecessor, o.predecessorDone, o.ready])).toEqual([
      [before, true, true],
      [after, false, false],
    ]);
  });

  it('reads two waiting changes, one void, and still says so when their calls are unknown', async () => {
    const live = `0x${'33'.repeat(32)}` as Hex;
    const dead = `0x${'44'.repeat(32)}` as Hex;
    const { client } = fakeChain({
      pending: [
        { id: live, eta: tsOf(60_000n) + MIN_DELAY, ready: false, predecessor: dead },
        { id: dead, eta: tsOf(50_000n) + MIN_DELAY, ready: false, void_: true },
      ],
      scheduled: [],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 1 });
    expect(q.operations.map(({ details, ...row }) => ({ ...row, details: details.kind }))).toEqual([
      { id: dead, eta: tsOf(50_000n) + MIN_DELAY, lapsesAt: tsOf(50_000n) + MIN_DELAY + LIFETIME, lapsed: false, ready: false, isVoid: true, predecessor: null, predecessorDone: null, details: 'unknown' },
      { id: live, eta: tsOf(60_000n) + MIN_DELAY, lapsesAt: tsOf(60_000n) + MIN_DELAY + LIFETIME, lapsed: false, ready: false, isVoid: false, predecessor: dead, predecessorDone: false, details: 'unknown' },
    ]);
  });

  it('refuses logs that do not hash to the stored id', async () => {
    const block = 10_000n;
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const forged: GovernanceCall = { ...pauseCall, data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'unpause' }) };
    const { client } = fakeChain({
      pending: [{ id, eta: tsOf(block) + MIN_DELAY, ready: false }],
      scheduled: [{ id, index: 0n, call: forged, predecessor: ZERO32, delay: MIN_DELAY, block, tx: tx(4), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 2 });
    const d = q.operations[0].details;
    expect(d.kind === 'unknown' && d.reason).toBe('unproved');
  });

  it('lists an operation it cannot find, with what it searched', async () => {
    const id = `0x${'cd'.repeat(32)}` as Hex;
    const { client } = fakeChain({ pending: [{ id, eta: tsOf(50_000n) + MIN_DELAY, ready: false }], scheduled: [] });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 3 });
    expect(q.operations).toHaveLength(1);
    const d = q.operations[0].details;
    expect(d.kind === 'unknown' && d.reason).toBe('not-found');
    expect(d.kind === 'unknown' && d.searched.length).toBe(3);
  });

  it('uses a hint first and still proves it', async () => {
    const block = 1_000n;
    const delay = MIN_DELAY + 1_000_000n; // far outside the walk-back
    const id = hashOperation(pauseCall, ZERO32, ZERO32);
    const { client, calls } = fakeChain({
      pending: [{ id, eta: tsOf(block) + delay, ready: false }],
      scheduled: [{ id, index: 0n, call: pauseCall, predecessor: ZERO32, delay, block, tx: tx(5), logIndex: 0 }],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, hints: new Map([[id, block]]) });
    expect(q.operations[0].details.kind).toBe('proved');
    expect(calls.getLogs).toBe(2);
  });

  it('orders the queue soonest first and reads past one page', async () => {
    const ids = Array.from({ length: 3 }, (_, i) => `0x${(i + 1).toString(16).padStart(64, '0')}` as Hex);
    const { client } = fakeChain({
      pending: [
        { id: ids[0], eta: 900n, ready: false },
        { id: ids[1], eta: 100n, ready: false },
        { id: ids[2], eta: 500n, ready: false },
      ],
      scheduled: [],
    });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, pageSize: 2, maxWindowsPerOperation: 1 });
    expect(q.operations.map((o) => o.eta)).toEqual([100n, 500n, 900n]);
  });

  it('marks an operation past its last moment as lapsed, read at the queue block', async () => {
    const now = tsOf(HEAD);
    const row = (n: number, lapsesAt: bigint) => ({ id: tx(n), eta: 100n + BigInt(n), ready: false, lapsesAt });
    const { client } = fakeChain({ pending: [row(1, now - 1n), row(2, now)], scheduled: [] });
    const q = await readGovernanceQueue(client, TIMELOCK, { timelockAbi, maxLogRange: 2000, fromBlock: 0n, maxWindowsPerOperation: 1 });
    expect(q.operations.map((o) => o.lapsed)).toEqual([true, false]);
  });
});

describe('describeGovernanceCall', () => {
  const targets = [
    { key: 'diamond', address: DIAMOND, abi: DIAMOND_ABI_VIEM },
    { key: 'timelock', address: TIMELOCK, abi: VaipakamTimelockABI as Abi },
  ];

  it('names every role the contracts declare', () => {
    const src = new URL('../../../contracts/src/', import.meta.url);
    const declared = new Set<string>();
    for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
      if (!f.endsWith('.sol')) continue;
      for (const m of readFileSync(new URL(f, src), 'utf8').matchAll(/keccak256\("([A-Z_]+_ROLE)"\)/g)) declared.add(m[1]!);
    }
    // The scan found the contracts' roles at all.
    expect(declared.has('PAUSER_ROLE')).toBe(true);
    expect([...declared].filter((name) => roleName(keccak256(toHex(name))) !== name)).toEqual([]);
  });

  it('names a protocol role and the account', () => {
    const account = '0x00000000000000000000000000000000000000aa' as Address;
    const PAUSER = keccak256(toHex('PAUSER_ROLE'));
    expect(roleName(PAUSER)).toBe('PAUSER_ROLE');
    const d = describeGovernanceCall(
      { target: DIAMOND, value: 0n, data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName: 'grantRole', args: [PAUSER, account] }) },
      targets,
    );
    expect(d.action).toEqual({ kind: 'role', change: 'grant', role: 'PAUSER_ROLE', account: getAddress(account) });
    expect(englishSummary(d)).toBe(`Grants PAUSER_ROLE to ${getAddress(account)} on the diamond.`);
  });

  it('names the one pause a tied unpause lifts, and says when one is not tied', () => {
    const asset = getAddress('0x00000000000000000000000000000000000000aa');
    const say = (functionName: string, args: unknown[]) =>
      englishSummary(describeGovernanceCall({ target: DIAMOND, value: 0n, data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName, args } as never) }, targets));
    expect(say('unpause', [])).toBe('Unpauses the diamond, whichever pause is in force when it runs.');
    expect(say('unpauseIfPauseEpoch', [3n])).toBe('Unpauses the diamond, only while pause number 3 is the one in force.');
    expect(say('unpauseAsset', [asset, `0x${'11'.repeat(32)}`])).toBe(`Unpauses the asset ${asset} on the diamond, whichever pause is in force when it runs.`);
    expect(say('unpauseAssetIfPauseCount', [asset, 2n, `0x${'11'.repeat(32)}`])).toBe(`Unpauses the asset ${asset} on the diamond, only while pause number 2 is the one in force.`);
  });

  it('says in words which stopped feature a restart starts', () => {
    const venue = getAddress('0x00000000000000000000000000000000000000aa');
    const none = '0x0000000000000000000000000000000000000000';
    const say = (functionName: string, args: unknown[]) =>
      englishSummary(describeGovernanceCall({ target: DIAMOND, value: 0n, data: encodeFunctionData({ abi: DIAMOND_ABI_VIEM, functionName, args } as never) }, targets));
    expect(say('restartFeature', [0, none, 3n])).toBe('Starts the keepers acting for users again on the diamond, only while stop number 3 is the latest one.');
    expect(say('restartFeature', [1, venue, 1n])).toBe(`Starts the sale venue ${venue} again on the diamond, only while stop number 1 is the latest one.`);
    expect(say('restartFeature', [200, none, 1n])).toContain('Calls restartFeature(feature=200');
    expect(say('reopenNetworkIfClosingCount', [2n])).toBe('Reopens the network on the diamond for new business, only while closing number 2 is the latest one.');
  });

  it("lists the contract's feature switches in the contract's order", () => {
    const src = readFileSync(new URL('../../../contracts/src/libraries/LibVaipakam.sol', import.meta.url), 'utf8');
    const members = /enum FeatureSwitch \{([^}]*)\}/.exec(src)![1]!.split(',').map((m) => m.trim());
    expect(FEATURE_SWITCHES.map((f) => f.replace(/-/g, ''))).toEqual(members.map((m) => m.toLowerCase()));
  });

  it('counts a diamond cut', () => {
    const facet = '0x00000000000000000000000000000000000000fa' as Address;
    const data = encodeFunctionData({
      abi: DIAMOND_ABI_VIEM,
      functionName: 'diamondCut',
      args: [
        [
          { facetAddress: facet, action: 0, functionSelectors: ['0x11111111', '0x22222222'] },
          { facetAddress: facet, action: 1, functionSelectors: ['0x33333333'] },
        ],
        '0x0000000000000000000000000000000000000000',
        '0x',
      ],
    });
    const d = describeGovernanceCall({ target: DIAMOND, value: 0n, data }, targets);
    expect(d.action).toMatchObject({ kind: 'diamond-cut', add: 2, replace: 1, remove: 0, facets: 2 });
  });

  it('decodes the timelock calling itself', () => {
    const data = encodeFunctionData({ abi: VaipakamTimelockABI as Abi, functionName: 'updateDelay', args: [259_200n] });
    const d = describeGovernanceCall({ target: TIMELOCK, value: 0n, data }, targets);
    expect(d.action).toEqual({ kind: 'delay', wait: 'restart', newDelay: 259_200n });
    expect(englishSummary(d)).toBe(
      "Sets the timelock's short wait, for lifting a pause then in force, starting a stopped feature again and an approved urgent fix only, to 259200 seconds.",
    );
  });

  it('tells the standard wait from the short one', () => {
    const data = encodeFunctionData({ abi: VaipakamTimelockABI as Abi, functionName: 'updateStandardDelay', args: [864_000n] });
    const d = describeGovernanceCall({ target: TIMELOCK, value: 0n, data }, targets);
    expect(d.action).toEqual({ kind: 'delay', wait: 'standard', newDelay: 864_000n });
    expect(englishSummary(d)).toBe(
      "Sets the timelock's standard wait, for every change that may not use the short one, to 864000 seconds.",
    );
  });

  it('states a native amount on every call that sends one', () => {
    const d = describeGovernanceCall({ ...pauseCall, value: 10n ** 18n }, targets);
    expect(englishSummary(d)).toBe("Pauses the diamond. Sends 1000000000000000000 wei of the chain's native token from the timelock.");
    const t = describeGovernanceCall({ target: DIAMOND, value: 5n, data: '0x' }, targets);
    expect(t.action).toEqual({ kind: 'transfer' });
    expect(englishSummary(t)).toBe("Transfers to the diamond with no call. Sends 5 wei of the chain's native token from the timelock.");
  });

  it('says when a call cannot be decoded, never guessing', () => {
    const stranger = '0x00000000000000000000000000000000000000ee' as Address;
    const d = describeGovernanceCall({ target: stranger, value: 5n, data: pauseCall.data }, targets);
    expect(d.targetKey).toBeNull();
    expect(d.functionName).toBeNull();
    expect(d.action).toEqual({ kind: 'undecoded' });
    expect(englishSummary(d)).toContain('could not be decoded');
    const junk = describeGovernanceCall({ target: DIAMOND, value: 0n, data: '0xdeadbeef' }, targets);
    expect(junk.action).toEqual({ kind: 'undecoded' });
  });
});

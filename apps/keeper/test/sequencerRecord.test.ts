/**
 * #4003, #4455 — the sequencer record pass: the keeper's backing for the
 * platform's outage record, run against a fake Diamond, guard and record that
 * apply the record's own rule (a failed read opens an episode when none is
 * open, the first good read after closes it on whichever feed, and a round
 * newer than the last one taken in is taken in).
 */
import { describe, expect, it } from 'vitest';
import {
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeEventTopics,
  type Abi,
  type Address,
  type PublicClient,
} from 'viem';
import { SequencerOutageRecordABI } from '@vaipakam/contracts/abis';
import {
  ABI,
  FINDING,
  LAG_ALERT_SEC,
  REFRESH_SEC,
  alertsOf,
  describeReport,
  episodeOpen,
  recordAction,
  recordDue,
  recordOnce,
  type SequencerRecordDeps,
} from '../src/sequencerRecord';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 421614;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const GUARD: Address = '0x00000000000000000000000000000000000000a1';
const RECORD: Address = '0x00000000000000000000000000000000000000b1';
const FEED: Address = '0x00000000000000000000000000000000000000f1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const NOW = 1_800_000_000n;

class Fake {
  feed: Address = FEED;
  readable = true;
  /** The feed's newest round. */
  round = 5n;
  now = NOW;
  held = { roundId: 5n, observedTo: NOW - 60n, failedAt: 0n, recoveredAt: 0n };
  refuses = false;
  sendFails = false;
  logs: unknown[] = [];
  sent = 0;

  private find(): [number, boolean] {
    const open = this.held.failedAt !== 0n && this.held.recoveredAt === 0n;
    if (this.feed === ZERO) return [FINDING.NoFeed, open];
    if (!this.readable) return [FINDING.Unreadable, !open];
    return [FINDING.Up, open || this.round !== this.held.roundId];
  }

  /** The record's rule, applied on a landed send. */
  private apply(): void {
    const [finding] = this.find();
    const open = this.held.failedAt !== 0n && this.held.recoveredAt === 0n;
    const h = { ...this.held };
    if (finding === FINDING.Unreadable) {
      if (!open) [h.failedAt, h.recoveredAt] = [this.now, 0n];
    } else {
      if (open) h.recoveredAt = this.now;
      if (finding === FINDING.Up) [h.roundId, h.observedTo] = [this.round, this.now];
    }
    this.held = h;
  }

  readContract = async ({ address, functionName }: { address: Address; functionName: string }): Promise<unknown> => {
    if (address === DIAMOND && functionName === 'getPriceGuard') return GUARD;
    if (address === GUARD && functionName === 'SEQUENCER_RECORD') return RECORD;
    if (address === GUARD && functionName === 'sequencerFeed') return this.feed;
    if (address !== RECORD) throw new Error(`unexpected read ${functionName} from ${address}`);
    if (this.refuses) throw new ContractFunctionRevertedError({ abi: ABI, data: '0x', functionName });
    if (functionName === 'state') return this.held;
    if (functionName === 'record') return this.find();
    throw new Error(`unexpected read ${functionName}`);
  };

  simulateContract = async ({ address, functionName }: { address: Address; functionName: string }) => {
    if (address !== RECORD || functionName !== 'record') throw new Error(`unexpected call ${functionName}`);
    return { result: this.find() };
  };

  getChainId = async () => CHAIN;
  getBlock = async () => ({ number: 121n, timestamp: this.now });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({
    transactionHash: hash,
    status: this.sendFails ? 'reverted' : 'success',
    logs: this.logs,
    blockNumber: 121n,
  });

  deps(): SequencerRecordDeps {
    const client = this as unknown as PublicClient;
    return {
      client,
      sendDeadline: Number.POSITIVE_INFINITY,
      context: () =>
        ({
          client,
          diamond: DIAMOND,
          chainId: CHAIN,
          notAfterMs: Number.POSITIVE_INFINITY,
          wallet: {
            account: { address: KEEPER },
            writeContract: async ({ address }: { address: Address }) => {
              if (address !== RECORD) throw new Error(`send to unexpected ${address}`);
              this.sent += 1;
              if (!this.sendFails) this.apply();
              return `0x${'1'.repeat(64)}`;
            },
          },
        }) as unknown as KeeperContext,
    };
  }
}

const keys = (r: Parameters<typeof alertsOf>[0]): string[] => alertsOf(r).send.map((a) => a.key);

describe('sequencerRecord rules', () => {
  it('opens on a failure with none open, closes on any other answer with one open', () => {
    expect(recordAction(FINDING.Unreadable, false)).toBe('open');
    expect(recordAction(FINDING.Unreadable, true)).toBe('none');
    expect(recordAction(FINDING.Up, true)).toBe('close');
    expect(recordAction(FINDING.Down, true)).toBe('close');
    expect(recordAction(FINDING.NoFeed, true)).toBe('close');
    expect(recordAction(FINDING.Up, false)).toBe('none');
  });

  it('an episode is open from its first failure to its first good read', () => {
    expect(episodeOpen({ failedAt: 0n, recoveredAt: 0n })).toBe(false);
    expect(episodeOpen({ failedAt: 5n, recoveredAt: 0n })).toBe(true);
    expect(episodeOpen({ failedAt: 5n, recoveredAt: 9n })).toBe(false);
  });

  it('is due when something is new, or a readable feed is unconfirmed for the refresh time', () => {
    const at = NOW - BigInt(REFRESH_SEC);
    expect(recordDue(FINDING.Up, true, NOW, NOW)).toBe(true);
    expect(recordDue(FINDING.Up, false, at + 1n, NOW)).toBe(false);
    expect(recordDue(FINDING.Up, false, at, NOW)).toBe(true);
    expect(recordDue(FINDING.Unreadable, false, at, NOW)).toBe(false);
    expect(recordDue(FINDING.NoFeed, false, 0n, NOW)).toBe(false);
  });
});

describe('sequencerRecord run', () => {
  it('sends nothing while the feed is quiet and freshly confirmed', async () => {
    const f = new Fake();
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.finding).toBe(FINDING.Up);
    expect(r.sent).toBe(false);
    expect(f.sent).toBe(0);
    expect(keys(r)).toEqual([]);
    expect(alertsOf(r).clear).toEqual([`outageRecordBehind:${CHAIN}`]);
  });

  it('takes in a new round, however late the feed published it', async () => {
    const f = new Fake();
    f.round = 7n;
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.landed).toBe(true);
    expect(r.action).toBe('none');
    expect(f.held.roundId).toBe(7n);
    expect(r.lagSec).toBe(0n);
  });

  it('confirms a quiet feed once per refresh time', async () => {
    const f = new Fake();
    f.now = f.held.observedTo + BigInt(REFRESH_SEC);
    await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toBe(1);
    await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(f.sent).toBe(1);
  });

  it('records the first failure once, alerts, then closes on the first good read of another feed', async () => {
    const f = new Fake();
    f.readable = false;
    const r1 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r1.action).toBe('open');
    expect(r1.landed).toBe(true);
    expect(r1.openSince).toBe(NOW);
    expect(keys(r1)).toEqual([`sequencerUnreadable:${CHAIN}`]);

    f.now += 60n;
    const r2 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r2.sent).toBe(false);
    expect(r2.openSince).toBe(NOW);
    expect(alertsOf(r2).send[0].text).toContain('cannot be read since');

    f.readable = true;
    f.feed = '0x00000000000000000000000000000000000000f2';
    const r3 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r3.action).toBe('close');
    expect(r3.landed).toBe(true);
    expect(f.sent).toBe(2);
    expect(f.held.recoveredAt).toBe(NOW + 60n);
    expect(alertsOf(r3).clear).toContain(`sequencerUnreadable:${CHAIN}`);
    expect(keys(r3)).toEqual([`sequencerRecovered:${CHAIN}`]);
    expect(describeReport(r3)).toContain('episode=close sent=landed');
  });

  it('closes an open episode when the guard has no feed any more, then skips', async () => {
    const f = new Fake();
    f.feed = ZERO;
    f.held = { ...f.held, failedAt: NOW - 500n };
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.action).toBe('close');
    expect(r.landed).toBe(true);
    const r2 = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r2.skipped).toMatch(/reports no sequencer state/);
    expect(f.sent).toBe(1);
  });

  it('names time a landed record could not read back', async () => {
    const f = new Fake();
    f.round = 9n;
    f.logs = [
      {
        address: RECORD,
        topics: encodeEventTopics({ abi: SequencerOutageRecordABI as Abi, eventName: 'OutageUnreadRecorded' }),
        data: encodeAbiParameters(
          [{ type: 'uint64' }, { type: 'uint64' }, { type: 'uint64' }, { type: 'address' }],
          [NOW - 900n, NOW - 700n, NOW - 100n, FEED],
        ),
      },
    ];
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.gaps).toEqual([{ from: NOW - 900n, lo: NOW - 700n, oldestRead: NOW - 100n, feed: FEED }]);
    const a = alertsOf(r).send[0];
    expect(a.key).toBe(`outageRecordUnread:${CHAIN}:${NOW - 900n}:${NOW - 100n}`);
    expect(a.text).toContain('200s before that were left out by the cap');
  });

  it('tells ops when its records stop landing, one second past the limit', async () => {
    for (const [late, told] of [[0n, false], [1n, true]] as const) {
      const f = new Fake();
      f.sendFails = true;
      f.now = f.held.observedTo + BigInt(LAG_ALERT_SEC) + late;
      const r = await recordOnce(CHAIN, DIAMOND, f.deps());
      expect(r.sent).toBe(true);
      expect(r.landed).toBe(false);
      expect(keys(r)).toEqual(told ? [`outageRecordBehind:${CHAIN}`] : []);
    }
  });

  it('skips a record that refuses its reads, and sends nothing', async () => {
    const f = new Fake();
    f.refuses = true;
    const r = await recordOnce(CHAIN, DIAMOND, f.deps());
    expect(r.skipped).toMatch(/refuses its reads/);
    expect(f.sent).toBe(0);
    expect(alertsOf(r)).toEqual({ send: [], clear: [] });
  });
});

/**
 * #4230 — the pause record pass: the comparison of the record of manual
 * pauses with the platform's pause log, and the `note()` it sends, run against
 * a fake platform and record that apply their own rules.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, ContractFunctionExecutionError, type Abi, type Address, type PublicClient } from 'viem';
import {
  BLIND_ALERT_MS,
  LATE_NOTE_ALLOWANCE,
  LOOK_INTERVAL_MS,
  OPEN_END,
  RECORD_ABI,
  RETRY_INTERVAL_MS,
  alertText,
  compare,
  compareOnce,
  describeReport,
  paceAfter,
  tell,
  tellHeld,
  withheld,
  type PauseRecordReport,
  type PauseRecordDeps,
  type PauseSnapshot,
} from '../src/pauseRecord';
import type { Env } from '../src/env';
import type { KeeperContext } from '../src/keeper';
import { armHeldFence } from './helpers/epochFence';
import { createKeeperD1 } from './helpers/schemas';

const CHAIN = 84532;
const a = (n: string): Address => `0x${n.padStart(40, '0')}` as Address;
const [DIAMOND, BEACON, CODE, LIMIT, RECORD, OTHER, REGISTRY, KEEPER] = ['c1', 'b1', 'c0de', '11', 'aa', 'bb', 'cc', 'ee'].map(a) as [
  Address, Address, Address, Address, Address, Address, Address, Address,
];
const ZERO = a('0');
const DAY = 86_400n;
const NOW = 1_800_000_000n;
const START = NOW - 2n * DAY;
const OPENS = START + 8n * DAY;

/** An earlier pause, over a week before. */
const EARLIER = { start: NOW - 20n * DAY, end: NOW - 19n * DAY };

/** A platform paused by hand two days ago, and a record that says so. */
const paused = (over: Partial<PauseSnapshot> = {}): PauseSnapshot => ({
  diamond: DIAMOND,
  record: RECORD,
  vaultRecord: RECORD,
  notified: RECORD,
  now: NOW,
  platform: DIAMOND,
  recorded: { opensAt: OPENS, number: 2n, since: START, total: 0n },
  toRecord: { opensAt: OPENS, number: 2n },
  toAnyone: { opensAt: OPENS, number: 2n },
  intervals: 2n,
  log: [EARLIER, { start: START, end: OPEN_END }],
  pausedSeconds: 3n * DAY,
  ...over,
});
/** The same platform with no pause in force. */
const running = (over: Partial<PauseSnapshot> = {}): PauseSnapshot =>
  paused({
    recorded: { opensAt: 0n, number: 0n, since: 0n, total: DAY },
    toRecord: { opensAt: 0n, number: 0n },
    toAnyone: { opensAt: 0n, number: 0n },
    log: [EARLIER, { start: START, end: START + DAY }],
    pausedSeconds: 2n * DAY,
    ...over,
  });
const kinds = (s: PauseSnapshot) => compare(s).map((f) => f.kind);

describe('compare', () => {
  it('finds nothing while the two agree, paused or not', () => {
    expect(kinds(paused())).toEqual([]);
    expect(kinds(running())).toEqual([]);
  });

  it('a record that missed the pause, its end, or a newer pause is behind', () => {
    expect(kinds(paused({ recorded: { opensAt: 0n, number: 0n, since: 0n, total: 0n } }))).toEqual(['behind']);
    expect(kinds(running({ recorded: { opensAt: OPENS, number: 2n, since: START, total: 0n } }))).toEqual(['behind']);
    expect(kinds(paused({ recorded: { opensAt: OPENS, number: 1n, since: START, total: 0n } }))).toEqual(['behind']);
  });

  it('a pause the log does not have in force is told, noted or not', () => {
    const closed = { start: START, end: START + DAY };
    expect(kinds(paused({ log: [closed] }))).toEqual(['notInLog']);
    expect(kinds(paused({ log: [], intervals: 0n }))).toEqual(['heldNotInLog', 'notInLog']);
    expect(kinds(paused({ log: [closed], recorded: { opensAt: 0n, number: 0n, since: 0n, total: 0n } }))).toEqual(['behind', 'notInLog']);
  });

  it('an opening time no escape period explains is told', () => {
    for (const opensAt of [START + 7n * DAY - 1n, START + 10n * DAY + 1n]) {
      const said = { opensAt, number: 2n };
      expect(kinds(paused({ recorded: { ...said, since: START, total: 0n }, toRecord: said, toAnyone: said }))).toEqual(['heldNotInLog', 'notInLog']);
    }
    for (const opensAt of [START + 7n * DAY, START + 10n * DAY]) {
      const said = { opensAt, number: 2n };
      expect(kinds(paused({ recorded: { ...said, since: START, total: 0n }, toRecord: said, toAnyone: said }))).toEqual([]);
    }
  });

  it('a pause recorded before the log has it beginning is told; one recorded late is not', () => {
    expect(kinds(paused({ recorded: { opensAt: OPENS, number: 2n, since: START - 1n, total: 0n } }))).toEqual(['heldNotInLog']);
    expect(kinds(paused({ recorded: { opensAt: OPENS, number: 2n, since: START + DAY, total: 0n } }))).toEqual([]);
  });

  it('judges the pause the record holds, whatever the platform answers now', () => {
    // It ended, and nobody noted the end: the log still has it.
    const missedEnd = { opensAt: OPENS, number: 2n, since: START, total: 0n };
    expect(kinds(running({ recorded: missedEnd }))).toEqual(['behind']);
    // Later intervals don't hide it.
    const later = { start: NOW - 3600n, end: NOW - 1800n };
    expect(kinds(running({ recorded: missedEnd, log: [EARLIER, { start: START, end: START + DAY }, later], intervals: 3n }))).toEqual(['behind']);
    // A pause no interval fits: by its opening time, or by when it was seen.
    const never = running({ log: [EARLIER], intervals: 1n, recorded: missedEnd });
    expect(kinds(never)).toEqual(['behind', 'heldNotInLog']);
    expect(compare(never)[1]!.text).toContain('the record holds');
    expect(kinds(running({ recorded: { ...missedEnd, since: START + DAY + 1n } }))).toEqual(['behind', 'heldNotInLog']);
    // Both the record's pause and the platform's are off: each is its own finding.
    expect(kinds(paused({ log: [EARLIER], intervals: 1n }))).toEqual(['heldNotInLog', 'notInLog']);
  });

  it('a pause in force that the platform keeps from the record is told, but not before launch', () => {
    const open = { start: START, end: OPEN_END };
    expect(kinds(running({ log: [open] }))).toEqual(['hidden']);
    expect(kinds(running({ log: [open], intervals: 1n, recorded: { opensAt: 0n, number: 0n, since: 0n, total: 0n } }))).toEqual([]);
  });

  it('two answers to one question are told, and so is a refusal', () => {
    expect(kinds(paused({ toAnyone: { opensAt: 0n, number: 0n } }))).toEqual(['answers']);
    expect(kinds(paused({ toAnyone: { refused: 'Nope' } }))).toEqual(['answers']);
    // Nothing is concluded from the answer the record did not get.
    expect(kinds(paused({ toRecord: { refused: 'Nope' } }))).toEqual(['answers']);
    // No pause has no number, as the record stores it.
    expect(kinds(running({ toRecord: { opensAt: 0n, number: 5n }, toAnyone: { opensAt: 0n, number: 5n } }))).toEqual([]);
  });

  it('a record of another platform, or one the platform does not notify, is told', () => {
    expect(kinds(running({ platform: OTHER }))).toEqual(['platform']);
    expect(kinds(running({ notified: OTHER }))).toEqual(['pointer']);
    expect(compare(running({ notified: ZERO }))[0]?.text).toContain('notifies none');
    // No vault reads one yet: the registry's is compared, and that is no difference.
    expect(kinds(running({ vaultRecord: null }))).toEqual([]);
  });

  it('more recorded time than the log has is told, past what late notes explain', () => {
    const most = 2n * DAY + 2n * LATE_NOTE_ALLOWANCE;
    expect(kinds(running({ recorded: { opensAt: 0n, number: 0n, since: 0n, total: most } }))).toEqual([]);
    expect(kinds(running({ recorded: { opensAt: 0n, number: 0n, since: 0n, total: most + 1n } }))).toEqual(['excess']);
    // A pause still recorded counts as it runs.
    expect(kinds(paused({ pausedSeconds: DAY, recorded: { opensAt: OPENS, number: 2n, since: START, total: 0n } }))).toEqual(['excess']);
  });
});

describe('withheld', () => {
  const empty = { opensAt: 0n, number: 0n, since: 0n, total: 0n };
  const why = (s: PauseSnapshot) => withheld(s, compare(s));

  it('a pause is noted only while nothing in the look speaks against it', () => {
    expect(why(paused({ recorded: empty }))).toBeNull();
    expect(why(paused({ recorded: empty, log: [EARLIER] }))).toContain('notInLog');
    expect(why(paused({ recorded: empty, toAnyone: { opensAt: 0n, number: 0n } }))).toContain('answers');
    expect(why(paused({ recorded: empty, platform: OTHER }))).toContain('platform');
    // A false pause on record says nothing about the one in force now.
    const stale = { opensAt: OPENS - 5n * DAY, number: 1n, since: START - 5n * DAY, total: 0n };
    expect(kinds(paused({ recorded: stale }))).toEqual(['behind', 'heldNotInLog', 'excess']);
    expect(why(paused({ recorded: stale }))).toBeNull();
    expect(why(paused({ recorded: stale, log: [EARLIER] }))).toContain('notInLog');
    // The registry's pointer says nothing about the pause.
    expect(why(paused({ recorded: empty, notified: OTHER }))).toBeNull();
  });

  it('no pause is always noted', () => {
    const held = { opensAt: OPENS, number: 2n, since: START, total: 0n };
    expect(why(running({ recorded: held, log: [EARLIER], platform: OTHER, toAnyone: { refused: 'Nope' } }))).toBeNull();
  });
});

class Fake {
  chain = CHAIN;
  limit: Address | null = LIMIT;
  pointer: Address = RECORD;
  /** What the platform answers, by caller. */
  live: (caller?: Address) => [bigint, bigint] = () => [OPENS, 2n];
  recorded: [bigint, bigint, bigint, bigint] = [OPENS, 2n, START, 0n];
  log = [{ start: NOW - 9n * DAY, end: NOW - 8n * DAY }, { start: START, end: OPEN_END }];
  down = new Set<string>();
  refuses = new Set<string>();
  blocks = new Set<unknown>();
  sent: Address[] = [];
  /** What was told before a note, and how many notes had been sent by then. */
  told: { kind: string; sentBefore: number }[] = [];
  tellHeld: PauseRecordDeps['tellHeld'] = async (_, x) => void this.told.push({ kind: x.kind, sentBefore: this.sent.length });

  private answer(address: Address, fn: string, args: readonly unknown[] = [], account?: Address): unknown {
    if (this.down.has(fn)) throw new Error('socket hang up');
    if (this.refuses.has(fn)) {
      throw new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi: RECORD_ABI, data: '0x', functionName: fn }), {
        abi: RECORD_ABI, contractAddress: address, functionName: fn,
      });
    }
    switch (`${address}.${fn}`) {
      case `${DIAMOND}.getVaultBeacon`: return BEACON;
      case `${DIAMOND}.getProtocolRegistry`: return REGISTRY;
      case `${DIAMOND}.getPauseIntervals`: {
        const [from, count] = args as [bigint, bigint];
        return [this.log.slice(Number(from), Number(from + count)), BigInt(this.log.length)];
      }
      case `${DIAMOND}.pausedSecondsAt`: return 3n * DAY;
      case `${DIAMOND}.escapePause`: return this.live(account);
      case `${BEACON}.implementation`: return CODE;
      case `${REGISTRY}.pointer`: return this.pointer;
      case `${CODE}.LIMIT`:
        if (this.limit === null) { this.refuses.add('LIMIT'); return this.answer(address, fn, args, account); }
        return this.limit;
      case `${LIMIT}.PAUSES`: return RECORD;
      case `${RECORD}.recorded`: return this.recorded;
      case `${RECORD}.PLATFORM`: return DIAMOND;
      default: throw new Error(`unexpected read ${address}.${fn}`);
    }
  }

  multicall = async ({ contracts, blockNumber }: { contracts: { address: Address; functionName: string; args?: unknown[] }[]; blockNumber: bigint }) => {
    this.blocks.add(blockNumber);
    return contracts.map((c) => {
      try {
        return { status: 'success', result: this.answer(c.address, c.functionName, c.args) };
      } catch (error) {
        return { status: 'failure', error };
      }
    });
  };
  readContract = async (c: { address: Address; functionName: string; args?: unknown[]; account?: Address; blockNumber?: bigint }) => {
    this.blocks.add(c.blockNumber);
    return this.answer(c.address, c.functionName, c.args, c.account);
  };
  simulateContract = async ({ address, functionName }: { address: Address; functionName: string }) => {
    if (address !== RECORD || functionName !== 'note') throw new Error(`unexpected call ${functionName}`);
    if (this.refuses.has('note')) this.answer(address, 'note');
    return { result: undefined };
  };
  getChainId = async () => this.chain;
  getBlock = async () => ({ number: 121n, timestamp: NOW });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: [], blockNumber: 122n });

  deps(armed = true): PauseRecordDeps {
    const client = this as unknown as PublicClient;
    return {
      client,
      sendDeadline: Number.POSITIVE_INFINITY,
      tellHeld: (r, x) => this.tellHeld(r, x),
      context: () =>
        armed
          ? ({
              client, diamond: DIAMOND, chainId: CHAIN, notAfterMs: Number.POSITIVE_INFINITY,
              wallet: {
                account: { address: KEEPER },
                writeContract: async ({ address, abi, value }: { address: Address; abi: Abi; value?: bigint }) => {
                  expect(abi).toBe(RECORD_ABI);
                  expect(value ?? 0n).toBe(0n);
                  this.sent.push(address);
                  const [opensAt, number] = this.live(RECORD);
                  this.recorded = [opensAt, number, NOW, 0n];
                  return `0x${'1'.repeat(64)}`;
                },
              },
            } as unknown as KeeperContext)
          : null,
    };
  }
}

describe('pauseRecord run', () => {
  it('reads everything at one block, and sends nothing while the two agree', async () => {
    const f = new Fake();
    const r = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(r.findings).toEqual([]);
    expect(r.missed).toBeUndefined();
    expect([...f.blocks]).toEqual([121n]);
    expect(f.sent).toEqual([]);
    expect(describeReport(r)).toContain('in-step');
  });

  it('brings a record that is behind into step, and says so in the alert', async () => {
    const f = new Fake();
    f.recorded = [0n, 0n, 0n, 0n];
    const r = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(r.findings.map((x) => x.kind)).toEqual(['behind']);
    expect(f.sent).toEqual([RECORD]);
    expect(alertText(r, r.findings[0]!)).toContain('The keeper has brought it into step.');
    expect((await compareOnce(CHAIN, DIAMOND, f.deps())).findings).toEqual([]);
    expect(f.sent).toHaveLength(1);
  });

  it('still tells of a record that is behind when it cannot send, or note() is refused', async () => {
    const f = new Fake();
    f.recorded = [0n, 0n, 0n, 0n];
    const unarmed = await compareOnce(CHAIN, DIAMOND, f.deps(false));
    expect(unarmed.findings.map((x) => x.kind)).toEqual(['behind']);
    expect(unarmed.note).toContain('not brought it into step yet');
    f.refuses.add('note');
    const refused = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(refused.findings.map((x) => x.kind)).toEqual(['behind']);
    expect(refused.note).not.toContain('has brought it into step');
    expect(f.sent).toEqual([]);
  });

  it('does not note a pause the log does not have, and says so', async () => {
    const f = new Fake();
    f.recorded = [0n, 0n, 0n, 0n];
    f.log = [{ start: NOW - 9n * DAY, end: NOW - 8n * DAY }];
    const r = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(r.findings.map((x) => x.kind)).toEqual(['behind', 'notInLog']);
    expect(f.sent).toEqual([]);
    expect(alertText(r, r.findings[0]!)).toContain('did not send note(): the platform reports a pause, and this look also found notInLog');
  });

  it('notes that a false pause has ended', async () => {
    const f = new Fake();
    f.live = () => [0n, 0n];
    f.log = [{ start: NOW - 9n * DAY, end: NOW - 8n * DAY }];
    const r = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(r.findings.map((x) => x.kind)).toEqual(['behind', 'heldNotInLog']);
    expect(f.sent).toEqual([RECORD]);
    expect(f.told).toEqual([{ kind: 'heldNotInLog', sentBefore: 0 }]);
  });

  it("compares with the answer the record gets, asked in the record's own name", async () => {
    const f = new Fake();
    f.live = (caller) => (caller === RECORD ? [OPENS, 2n] : [0n, 0n]);
    const r = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(r.findings.map((x) => x.kind)).toEqual(['answers']);
  });

  it('a failed read concludes nothing: the look is missed, never read as no pause', async () => {
    for (const fn of ['getPauseIntervals', 'LIMIT', 'PAUSES', 'pointer', 'recorded', 'PLATFORM', 'escapePause', 'pausedSecondsAt']) {
      const f = new Fake();
      f.recorded = [0n, 0n, 0n, 0n];
      f.down.add(fn);
      const r = await compareOnce(CHAIN, DIAMOND, f.deps());
      expect(r.missed, fn).toBeDefined();
      expect(r.findings, fn).toEqual([]);
      expect(f.sent, fn).toEqual([]);
    }
    const wrong = new Fake();
    wrong.chain = 1;
    expect((await compareOnce(CHAIN, DIAMOND, wrong.deps())).missed).toContain('serves chain 1');
  });

  it('a record that refuses its own read is a missed look, not a network without one', async () => {
    const f = new Fake();
    f.refuses.add('recorded');
    const r = await compareOnce(CHAIN, DIAMOND, f.deps());
    expect(r.absent).toBeUndefined();
    expect(r.missed).toContain('recorded is refused');
  });

  it("vault code without a record: the registry's is compared; with neither there is nothing to do", async () => {
    const f = new Fake();
    f.limit = null;
    expect((await compareOnce(CHAIN, DIAMOND, f.deps())).snapshot?.vaultRecord).toBeNull();
    const none = new Fake();
    none.limit = null;
    none.pointer = ZERO;
    const r = await compareOnce(CHAIN, DIAMOND, none.deps());
    expect(r.absent).toContain('neither');
    expect(describeReport(r)).toContain('nothing to compare');
  });
});

describe('paceAfter', () => {
  it('waits an hour after a finished look, and tries again soon after a missed one', () => {
    expect(paceAfter(undefined, false, 1_000)).toEqual({ next: 1_000 + LOOK_INTERVAL_MS, blindSince: null });
    const first = paceAfter(undefined, true, 1_000);
    expect(first).toEqual({ next: 1_000 + RETRY_INTERVAL_MS, blindSince: 1_000 });
    expect(paceAfter(first, true, 1_000 + BLIND_ALERT_MS).blindSince).toBe(1_000);
    expect(paceAfter(first, false, 9_000).blindSince).toBeNull();
  });
});

describe('tell', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('tells too much recorded time again only once it has grown, and at most once a day', async () => {
    vi.useFakeTimers({ now: Number(NOW) * 1000 });
    armHeldFence([{ id: CHAIN, diamond: DIAMOND }]);
    const posts: string[] = [];
    vi.stubGlobal('fetch', async (_: unknown, init: { body: string }) => {
      posts.push(init.body);
      return new Response('{"ok":true}', { status: 200 });
    });
    const env = { KEEPER_DB: createKeeperD1().d1, TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: '1' } as unknown as Env;
    const look = (total: bigint): Promise<void> => {
      const snapshot = running({ recorded: { opensAt: 0n, number: 0n, since: 0n, total } });
      return tell(env, { chainId: CHAIN, snapshot, findings: compare(snapshot), note: null, refused: new Map(), unread: new Map() } satisfies PauseRecordReport);
    };
    const later = (days: number): void => void vi.setSystemTime(Date.now() + days * 86_400_000);
    await look(9n * DAY);
    expect(posts).toHaveLength(1);
    await look(10n * DAY); // grown within the day
    expect(posts).toHaveLength(1);
    later(1);
    await look(9n * DAY); // the same amount
    expect(posts).toHaveLength(1);
    await look(10n * DAY);
    expect(posts).toHaveLength(2);
    later(30);
    await look(10n * DAY);
    expect(posts).toHaveLength(2);
    await look(0n); // gone, so the next is new
    await look(9n * DAY);
    expect(posts).toHaveLength(3);
  });

  /** An ops chat, up or down, and looks that tell as the pass does. */
  const chat = () => {
    vi.useFakeTimers({ now: Number(NOW) * 1000 });
    armHeldFence([{ id: CHAIN, diamond: DIAMOND }]);
    const c = { up: true, posts: [] as string[] };
    vi.stubGlobal('fetch', async (_: unknown, init: { body: string }) => {
      if (!c.up) return new Response('', { status: 502 });
      c.posts.push(JSON.parse(init.body).text);
      return new Response('{"ok":true}', { status: 200 });
    });
    const db = createKeeperD1();
    const env = { KEEPER_DB: db.d1, TG_OPS_BOT_TOKEN: 't', TG_OPS_CHAT_ID: '1' } as unknown as Env;
    const standing = async (): Promise<string[]> =>
      (await db.d1.prepare(`SELECT alert_key FROM keeper_ops_alert ORDER BY alert_key`).all<{ alert_key: string }>()).results.map((r) => r.alert_key);
    const look = async (f: Fake): Promise<PauseRecordReport> => {
      f.tellHeld = (r, x) => tellHeld(env, r, x);
      const r = await compareOnce(CHAIN, DIAMOND, f.deps());
      await tell(env, r);
      vi.setSystemTime(Date.now() + LOOK_INTERVAL_MS);
      return r;
    };
    return { c, look, standing };
  };
  /** A false pause on record while a real one is in force. */
  const falseOnRecord = (): Fake => {
    const f = new Fake();
    f.recorded = [START - DAY, 1n, START - 5n * DAY, 0n];
    return f;
  };
  const held = `pauseRecord:heldNotInLog:${CHAIN}:1-${START - DAY}-${START - 5n * DAY}`;

  it('a false pause on record: told, the real one noted, and the alert still standing after the next look', async () => {
    const { c, look, standing } = chat();
    const f = falseOnRecord();
    await look(f);
    expect(f.sent).toEqual([RECORD]);
    expect(c.posts[0]).toContain('the record holds pause 1');
    expect(c.posts[0]).toContain('replaces this pause on the record');
    expect(await standing()).toContain(held);
    expect((await look(f)).findings).toEqual([]);
    expect(await standing()).toEqual([held]);
  });

  it('that alert is tried again when the chat was down, although the note has replaced the pause', async () => {
    const { c, look, standing } = chat();
    const f = falseOnRecord();
    c.up = false;
    await look(f);
    expect(f.sent).toEqual([RECORD]);
    expect(await standing()).toEqual([]);
    c.up = true;
    await look(f);
    expect(c.posts).toHaveLength(1);
    expect(c.posts[0]).toContain('replaces this pause on the record');
    await look(f);
    expect(c.posts).toHaveLength(1);
    expect(await standing()).toEqual([held]);
  });

  it('a false pause on record and a false one reported: told, and not noted', async () => {
    const { look, standing } = chat();
    const f = falseOnRecord();
    f.log = [{ start: NOW - 9n * DAY, end: NOW - 8n * DAY }];
    await look(f);
    expect(f.sent).toEqual([]);
    expect(await standing()).toContain(held);
  });
});

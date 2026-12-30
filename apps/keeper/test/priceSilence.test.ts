/**
 * #3640 — the price silence pass: notes, confirmations and last-sale starts,
 * run against a fake guard and Diamond that apply the steps' own rules.
 */
import { describe, expect, it } from 'vitest';
import {
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type Abi,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { ABI, BUDGETS, LOANS_PER_RUN, NOTE_EVERY_RUNS, alertsOf, confirmDue, describeReport, silenceOnce, type SilenceDeps, type SilenceLoan } from '../src/priceSilence';
import { namedRefusal, readPriceWait, waitOf, type SilenceRecord } from '../src/lastSale';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const GUARD: Address = '0x00000000000000000000000000000000000000a1';
const WETH: Address = '0x00000000000000000000000000000000000000e1';
const USDC: Address = '0x00000000000000000000000000000000000000e2';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const SOURCE: Address = '0x00000000000000000000000000000000000000f1';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const DAY = 86_400n;
const HASH: Hex = `0x${'77'.repeat(32)}`;
const TIME = 1_800_000_000n;

const NO_RECORD: SilenceRecord = { recordedAt: 0n, confirmedAt: 0n, countedFor: 0n, waitFor: 0, saleFor: 0, source: ZERO, ended: false, halvings: 0 };
const record = (over: Partial<SilenceRecord> = {}): SilenceRecord => ({
  ...NO_RECORD,
  recordedAt: TIME - 10n * DAY,
  countedFor: 10n * DAY,
  waitFor: 30 * 86_400,
  saleFor: 3 * 86_400,
  source: SOURCE,
  halvings: 7,
  ...over,
});

const errorData = (errorName: string, args: readonly unknown[] = []): Hex => encodeErrorResult({ abi: DIAMOND_ABI_VIEM as Abi, errorName, args } as never);
const guardRefusal = (errorName: string, args: readonly unknown[]) =>
  new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'noteSilence' });

type Look = 'priced' | 'dated' | 'undated' | 'down';
interface FakeLoan extends SilenceLoan {
  waits: boolean;
  refusal: Hex;
  rec: SilenceRecord;
}

function eventLog(address: Address, eventName: string, args: Record<string, unknown>) {
  const item = ABI.find((e): e is AbiEvent => e.type === 'event' && e.name === eventName)!;
  const plain = item.inputs.filter((i) => !i.indexed);
  return {
    address,
    topics: encodeEventTopics({ abi: ABI, eventName, args } as never),
    data: encodeAbiParameters(plain, plain.map((i) => args[i.name!]) as never),
  };
}

class Fake {
  looks = new Map<Address, Look>([
    [WETH, 'priced'],
    [USDC, 'priced'],
  ]);
  records = new Map<Address, SilenceRecord>();
  loans: FakeLoan[] = [];
  batches = 0;
  loanQueries = 0;
  sent: string[] = [];

  /** The guard's answer to a note. `own`: sent straight by a plain account. */
  private note(asset: Address, own: boolean): void {
    const look = this.looks.get(asset);
    if (look === 'down') throw guardRefusal('SequencerDown', []);
    if (look === 'dated' || (look === 'undated' && own) || (look === 'priced' && this.records.has(asset))) return;
    throw look === 'undated' ? guardRefusal('SilenceNeedsOwnCall', [asset]) : guardRefusal('NoSilence', [asset]);
  }

  private answer(address: Address, functionName: string, args: readonly unknown[], own: boolean): unknown {
    if (address === GUARD) {
      if (functionName === 'priceVersion') return [3n, 4n];
      expect(args.slice(1)).toEqual([3n, 4n]);
      const asset = args[0] as Address;
      if (functionName === 'silenceRecord') return this.records.get(asset) ?? NO_RECORD;
      if (functionName === 'noteSilence') return this.note(asset, own);
      if (functionName === 'confirmSilence') return undefined;
    } else if (address === DIAMOND) {
      if (functionName === 'getPriceGuard') return GUARD;
      const loan = this.loans.find((l) => l.loanId === args[0])!;
      if (functionName === 'waitsForPrice') return loan.waits;
      if (functionName === 'lastSaleStart') return { refusal: loan.refusal, asset: WETH, rec: loan.rec, owed: 0n, slowFrom: 0n, halvings: 0 };
      if (functionName === 'startLastSale') return undefined;
    }
    throw new Error(`unexpected ${functionName} on ${address}`);
  }

  readContract = async (c: { address: Address; functionName: string; args?: readonly unknown[] }) => this.answer(c.address, c.functionName, c.args ?? [], false);
  multicall = async ({ contracts }: { contracts: { address: Address; functionName: string; args: readonly unknown[] }[] }) => {
    this.batches += 1;
    return contracts.map((c) => {
      try {
        return { status: 'success', result: this.answer(c.address, c.functionName, c.args, false) };
      } catch (error) {
        return { status: 'failure', error };
      }
    });
  };
  simulateContract = async (c: { address: Address; functionName: string; args: readonly unknown[] }) => ({ result: this.answer(c.address, c.functionName, c.args, true) });
  getChainId = async () => CHAIN;
  getBlock = async () => ({ number: 121n, timestamp: TIME });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async () => ({ status: 'success', logs: [], blockNumber: 121n, transactionHash: HASH });

  run(visit = 0, assets: Address[] = [WETH, USDC]) {
    const client = this as unknown as PublicClient;
    const deps: SilenceDeps = {
      client,
      readClient: client,
      sendDeadline: Number.POSITIVE_INFINITY,
      visit,
      assets: async () => assets,
      loans: async (silent) => {
        this.loanQueries += 1;
        return this.loans.filter((l) => l.assets.some((a) => silent.includes(a)));
      },
      context: () =>
        ({
          client,
          diamond: DIAMOND,
          chainId: CHAIN,
          notAfterMs: Number.POSITIVE_INFINITY,
          wallet: {
            account: { address: KEEPER },
            writeContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
              this.sent.push(`${functionName}:${String(args[0])}`);
              return HASH;
            },
          },
        }) as unknown as KeeperContext,
    };
    return silenceOnce(CHAIN, DIAMOND, deps);
  }
}

const loan = (id: number, over: Partial<FakeLoan> = {}): FakeLoan => ({
  loanId: BigInt(id),
  assets: [WETH],
  waits: true,
  refusal: errorData('LastResortNotOpen', [BigInt(id)]),
  rec: NO_RECORD,
  ...over,
});

describe('the notes', () => {
  it('reads one batch and asks for no loan while every asset has its price', async () => {
    const f = new Fake();
    const r = await f.run();
    expect(f.batches).toBe(1);
    expect(f.loanQueries).toBe(0);
    expect(f.sent).toEqual([]);
    expect(r.unread.size).toBe(0);
  });

  it('notes a silence the guard can date, whether or not a loan waits', async () => {
    const f = new Fake();
    f.looks.set(WETH, 'dated');
    const r = await f.run();
    expect(f.sent).toEqual([`noteSilence:${WETH}`]);
    expect(r.noted).toEqual([WETH]);
  });

  it('notes a silence without a date only for an asset a loan waits on', async () => {
    const f = new Fake();
    f.looks.set(WETH, 'undated');
    f.loans = [loan(1, { waits: false })];
    const idle = await f.run();
    expect(f.sent).toEqual([]);
    expect(idle.left).toEqual([WETH]);
    f.loans = [loan(1)];
    await f.run();
    expect(f.sent).toEqual([`noteSilence:${WETH}`]);
  });

  it('sights a record that stands again, and ends one whose price is back', async () => {
    const f = new Fake();
    f.records.set(WETH, record()).set(USDC, record());
    f.looks.set(WETH, 'undated');
    await f.run();
    expect(f.sent.sort()).toEqual([`noteSilence:${WETH}`, `noteSilence:${USDC}`].sort());
  });

  it('notes on every sixth run only', async () => {
    const f = new Fake();
    f.looks.set(WETH, 'dated');
    for (let v = 1; v < NOTE_EVERY_RUNS; v += 1) await f.run(v);
    expect(f.sent).toEqual([]);
    await f.run(NOTE_EVERY_RUNS);
    expect(f.sent).toHaveLength(1);
  });

  it('names an asset the guard could not look at, and sends nothing for it', async () => {
    const f = new Fake();
    f.looks.set(WETH, 'down');
    const r = await f.run();
    expect(f.sent).toEqual([]);
    expect(r.unread.get(`note:${WETH}`)).toContain('SequencerDown');
  });

  it('takes every silent asset in turn when there are more than one run may send', async () => {
    const f = new Fake();
    const many = Array.from({ length: BUDGETS.note + 2 }, (_, i) => `0x${(0xb00 + i).toString(16).padStart(40, '0')}` as Address);
    for (const a of many) f.looks.set(a, 'dated');
    const first = await f.run(0, many);
    expect(first.noted).toHaveLength(BUDGETS.note);
    expect(first.deferred).toHaveLength(2);
    await f.run(NOTE_EVERY_RUNS, many);
    expect(new Set(f.sent).size).toBe(many.length);
  });
});

describe('the confirmation and the start', () => {
  it('confirms a record once its whole wait has counted, on any run', async () => {
    const f = new Fake();
    f.records.set(WETH, record({ countedFor: 30n * DAY }));
    f.records.set(USDC, record({ countedFor: 30n * DAY - 1n }));
    const r = await f.run(1);
    expect(f.sent).toEqual([`confirmSilence:${WETH}`]);
    expect(r.confirmed).toEqual([WETH]);
    expect(confirmDue(record({ countedFor: 40n * DAY, confirmedAt: TIME }))).toBe(false);
    expect(confirmDue(NO_RECORD)).toBe(false);
  });

  it('starts the last sale of each loan the chain would let start, and no other', async () => {
    const f = new Fake();
    const ended = record({ confirmedAt: TIME, countedFor: 31n * DAY, ended: true });
    f.records.set(WETH, ended);
    f.loans = [
      loan(1, { refusal: '0x', rec: ended }),
      loan(2, { refusal: errorData('LastSaleRunning', [2n, TIME]), rec: ended }),
      loan(3, { refusal: errorData('NotDefaultedYet'), rec: ended }),
      loan(4, { refusal: errorData('LastSaleOver', [4n]), rec: ended }),
    ];
    const r = await f.run(1);
    expect(f.sent).toEqual(['startLastSale:1']);
    expect(r.started).toEqual(['1']);
    expect(describeReport(r)).toContain('started=1');
  });

  it('reads at most its share of loans a run and comes round to all of them', async () => {
    const f = new Fake();
    const ended = record({ confirmedAt: TIME, ended: true });
    f.records.set(WETH, ended);
    const last = LOANS_PER_RUN + 5;
    f.loans = Array.from({ length: last }, (_, i) => loan(i + 1, { refusal: i + 1 === last ? '0x' : errorData('NotDefaultedYet') }));
    const first = await f.run(NOTE_EVERY_RUNS * f.loans.length);
    expect(first.loans).toEqual({ held: last, read: LOANS_PER_RUN });
    expect(f.sent.filter((s) => s.startsWith('start'))).toEqual([]);
    await f.run(NOTE_EVERY_RUNS * f.loans.length + 1);
    await f.run(NOTE_EVERY_RUNS * f.loans.length + 2);
    expect(f.sent).toContain(`startLastSale:${last}`);
  });
});

describe('what the operators are told', () => {
  it('asks for a new source when a silence is recorded, and says when a sale starts', () => {
    const logs = [
      eventLog(GUARD, 'SilenceRecorded', { asset: WETH, source: SOURCE, waitFor: 30 * 86_400, saleFor: 3 * 86_400, halvings: 7 }),
      eventLog(GUARD, 'SilenceSeen', { asset: WETH, source: SOURCE }),
      eventLog(GUARD, 'SilenceCleared', { asset: USDC, source: ZERO, recordedAt: TIME }),
      eventLog(DIAMOND, 'LastSaleStarted', {
        loanId: 9n, silentAsset: WETH, source: SOURCE, recordedAt: TIME, saleFor: 3 * 86_400, startPrice: 1n, slowFrom: 1n, halvings: 7, lotAssets: [WETH], lots: [1n], payAsset: USDC, owed: 1n,
      }),
      // Another contract's log says nothing.
      eventLog(KEEPER, 'SilenceRecorded', { asset: USDC, source: SOURCE, waitFor: 1, saleFor: 1, halvings: 7 }),
    ];
    const out = alertsOf(CHAIN, GUARD, DIAMOND, { logs, transactionHash: HASH } as never);
    expect(out.map((a) => a.group)).toEqual(['recorded', 'cleared', 'started']);
    expect(out[0].detail).toContain('In 30 days');
    expect(out[1].detail).toContain('no source that answers');
    expect(out[2]).toMatchObject({ id: 'loan 9' });
    expect(new Set(out.map((a) => a.key)).size).toBe(3);
  });
});

describe('what a loan with no usable price waits for', () => {
  const at = (refusal: Hex, rec = NO_RECORD) => waitOf({ refusal, rec });

  it('closes when its last sale is over or its basket needs none', () => {
    expect(at(errorData('LastSaleOver', [1n]))).toEqual({ closes: true });
    expect(at(errorData('LastSaleNotNeeded', [1n]))).toEqual({ closes: true });
  });

  it('names what each wait is for', () => {
    expect(at(errorData('LastSaleRunning', [1n, TIME]))).toMatchObject({ closes: false, why: expect.stringContaining('2027-01-15') });
    expect(at('0x')).toMatchObject({ closes: false, why: expect.stringContaining('has not started') });
    expect(at(errorData('SequencerUnhealthy'))).toMatchObject({ closes: false });
    expect(at(errorData('LastResortNotOpen', [1n]))).toMatchObject({ closes: false, why: 'an asset of it has no price a close-out may use' });
    expect(at(errorData('LastResortNotOpen', [1n]), record())).toMatchObject({ why: expect.stringContaining('10 of the 30 days') });
  });

  it('names no wait for a refusal that is none, or an answer it cannot read', async () => {
    expect(at(errorData('NotDefaultedYet'))).toBeNull();
    expect(at('0x12345678')).toBeNull();
    expect(namedRefusal('0x12345678')).toEqual({ name: '0x12345678', args: [] });
    const dead = { readContract: async () => Promise.reject(new Error('fetch failed')) };
    expect(await readPriceWait(dead as never, DIAMOND, 1n)).toBeNull();
  });
});

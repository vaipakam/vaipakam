/**
 * #3334 — the grace-period sale pass: `postGraceSaleByAnyone` for ERC-20 loans
 * on ERC-20 collateral in their grace period, run against a fake Diamond that
 * applies the contract's own admission rules and order-shape check to each
 * call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  keccak256,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import {
  ABI,
  HANDOFF_KIND,
  HANDOFF_PATH,
  MAX_ATTEMPTS_PER_RUN,
  agentHandoff,
  cryptoRandomBits,
  describeReport,
  graceSaleOnce,
  notApplicable,
  orderFields,
  postedEvent,
  type GraceSaleDeps,
  type HandoffOutcome,
  type OrderHandoff,
} from '../src/graceSale';
import type { GraceHandoff } from '@vaipakam/lib/graceRelay';
import { AgentRequestFailed, type AgentPost } from '../src/agentClient';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const NOW = 1_000_000n;
const EXTENSION: Hex = '0x00000000000000000000000000000000c1c1c1c1c1c1c1c1';
const TX: Hex = `0x${'1'.repeat(64)}`;

const NO_PARTIAL = 1n << 255n;
const MULTIPLE = 1n << 254n;
const PRE = 1n << 252n;
const POST = 1n << 251n;
const EPOCH = 1n << 250n;
const HAS_EXT = 1n << 249n;
const PERMIT2 = 1n << 248n;
const UNWRAP = 1n << 247n;
const MASK40 = (1n << 40n) - 1n;
const MASK80 = (1n << 80n) - 1n;
const MASK160 = (1n << 160n) - 1n;

function revert(errorName: string, args: readonly unknown[] = []): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: ABI, data: encodeErrorResult({ abi: ABI, errorName, args } as never), functionName: 'x' });
}

function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

const hashOf = (n: bigint): Hex => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const postedLog = (loanId: bigint, orderHash: Hex, lot: bigint, startPrice: bigint, endTime: bigint, byAnyone = true) =>
  logOf('GraceSaleOrderPosted', {
    loanId,
    orderHash,
    poster: KEEPER,
    lot,
    startPrice,
    minPrice: 0n,
    startTime: NOW,
    endTime,
    namedTaker: '0x0000000000000000000000000000000000000000',
    byAnyone,
    route: 1,
    sizing: 2,
  });

interface Loan {
  status: number;
  assetType: number;
  collateralAssetType: number;
  allowsPrepayListing: boolean;
  dueAt: bigint;
  graceEnd: bigint;
  optedOut: boolean;
  live: boolean;
  /** The plan's refusal, when the contract would refuse to plan the order. */
  planRefusal: string | null;
  lot: bigint;
  startPrice: bigint;
}

const inGraceLoan = (over: Partial<Loan> = {}): Loan => ({
  status: 0,
  assetType: 0,
  collateralAssetType: 0,
  allowsPrepayListing: true,
  dueAt: NOW - 60n,
  graceEnd: NOW + 3600n,
  optedOut: false,
  live: false,
  planRefusal: null,
  lot: 500n,
  startPrice: 900n,
  ...over,
});

class FakeDiamond {
  chainServed = CHAIN;
  now = NOW;
  paused = false;
  enabled = true;
  loans = new Map<bigint, Loan>();
  sent: { loanId: bigint; salt: bigint; makerTraits: bigint; extension: Hex }[] = [];
  usedNonces = new Set<bigint>();
  lastLogs: ReturnType<typeof logOf>[] = [];
  failing = new Set<string>();

  readContract = async ({ functionName, args = [] }: { functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    if (this.failing.has(functionName)) throw new Error(`${functionName} unavailable`);
    const a = args as readonly any[];
    switch (functionName) {
      case 'graceSaleEnabled':
        return this.enabled;
      case 'graceSaleExtension':
        return EXTENSION;
      case 'getActiveLoansCount':
        return BigInt([...this.loans.values()].filter((l) => l.status === 0).length);
      case 'getActiveLoansPaginated': {
        const ids = [...this.loans].filter(([, l]) => l.status === 0).map(([id]) => id);
        return ids.slice(Number(a[0]), Number(a[0]) + Number(a[1]));
      }
      case 'getLoanDetails': {
        const l = this.loans.get(a[0])!;
        return { status: l.status, assetType: l.assetType, collateralAssetType: l.collateralAssetType, allowsPrepayListing: l.allowsPrepayListing };
      }
      case 'graceSaleWindow': {
        const l = this.loans.get(a[0])!;
        return [l.dueAt, l.graceEnd, l.graceEnd - 1n, l.allowsPrepayListing, l.optedOut, 100n];
      }
      case 'getGraceSale':
        return { live: this.loans.get(a[0])!.live };
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts }: { contracts: { functionName: string; args?: readonly unknown[] }[] }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract(c) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  /** The contract's order of checks (`postGraceSaleByAnyone` and
   *  `LibIntentCommit.requireOrderShape`), in the parts the pass can meet. */
  private admit(args: readonly unknown[]): () => void {
    if (this.paused) throw revert('EnforcedPause');
    const [loanId, salt, mt, extension] = args as [bigint, bigint, bigint, Hex];
    if (!this.enabled) throw revert('GraceSaleDisabled');
    const l = this.loans.get(loanId)!;
    if (l.status !== 0) throw revert('InvalidLoanStatus');
    if (l.assetType !== 0 || l.collateralAssetType !== 0) throw revert('GraceSaleUnsupportedLoan', [loanId]);
    if (!l.allowsPrepayListing) throw revert('GraceSaleNotAllowed', [loanId]);
    if (l.optedOut) throw revert('GraceSaleOptedOut', [loanId]);
    if (this.now <= l.dueAt || this.now >= l.graceEnd) throw revert('GraceSaleNotInGrace', [l.dueAt, l.graceEnd]);
    if ((mt & MASK80) !== 0n) throw revert('GraceSaleNamedTakerMismatch', ['0x0000000000000000000000000000000000000000']);
    const shape = (cond: boolean) => {
      if (!cond) throw revert('IntentMakerTraitsMismatch', [`0x${'ab'.repeat(32)}`]);
    };
    shape((mt & HAS_EXT) !== 0n && (mt & PRE) !== 0n && (mt & POST) !== 0n && (mt & NO_PARTIAL) !== 0n);
    shape((mt & MULTIPLE) === 0n && (mt & PERMIT2) === 0n && (mt & EPOCH) === 0n && (mt & UNWRAP) === 0n);
    shape(((mt >> 80n) & MASK40) === l.graceEnd - 1n);
    if ((salt & MASK160) !== (BigInt(keccak256(extension)) & MASK160)) throw revert('IntentOrderFieldsMismatch', [`0x${'cd'.repeat(32)}`]);
    if (extension !== EXTENSION) throw revert('IntentOrderFieldsMismatch', [`0x${'ef'.repeat(32)}`]);
    if (l.planRefusal) throw revert(l.planRefusal, l.planRefusal === 'GraceSalePairNotCalm' ? [loanId, 2] : [loanId]);
    if (l.live) throw revert('IntentAlreadyCommitted', [loanId]);
    const nonce = (mt >> 120n) & MASK40;
    shape(!this.usedNonces.has(nonce));
    return () => {
      this.usedNonces.add(nonce);
      l.live = true;
      this.lastLogs = [postedLog(loanId, hashOf(loanId + 0xabcn), l.lot, l.startPrice, l.graceEnd - 1n)];
    };
  }

  simulateContract = async ({ args }: { args: readonly unknown[] }) => {
    this.admit(args);
    return { result: undefined };
  };

  getChainId = async () => this.chainServed;
  getBlockNumber = async () => 120n;
  getBlock = async () => ({ number: 120n, timestamp: this.now });
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: this.lastLogs, blockNumber: 121n });

  client(): PublicClient {
    return this as unknown as PublicClient;
  }

  ctx(): KeeperContext {
    return {
      client: this.client(),
      diamond: DIAMOND,
      chainId: CHAIN,
      notAfterMs: Number.POSITIVE_INFINITY,
      wallet: {
        account: { address: KEEPER },
        writeContract: async ({ args }: { args: readonly unknown[] }) => {
          this.admit(args)();
          const [loanId, salt, makerTraits, extension] = args as [bigint, bigint, bigint, Hex];
          this.sent.push({ loanId, salt, makerTraits, extension });
          return TX;
        },
      },
    } as unknown as KeeperContext;
  }
}

/** A counter for the random draws, so each run's nonces and salts differ. */
function counterRandom(): (bits: bigint) => bigint {
  let n = 0n;
  return (bits) => {
    n += 1n;
    return n & ((1n << bits) - 1n);
  };
}

describe('orderFields', () => {
  it('builds exactly the shape the contract requires', () => {
    const deadline = 1_700_000_000n;
    const { salt, makerTraits: mt } = orderFields(deadline, EXTENSION, () => (1n << 200n) - 1n);
    expect(mt & NO_PARTIAL).toBe(NO_PARTIAL);
    expect(mt & PRE).toBe(PRE);
    expect(mt & POST).toBe(POST);
    expect(mt & HAS_EXT).toBe(HAS_EXT);
    expect(mt & (MULTIPLE | PERMIT2 | EPOCH | UNWRAP)).toBe(0n);
    expect(mt & MASK80, 'no named buyer').toBe(0n);
    expect((mt >> 80n) & MASK40).toBe(deadline);
    expect((mt >> 120n) & MASK40, 'a 40-bit nonce, clipped').toBe(MASK40);
    expect((mt >> 160n) & ((1n << 87n) - 1n), 'series and the rest of the middle bits clear').toBe(0n);
    expect(salt & MASK160).toBe(BigInt(keccak256(EXTENSION)) & MASK160);
    expect(salt >> 160n, 'random high bits, clipped to 96').toBe((1n << 96n) - 1n);
  });

  it('draws a fresh nonce and salt each time', () => {
    const a = orderFields(1n, EXTENSION, cryptoRandomBits);
    const b = orderFields(1n, EXTENSION, cryptoRandomBits);
    expect(a.salt).not.toBe(b.salt);
    expect(a.makerTraits).not.toBe(b.makerTraits);
  });
});

describe('cryptoRandomBits', () => {
  it('stays inside the asked width', () => {
    for (let i = 0; i < 50; i += 1) expect(cryptoRandomBits(40n) < 1n << 40n).toBe(true);
  });
});

describe('notApplicable', () => {
  it('rules out what the contract refuses for good, and nothing else', () => {
    const base = { status: 0, assetType: 0, collateralAssetType: 0, allowsPrepayListing: true };
    expect(notApplicable(base)).toBeNull();
    expect(notApplicable({ ...base, status: 1 })).toBe('no longer active');
    expect(notApplicable({ ...base, collateralAssetType: 1 })).toBe('not an ERC-20 loan on ERC-20 collateral');
    expect(notApplicable({ ...base, assetType: 2 })).toBe('not an ERC-20 loan on ERC-20 collateral');
    expect(notApplicable({ ...base, allowsPrepayListing: false })).toBe('its terms do not allow a sale before default');
  });
});

describe('postedEvent', () => {
  it("reads the order from the Diamond's own event for this loan's order by anyone only", () => {
    const h = hashOf(7n);
    expect(postedEvent(DIAMOND, 1n, TX, [postedLog(1n, h, 500n, 900n, 99n)])).toEqual({
      loanId: 1n,
      orderHash: h,
      lot: 500n,
      startPrice: 900n,
      endTime: 99n,
      route: 1,
      sizing: 2,
      txHash: TX,
    });
    expect(postedEvent(DIAMOND, 1n, TX, [postedLog(2n, h, 500n, 900n, 99n)]), 'another loan').toBeNull();
    expect(postedEvent(DIAMOND, 1n, TX, [postedLog(1n, h, 500n, 900n, 99n, false)]), "the holder's own order").toBeNull();
    expect(postedEvent(DIAMOND, 1n, TX, [{ ...postedLog(1n, h, 500n, 900n, 99n), address: KEEPER }]), 'another contract').toBeNull();
  });
});

/** The agent's answer for one order. */
const answer = (orderHash: Hex, status: GraceHandoff['status'], lastError: string | null = null, willRetry = false): GraceHandoff => ({ orderHash, status, lastError, willRetry });

describe('agentHandoff', () => {
  const order = { loanId: 3n, orderHash: hashOf(9n), lot: 1n, startPrice: 2n, endTime: 3n, route: 0, sizing: 0, txHash: TX };

  it("sends the order hash on the keeper route and returns the agent's answer", async () => {
    const calls: unknown[][] = [];
    const post: AgentPost = async (...a) => {
      calls.push(a);
      return answer(order.orderHash, 'acknowledged');
    };
    expect(await agentHandoff(post)(CHAIN, DIAMOND, order)).toEqual(answer(order.orderHash, 'acknowledged'));
    expect(calls).toEqual([[HANDOFF_PATH, CHAIN, DIAMOND, { kind: HANDOFF_KIND, loanId: '3', orderHash: order.orderHash, txHash: TX }]]);
  });

  it.each([
    ['an older agent', { accepted: true }],
    ['another order', answer(hashOf(8n), 'acknowledged')],
    ['a status it does not know', { ...answer(order.orderHash, 'sent'), status: 'done' }],
  ])("reads %s's answer as unknown, never as sent", async (_what, body) => {
    const post: AgentPost = async () => body;
    expect(await agentHandoff(post)(CHAIN, DIAMOND, order)).toEqual({ status: 'unknown', reason: 'the agent answered in another form' });
  });

  it('turns a refusal or a failure into unknown with its reason, never a throw', async () => {
    const refused: AgentPost = async () => {
      throw new AgentRequestFailed(HANDOFF_PATH, 404, 'not-found');
    };
    expect(await agentHandoff(refused)(CHAIN, DIAMOND, order)).toEqual({ status: 'unknown', reason: `agent ${HANDOFF_PATH} answered 404` });
    const broken: AgentPost = async () => {
      throw new Error('boom');
    };
    expect(await agentHandoff(broken)(CHAIN, DIAMOND, order)).toEqual({ status: 'unknown', reason: expect.any(String) });
  });
});

describe('a run', () => {
  let d: FakeDiamond;
  let handed: { chainId: number; orderHash: Hex }[];

  beforeEach(() => {
    d = new FakeDiamond();
    handed = [];
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const recordingHandoff: OrderHandoff = async (chainId, _diamond, o) => {
    handed.push({ chainId, orderHash: o.orderHash });
    return answer(o.orderHash, 'acknowledged');
  };

  const run = (opts: { visit?: number; handoff?: GraceSaleDeps['handoff'] } = {}) =>
    graceSaleOnce(CHAIN, DIAMOND, {
      client: d.client(),
      readClient: d.client(),
      context: () => d.ctx(),
      sendDeadline: Number.POSITIVE_INFINITY,
      visit: opts.visit ?? 0,
      random: counterRandom(),
      handoff: opts.handoff ?? recordingHandoff,
    });

  it('posts the order for an in-grace ERC-20 loan and hands its hash to the agent', async () => {
    d.loans.set(1n, inGraceLoan());
    const r = await run();
    expect(d.sent.map((s) => s.loanId)).toEqual([1n]);
    expect(d.sent[0].extension).toBe(EXTENSION);
    expect(r.posted).toHaveLength(1);
    expect(r.posted[0]).toMatchObject({ loanId: 1n, lot: 500n, startPrice: 900n, endTime: NOW + 3599n, txHash: TX });
    expect(handed).toEqual([{ chainId: CHAIN, orderHash: hashOf(1n + 0xabcn) }]);
    expect(describeReport(r)).toContain('posted=1(order=');
    expect(r.handoffs.map((h) => h.outcome.status)).toEqual(['acknowledged']);
  });

  it('leaves loans outside grace, with a live order, or opted out alone, without a simulation', async () => {
    d.loans.set(1n, inGraceLoan({ dueAt: NOW + 10n, graceEnd: NOW + 3610n }));
    d.loans.set(2n, inGraceLoan({ dueAt: NOW - 3700n, graceEnd: NOW - 100n }));
    d.loans.set(3n, inGraceLoan({ dueAt: NOW, graceEnd: NOW + 3600n }));
    d.loans.set(4n, inGraceLoan({ live: true }));
    d.loans.set(5n, inGraceLoan({ optedOut: true }));
    const simulate = vi.spyOn(d, 'simulateContract');
    const r = await run();
    expect(simulate).not.toHaveBeenCalled();
    expect(r.candidates).toBe(0);
    expect(r.live).toEqual([4n]);
    expect(r.optedOut).toEqual([5n]);
    expect(describeReport(r)).toContain('order-live=4');
    expect(describeReport(r)).toContain('opted-out=5');
  });

  it('does not read the grace window of loans the call cannot apply to', async () => {
    d.loans.set(1n, inGraceLoan({ collateralAssetType: 1 }));
    d.loans.set(2n, inGraceLoan({ allowsPrepayListing: false }));
    d.failing.add('graceSaleWindow');
    const r = await run();
    expect(r.applicable).toBe(0);
    expect(r.unread.size).toBe(0);
    expect(d.sent).toEqual([]);
  });

  it("names the contract's refusals of the loan and tries the rest", async () => {
    d.loans.set(1n, inGraceLoan({ planRefusal: 'GraceSalePairNotCalm' }));
    d.loans.set(2n, inGraceLoan({ planRefusal: 'GraceSaleDefaultRefused' }));
    d.loans.set(3n, inGraceLoan());
    const r = await run();
    expect(d.sent.map((s) => s.loanId)).toEqual([3n]);
    expect(r.declined).toEqual([
      'loan 1: the pair moved too far against the last hourly checkpoints',
      'loan 2: the default would be refused now, so no order is posted',
    ]);
  });

  it('skips the chain whose grace-period sales are switched off', async () => {
    d.enabled = false;
    d.loans.set(1n, inGraceLoan());
    const r = await run();
    expect(r.skipped).toContain('switched off');
    expect(d.sent).toEqual([]);
  });

  it('skips a chain whose RPC serves another chain', async () => {
    d.chainServed = 1;
    d.loans.set(1n, inGraceLoan());
    const r = await run();
    expect(r.skipped).toContain('serves chain 1');
  });

  it('caps the attempts and takes the rest on later runs', async () => {
    for (let i = 1n; i <= BigInt(MAX_ATTEMPTS_PER_RUN + 2); i += 1n) d.loans.set(i, inGraceLoan());
    const r = await run();
    expect(d.sent).toHaveLength(MAX_ATTEMPTS_PER_RUN);
    expect(r.deferred).toBe(2);
    const nonces = new Set(d.sent.map((s) => (s.makerTraits >> 120n) & MASK40));
    expect(nonces.size, 'one nonce per order').toBe(MAX_ATTEMPTS_PER_RUN);
  });

  it.each<[string, (h: Hex) => HandoffOutcome, string]>([
    ['acknowledged', (h) => answer(h, 'acknowledged'), 'book-acknowledged=HASH'],
    ['pending, tried again', (h) => answer(h, 'sent', 'relay_unreachable', true), 'book-pending=HASH(relay_unreachable; the agent sends it again)'],
    ['pending, not tried again', (h) => answer(h, 'sent'), 'book-pending=HASH(no answer from the book yet; nothing sends it again by itself)'],
    ['failed, tried again', (h) => answer(h, 'failed', 'relay_refused_429', true), 'book-failed=HASH(relay_refused_429; the agent sends it again)'],
    ['failed for the setup', (h) => answer(h, 'failed', 'relay_key_missing'), 'book-failed=HASH(relay_key_missing, needs an operator; nothing sends it again by itself)'],
    ['failed for text not a code', (h) => answer(h, 'failed', 'https://x/?key=1'), 'book-failed=HASH(a reason of another form; nothing sends it again by itself)'],
    ['ended', (h) => answer(h, 'ended'), 'order-ended=HASH'],
    ['unknown', () => ({ status: 'unknown', reason: 'agent answered 404' }), 'book-unknown=HASH(agent answered 404)'],
  ])('says what became of a posted order: %s', async (_what, outcome, words) => {
    d.loans.set(1n, inGraceLoan());
    const r = await run({ handoff: async (_c, _d, o) => outcome(o.orderHash) });
    expect(r.posted).toHaveLength(1);
    const said = describeReport(r);
    expect(said).toContain(words.replace('HASH', r.posted[0].orderHash));
    expect(said.match(/(book|order)-(acknowledged|pending|failed|ended|unknown)=/g)).toHaveLength(1);
  });

  it('says why no hand-off was tried when the agent is not configured', async () => {
    d.loans.set(1n, inGraceLoan());
    const r = await run({ handoff: { unavailable: 'the agent is not configured' } });
    expect(r.posted).toHaveLength(1);
    expect(describeReport(r)).toContain('handoff-unavailable=the agent is not configured');
  });

  it('stops on a paused protocol', async () => {
    d.paused = true;
    d.loans.set(1n, inGraceLoan());
    const r = await run();
    expect(d.sent).toEqual([]);
    expect(r.stopped).not.toBeNull();
  });
});

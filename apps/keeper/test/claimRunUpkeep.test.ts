/**
 * #4738 — the collection run (protocol upkeep step 9), run against a fake
 * Diamond whose `getClaimRunConsent`, `getLoanDetails`, `getClaimableAmount`
 * and `runClaim` follow ClaimFacet's rules: a side runs only with the switch
 * on, its allowance in force, the loan Repaid and its claim untaken, and a run
 * uses the allowance up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ContractFunctionRevertedError, encodeAbiParameters, encodeErrorResult, encodeEventTopics, type AbiEvent, type Address, type Hex, type PublicClient } from 'viem';
import {
  CLAIM_RUN_ABI,
  CONSENT_FLOOR_ITEM,
  consentNominee,
  describeClaimRun,
  LOAN_ACTIVE,
  LOAN_REPAID,
  runClaimRuns,
  sideDone,
} from '../src/claimRunUpkeep';
import { encodePos, type EventLedger, type LedgerPos, type LedgerRow } from '../src/eventLedger';
import { finalizedBlockOnce, memoryScanCursors } from '../src/scanCursors';
import { StepSender } from '../src/stepSender';
import type { KeeperContext } from '../src/keeper';

const CHAIN = 84532;
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const HOLDER: Address = '0x00000000000000000000000000000000000000a1';
const ZERO: Address = '0x0000000000000000000000000000000000000000';
const LOAN_DEFAULTED = 2;
const hash = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;

function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = CLAIM_RUN_ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const topics = encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[];
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: DIAMOND, topics, data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

interface Side {
  holder: Address;
  inForce: boolean;
  claimed: boolean;
}

class FakeDiamond {
  enabled = true;
  status = new Map<bigint, number>();
  sides = new Map<string, Side>();
  /** The finalized block's view, when it lags the head. */
  finalSides: Map<string, Side> | null = null;
  /** The holder claims between the keeper's read and its send. */
  claimedFirst = false;
  /** The receipt carries no ClaimRunFor. */
  silentReceipt = false;
  sent: string[] = [];
  lastLogs: ReturnType<typeof logOf>[] = [];

  static key(loanId: bigint, borrowerSide: boolean): string {
    return `${loanId}:${borrowerSide}`;
  }

  readContract = async ({ functionName, args = [], blockNumber }: { functionName: string; args?: readonly unknown[]; blockNumber?: bigint }): Promise<unknown> => {
    const a = args as readonly any[];
    const sides = (blockNumber !== undefined ? this.finalSides : null) ?? this.sides;
    switch (functionName) {
      case 'claimRunEnabled':
        return this.enabled;
      case 'getClaimRunConsent': {
        const s = sides.get(FakeDiamond.key(a[0], a[1]));
        return s === undefined ? [ZERO, false] : [s.holder, s.inForce];
      }
      case 'getLoanDetails':
        return { id: a[0], status: this.status.get(a[0]) ?? LOAN_ACTIVE };
      case 'getClaimableAmount': {
        // isLender = !borrowerSide
        const s = sides.get(FakeDiamond.key(a[0], !a[1]));
        return [ZERO, 0n, s?.claimed ?? false];
      }
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts, blockNumber }: { contracts: { functionName: string; args?: readonly unknown[] }[]; blockNumber?: bigint }) =>
    Promise.all(
      contracts.map(async (c) => {
        try {
          return { status: 'success' as const, result: await this.readContract({ ...c, blockNumber }) };
        } catch (error) {
          return { status: 'failure' as const, error };
        }
      }),
    );

  private admit(functionName: string, a: readonly any[]): () => void {
    if (functionName !== 'runClaim') throw new Error(`unexpected call ${functionName}`);
    const k = FakeDiamond.key(a[0], a[1]);
    const s = this.sides.get(k);
    if (this.claimedFirst && s) s.claimed = true;
    if (!this.enabled || s === undefined || !s.inForce || s.claimed || this.status.get(a[0]) !== LOAN_REPAID) {
      throw new ContractFunctionRevertedError({
        abi: CLAIM_RUN_ABI,
        data: encodeErrorResult({ abi: CLAIM_RUN_ABI, errorName: 'ClaimRunNotAllowed', args: [a[0], a[1]] } as never),
        functionName: 'runClaim',
      });
    }
    return () => {
      s.inForce = false;
      s.holder = ZERO;
      s.claimed = true;
      this.lastLogs = this.silentReceipt ? [] : [logOf('ClaimRunFor', { loanId: a[0], borrowerSide: a[1], holder: HOLDER, runner: KEEPER })];
    };
  }

  simulateContract = async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
    this.admit(functionName, args);
    return { result: undefined };
  };

  getBlockNumber = async () => 120n;
  getBlock = async ({ blockTag }: { blockTag?: string } = {}) =>
    blockTag === 'finalized' ? { number: 100n, timestamp: 900n } : { number: 120n, timestamp: 1000n };
  getTransactionCount = async () => 7;
  waitForTransactionReceipt = async ({ hash: h }: { hash: string }) => ({ transactionHash: h, status: 'success', logs: this.lastLogs, blockNumber: 1n });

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
        writeContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
          this.admit(functionName, args)();
          this.sent.push(`${functionName}(${args.join(',')})`);
          return `0x${'1'.repeat(64)}`;
        },
      },
    } as unknown as KeeperContext;
  }
}

class FakeLedger implements EventLedger {
  rows: LedgerRow[] = [];

  add(loanId: bigint, borrowerSide: boolean, allowed = true, block?: number): void {
    const n = block ?? this.rows.length + 1;
    this.rows.push({
      kind: 'ClaimRunConsentSet',
      args: { loanId: String(loanId), borrowerSide, holder: HOLDER, by: HOLDER, allowed },
      blockAt: n,
      block: n,
      log: 0,
      tx: hash(n),
    });
  }

  async matching(): Promise<LedgerRow[] | null> {
    throw new Error('unexpected ledger lookup');
  }

  async page(_chainId: number, kinds: readonly string[], after: LedgerPos | null, limit: number) {
    expect(kinds).toEqual(['ClaimRunConsentSet']);
    const rest = this.rows.filter((r) => after === null || r.block > after.block || (r.block === after.block && r.log > after.log));
    return { rows: rest.slice(0, limit), more: rest.length > limit };
  }
}

describe('the collection run', () => {
  let d: FakeDiamond;
  let ledger: FakeLedger;
  let cursors: ReturnType<typeof memoryScanCursors>;

  beforeEach(() => {
    d = new FakeDiamond();
    ledger = new FakeLedger();
    cursors = memoryScanCursors();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const allow = (loanId: bigint, borrowerSide: boolean, status: number, block?: number) => {
    d.status.set(loanId, status);
    d.sides.set(FakeDiamond.key(loanId, borrowerSide), { holder: HOLDER, inForce: true, claimed: false });
    ledger.add(loanId, borrowerSide, true, block);
  };

  const run = (visit = 0) => {
    const sender = new StepSender(
      {
        pass: 'protocolUpkeep',
        abi: CLAIM_RUN_ABI,
        maxSends: 10,
        stepBudgets: { 'claim-run': 3 },
        receiptTimeoutMs: 1_000,
        races: new Set(['ClaimRunNotAllowed']),
        pausedRefusal: 'EnforcedPause',
        describe: (s) => String(s),
        spends: 'the gas',
      },
      { chainId: 1, context: () => d.ctx(), sendDeadline: Number.POSITIVE_INFINITY },
    );
    return runClaimRuns(CHAIN, DIAMOND, sender, {
      readClient: d.client(),
      sendDeadline: Number.POSITIVE_INFINITY,
      visit,
      cursors,
      ledger,
      finalized: finalizedBlockOnce(d.client()),
    }).then((report) => ({ report, sender }));
  };
  const floor = () => cursors.rows.get(CONSENT_FLOOR_ITEM);

  it('reads only the ledger when it names no side', async () => {
    const { report } = await run();
    expect(d.sent).toEqual([]);
    expect(report.nominated).toBe(0);
  });

  it('runs a repaid side whose allowance is in force, and confirms it by its ClaimRunFor', async () => {
    allow(7n, true, LOAN_REPAID);
    const { report } = await run();
    expect(d.sent).toEqual(['runClaim(7,true)']);
    expect(report.ran).toEqual(['7:borrower']);
    expect(describeClaimRun(report).join(' ')).toContain('claim-run-ran=7:borrower');
  });

  it('waits on a loan not yet repaid and keeps the floor below it', async () => {
    allow(8n, false, LOAN_ACTIVE, 10);
    const { report } = await run();
    expect(d.sent).toEqual([]);
    expect(report.waiting).toBe(1);
    expect(report.due).toBe(0);
    expect(floor()).toBeUndefined();
  });

  it('sends nothing while the switch is off, and says so', async () => {
    allow(7n, false, LOAN_REPAID);
    d.enabled = false;
    const { report } = await run();
    expect(d.sent).toEqual([]);
    expect(report.off).toMatch(/switched off/);
    expect(describeClaimRun(report).join(' ')).not.toContain('not armed');
  });

  it('treats a holder claiming first as a race, not a fault', async () => {
    allow(7n, true, LOAN_REPAID);
    d.claimedFirst = true;
    const { report, sender } = await run();
    expect(d.sent).toEqual([]);
    expect(report.ran).toEqual([]);
    expect(sender.stopped).toBe(false);
  });

  it('reports a landed run whose receipt shows no ClaimRunFor as unconfirmed', async () => {
    allow(7n, true, LOAN_REPAID);
    d.silentReceipt = true;
    const { report } = await run();
    expect(report.ran).toEqual([]);
    expect(report.landedUnconfirmed).toEqual(['7:borrower']);
  });

  it('moves the floor past finished sides only on what the finalized block shows', async () => {
    // A withdrawal names nothing; a defaulted loan never runs; a repaid one
    // whose claim the holder took never runs.
    ledger.add(5n, true, false, 10);
    allow(6n, true, LOAN_DEFAULTED, 20);
    allow(9n, false, LOAN_REPAID, 30);
    d.sides.get(FakeDiamond.key(9n, false))!.claimed = true;
    allow(11n, true, LOAN_ACTIVE, 40);
    await run();
    expect(d.sent).toEqual([]);
    expect(floor()).toBe(encodePos({ block: 30, log: 0 }));
  });

  it('holds the floor where the finalized block still shows the allowance in force', async () => {
    allow(7n, true, LOAN_REPAID, 10);
    // At the finalized block the claim is still untaken and the allowance in force.
    d.finalSides = new Map([[FakeDiamond.key(7n, true), { holder: HOLDER, inForce: true, claimed: false }]]);
    const { report } = await run();
    expect(report.ran).toEqual(['7:borrower']);
    expect(floor()).toBeUndefined();
  });

  it('sends at most its share a run', async () => {
    for (let i = 1n; i <= 5n; i++) allow(i, true, LOAN_REPAID);
    const { report, sender } = await run();
    expect(report.ran.length).toBe(3);
    expect(sender.budgetReached.has('claim-run')).toBe(true);
  });
});

describe('the collection run rules', () => {
  it('reads a ledger row as the side it allows, and a withdrawal as nothing', () => {
    expect(consentNominee({ loanId: '7', borrowerSide: true, allowed: true })).toEqual({ loanId: 7n, borrowerSide: true });
    expect(consentNominee({ loanId: '7', borrowerSide: 'false', allowed: 'true' })).toEqual({ loanId: 7n, borrowerSide: false });
    expect(consentNominee({ loanId: '7', borrowerSide: true, allowed: false })).toBeNull();
    expect(consentNominee({ loanId: 'x', borrowerSide: true, allowed: true })).toBeNull();
    expect(consentNominee({ loanId: '7', allowed: true })).toBeNull();
  });

  it('finishes a side only when nothing can ever run for it', () => {
    expect(sideDone(undefined)).toBe(false);
    expect(sideDone({ inForce: false, status: LOAN_ACTIVE, claimed: false })).toBe(true);
    expect(sideDone({ inForce: true, status: LOAN_ACTIVE, claimed: false })).toBe(false);
    expect(sideDone({ inForce: true, status: 4, claimed: false })).toBe(false);
    expect(sideDone({ inForce: true, status: LOAN_REPAID, claimed: false })).toBe(false);
    expect(sideDone({ inForce: true, status: LOAN_REPAID, claimed: true })).toBe(true);
    expect(sideDone({ inForce: true, status: LOAN_DEFAULTED, claimed: false })).toBe(true);
  });
});

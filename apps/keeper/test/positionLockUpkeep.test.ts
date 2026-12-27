/**
 * #5066 — the protocol upkeep pass's position lock step, run against a fake
 * PositionNFT that applies the contract's own rules to each call.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ContractFunctionRevertedError,
  decodeFunctionData,
  encodeAbiParameters,
  encodeErrorResult,
  encodeEventTopics,
  type AbiEvent,
  type Address,
  type Hex,
  type PublicClient,
} from 'viem';
import { applyPositionLocks, describePositionLock, pageOffset, POSITION_LOCK_ABI, POSITION_LOCK_PAGE, POSITION_LOCK_RACES } from '../src/positionLockUpkeep';
import { ABI as PASS_ABI, RACES, STEP_SENDS } from '../src/protocolUpkeep';
import { StepSender } from '../src/stepSender';
import type { KeeperContext } from '../src/keeper';

const NFT: Address = '0x00000000000000000000000000000000000000f1';
const DIAMOND: Address = '0x00000000000000000000000000000000000000c1';
const KEEPER: Address = '0x00000000000000000000000000000000000000ee';
const NOW = 1_000_000n;
const holder = (n: number) => `0x${(0xaa0000n + BigInt(n)).toString(16).padStart(40, '0')}` as Address;

function revert(errorName: string, args: readonly unknown[]): ContractFunctionRevertedError {
  return new ContractFunctionRevertedError({ abi: POSITION_LOCK_ABI, data: encodeErrorResult({ abi: POSITION_LOCK_ABI, errorName, args } as never), functionName: 'x' });
}
function logOf(eventName: string, args: Record<string, unknown>): { address: Address; data: Hex; topics: Hex[] } {
  const ev = POSITION_LOCK_ABI.find((x) => x.type === 'event' && x.name === eventName) as AbiEvent;
  const plain = ev.inputs.filter((i) => !i.indexed);
  return { address: NFT, topics: encodeEventTopics({ abi: [ev], eventName, args } as never) as Hex[], data: encodeAbiParameters(plain, plain.map((i) => args[i.name!])) };
}

class FakeNft {
  unlocks = new Map<string, bigint>();
  delays = new Map<string, { to: bigint; at: bigint }>();
  sent: string[] = [];
  targets: string[] = [];
  offsets: bigint[] = [];
  /** Requests withdrawn between the read and the send. */
  withdrawn = new Set<string>();
  unreadable = new Set<string>();
  /** Accounts the Diamond calls protected, and those it gives no answer for. */
  protectedAccounts = new Set<string>();
  protectionUnread = new Set<string>();
  silentReceipt = false;
  private lastLogs: ReturnType<typeof logOf>[] = [];
  private nonce = 7;

  readContract = async ({ address, functionName, args = [] }: { address: Address; functionName: string; args?: readonly unknown[] }): Promise<unknown> => {
    if (address !== NFT) throw new Error(`read on ${address}`);
    if (this.unreadable.has(functionName)) throw new Error('no answer');
    const [off, lim] = (args as bigint[]).map(Number);
    switch (functionName) {
      case 'pendingUnlockCount':
        return BigInt(this.unlocks.size);
      case 'pendingDelayChangeCount':
        return BigInt(this.delays.size);
      case 'pendingUnlocks': {
        this.offsets.push(BigInt(off!));
        const page = [...this.unlocks].slice(off, off! + lim!);
        return [page.map((x) => x[0]), page.map((x) => x[1])];
      }
      case 'pendingDelayChanges': {
        const page = [...this.delays].slice(off, off! + lim!);
        return [page.map((x) => x[0]), page.map((x) => x[1].to), page.map((x) => x[1].at)];
      }
      default:
        throw new Error(`unexpected read ${functionName}`);
    }
  };

  multicall = async ({ contracts }: { contracts: { address: Address; functionName: string; args: [string] }[] }) =>
    contracts.map((c) => {
      expect([c.address, c.functionName]).toEqual([DIAMOND, 'isProtectionOn']);
      const h = c.args[0].toLowerCase();
      return this.protectionUnread.has(h) ? { status: 'failure', error: new Error('no answer') } : { status: 'success', result: this.protectedAccounts.has(h) };
    });

  private admit(fn: string, h: string): () => void {
    const unlock = fn === 'executeUnlock';
    const at = this.withdrawn.has(h) ? undefined : unlock ? this.unlocks.get(h) : this.delays.get(h)?.at;
    if (at === undefined) throw revert(unlock ? 'NoUnlockPending' : 'NoDelayChange', [h]);
    if (NOW < at) throw revert('TooEarly', [at]);
    return () => {
      const log = unlock ? logOf('HolderUnlocked', { holder: h }) : logOf('LockDelaySet', { holder: h, oldDelay: 9n, newDelay: this.delays.get(h)!.to });
      (unlock ? this.unlocks : this.delays).delete(h);
      this.lastLogs = this.silentReceipt ? [] : [log];
    };
  }

  simulateContract = async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
    if (address !== NFT) throw new Error(`simulated on ${address}`);
    this.admit(functionName, String(args[0]).toLowerCase());
    return { result: undefined };
  };
  getBlock = async () => ({ number: 120n, timestamp: NOW });
  getBlockNumber = async () => 120n;
  getTransactionCount = async () => this.nonce;
  waitForTransactionReceipt = async ({ hash }: { hash: string }) => ({ transactionHash: hash, status: 'success', logs: this.lastLogs, blockNumber: 1n });
  estimateGas = async () => 100_000n;

  client() {
    return this as unknown as PublicClient;
  }
  ctx(): KeeperContext {
    return {
      client: this.client(),
      chainId: 1,
      diamond: DIAMOND,
      notAfterMs: Date.now() + 120_000,
      wallet: {
        account: { address: KEEPER },
        chain: { id: 1 },
        writeContract: async (r: { address: Address; functionName: string; args: readonly unknown[] }) => this.land(r.address, r.functionName, r.args),
        sendTransaction: async (r: { to: Address; data: Hex }) => {
          const c = decodeFunctionData({ abi: POSITION_LOCK_ABI, data: r.data });
          return this.land(r.to, c.functionName, c.args as readonly unknown[]);
        },
      },
    } as unknown as KeeperContext;
  }
  private land(to: Address, fn: string, args: readonly unknown[]): Hex {
    const h = String(args[0]).toLowerCase();
    this.admit(fn, h)();
    this.targets.push(to);
    this.sent.push(`${fn}(${h})`);
    return `0x${this.sent.length.toString(16).padStart(64, '0')}`;
  }
}

describe('applyPositionLocks', () => {
  let d: FakeNft;
  beforeEach(() => {
    d = new FakeNft();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const run = async (visit = 0) => {
    const sendDeadline = Date.now() + 120_000;
    const sender = new StepSender(
      { pass: 'protocolUpkeep', abi: PASS_ABI, maxSends: 40, stepBudgets: STEP_SENDS, receiptTimeoutMs: 1_000, races: RACES, pausedRefusal: 'EnforcedPause', describe: String, spends: 'the gas' },
      { chainId: 1, context: () => d.ctx(), sendDeadline },
    );
    return { report: await applyPositionLocks(NFT, sender, { diamond: DIAMOND, readClient: d.client(), sendDeadline, visit }), sender };
  };

  it('sends nothing when nothing waits', async () => {
    const { report } = await run();
    expect(d.sent).toEqual([]);
    expect(describePositionLock(report).join(' ')).toContain('position-unlock=0 waiting, 0 due, applied none');
  });

  it('applies what is due on the position NFT, and nothing before its time', async () => {
    d.unlocks.set(holder(1), NOW);
    d.unlocks.set(holder(2), NOW + 1n);
    d.delays.set(holder(3), { to: 60n, at: NOW - 5n });
    d.delays.set(holder(4), { to: 60n, at: NOW + 1n });
    const { report } = await run();
    expect(d.sent).toEqual([`executeUnlock(${holder(1)})`, `executeLockDelay(${holder(3)})`]);
    expect(new Set(d.targets)).toEqual(new Set([NFT]));
    expect(report.unlocks).toMatchObject({ pending: 2, due: 1, applied: [holder(1)] });
    expect(report.delays).toMatchObject({ pending: 2, due: 1, applied: [holder(3)] });
  });

  it('takes the longest waiting first, and keeps a share for the other list', async () => {
    for (let i = 1; i <= 8; i++) d.unlocks.set(holder(i), NOW - BigInt(i));
    d.delays.set(holder(20), { to: 0n, at: NOW });
    const { sender } = await run();
    expect(d.sent).toEqual([8, 7, 6, 5, 4].map((i) => `executeUnlock(${holder(i)})`).concat(`executeLockDelay(${holder(20)})`));
    expect(sender.budgetReached.has('position-unlock')).toBe(true);
  });

  it('leaves the requests of protected accounts to their owners, and counts them', async () => {
    d.unlocks.set(holder(1), NOW - 9n);
    d.unlocks.set(holder(2), NOW);
    d.delays.set(holder(1), { to: 60n, at: NOW });
    d.protectedAccounts.add(holder(1));
    const { report, sender } = await run();
    expect(d.sent).toEqual([`executeUnlock(${holder(2)})`]);
    expect(report.unlocks).toMatchObject({ pending: 2, due: 1, ownerOnly: 1 });
    expect(report.delays).toMatchObject({ pending: 1, due: 0, ownerOnly: 1 });
    expect(sender.unread.size).toBe(0);
    expect(describePositionLock(report).join(' ')).toContain('position-delay-left-to-owner=1 (protected accounts)');
  });

  it('protected requests take none of the sends another holder waits for', async () => {
    for (let i = 1; i <= 8; i++) {
      d.unlocks.set(holder(i), NOW - BigInt(20 - i));
      d.protectedAccounts.add(holder(i));
    }
    d.unlocks.set(holder(9), NOW);
    await run();
    expect(d.sent).toEqual([`executeUnlock(${holder(9)})`]);
  });

  it('applies nothing for a holder whose protection it could not read', async () => {
    d.unlocks.set(holder(1), NOW);
    d.unlocks.set(holder(2), NOW);
    d.protectionUnread.add(holder(1));
    const { report, sender } = await run();
    expect(d.sent).toEqual([`executeUnlock(${holder(2)})`]);
    expect(report.unlocks.ownerOnly).toBe(0);
    expect(sender.unread.get('position-unlock')).toContain('whether 1 holder(s)');
  });

  it('treats a request withdrawn first as a race, not a refusal', async () => {
    d.unlocks.set(holder(1), NOW);
    d.withdrawn.add(holder(1));
    const { report, sender } = await run();
    expect(d.sent).toEqual([]);
    expect(report.unlocks.applied).toEqual([]);
    expect(sender.refused.size).toBe(0);
    for (const r of POSITION_LOCK_RACES) expect(RACES.has(r)).toBe(true);
  });

  it('works one list when the other cannot be read, and says which', async () => {
    d.unreadable.add('pendingUnlocks');
    d.unlocks.set(holder(1), NOW);
    d.delays.set(holder(3), { to: 60n, at: NOW });
    const { report, sender } = await run();
    expect(d.sent).toEqual([`executeLockDelay(${holder(3)})`]);
    expect(sender.unread.has('position-unlock')).toBe(true);
    expect(describePositionLock(report)[0]).toBe('position-unlock=unread');
  });

  it('does not count a landed call whose event it cannot read as applied', async () => {
    d.unlocks.set(holder(1), NOW);
    d.silentReceipt = true;
    const { report } = await run();
    expect(report.unlocks.applied).toEqual([]);
    expect(report.unlocks.landedUnread).toEqual([holder(1)]);
  });

  it('reads a list longer than a page from another page each run, covering all of it', async () => {
    for (let i = 1; i <= POSITION_LOCK_PAGE + 1; i++) d.unlocks.set(holder(i), NOW + 5n);
    await run(0);
    await run(1);
    await run(2);
    expect(d.offsets).toEqual([0n, BigInt(POSITION_LOCK_PAGE), 0n]);
    expect(pageOffset(POSITION_LOCK_PAGE, 7)).toBe(0);
  });
});

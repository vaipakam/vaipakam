import { describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type PublicClient } from 'viem';
import { EXIT_FORM, readExitReview } from './exit';
import { readRunGate } from './review';
import { readSenderBar, senderBar } from './sender';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const ORACLE = '0x00000000000000000000000000000000000000ff' as Hex;
const LEND = '0x0000000000000000000000000000000000000001' as Hex;
const COLL = '0x0000000000000000000000000000000000000002' as Hex;

const refusal = (functionName: string) => new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: [], functionName }) });

/** A chain whose screen answers `status` (0 clean, 1 flagged, 2 unreadable). */
function chain(status: number, registered: boolean, answers: Record<string, unknown> = {}) {
  const seen: { fn: string; args: unknown; block: unknown }[] = [];
  const read = vi.fn(async (q: { functionName: string; args?: unknown; blockNumber?: bigint }) => {
    seen.push({ fn: q.functionName, args: q.args, block: q.blockNumber });
    const all: Record<string, unknown> = { getSanctionsOracle: ORACLE, sanctionsStatus: status, isSanctionsConfirmedFlagged: registered, ...answers };
    if (!(q.functionName in all)) throw refusal(q.functionName);
    return all[q.functionName];
  });
  const simulateContract = vi.fn(async (q: { functionName: string }) => {
    throw refusal(q.functionName);
  });
  const client = { readContract: read, simulateContract, getBlockNumber: async () => 9n, getBlock: async () => ({ timestamp: 1_000n }) } as unknown as PublicClient;
  const own = { chainId: 1, account: ME, sources: [{ client }], read: async (fn: (c: PublicClient) => Promise<unknown>) => ({ value: await fn(client) }) } as never;
  return { client, own, seen, simulateContract };
}

describe('whether this wallet may send a step', () => {
  it('bars a flagged wallet, and in an outage only one confirmed flagged before', () => {
    expect(senderBar('default', 'flagged')).toBe('flagged');
    expect(senderBar('exit', 'flagged')).toBe('flagged');
    expect(senderBar('settle', 'flagged')).toBe('flagged');
    expect(senderBar('default', 'outage')).toBe('outage');
    expect(senderBar('exit', 'outage')).toBe('outage');
  });
  it('leaves a settlement open to every wallet while the screen cannot be read', async () => {
    expect(senderBar('settle', 'outage')).toBeNull();
    await expect(readSenderBar(chain(2, true).client, 'settle', DIAMOND, ME, 9n)).resolves.toBeNull();
  });
  it('bars nobody on an unread standing', () => {
    expect(senderBar('default', 'unknown')).toBeNull();
    expect(senderBar('default', undefined)).toBeNull();
    expect(senderBar('default', null)).toBeNull();
  });
  it('reads the wallet’s own standing at the review’s block', async () => {
    const flagged = chain(1, true);
    await expect(readSenderBar(flagged.client, 'default', DIAMOND, ME, 9n)).resolves.toBe('flagged');
    expect(flagged.seen.every((s) => s.block === 9n)).toBe(true);
    expect(flagged.seen.find((s) => s.fn === 'sanctionsStatus')?.args).toEqual([ME]);
    await expect(readSenderBar(chain(0, false).client, 'default', DIAMOND, ME, 9n)).resolves.toBeNull();
    await expect(readSenderBar(chain(2, true).client, 'default', DIAMOND, ME, 9n)).resolves.toBe('outage');
    await expect(readSenderBar(chain(2, false).client, 'default', DIAMOND, ME, 9n)).resolves.toBeNull();
  });
});

describe('the reviews carry the bar', () => {
  const quote = { loanId: 7n, sell: 10n, calls: [], route: 'found' as const, periodEnd: null };
  it('a default and a period settlement are both judged for their sender', async () => {
    const def = chain(1, true);
    expect((await readRunGate(def.own, DIAMOND, { ...quote, step: 'default' })).senderBar).toBe('flagged');
    const settle = chain(1, true);
    expect((await readRunGate(settle.own, DIAMOND, { ...quote, step: 'settle' })).senderBar).toBe('flagged');
  });
  it('an exit run by a flagged wallet carries the bar and tries no route or dry run', async () => {
    const preview = { set: true, due: true, skip: 0, form: 1, healthFactor: 1n, collateralToSell: 5n, minProceeds: 1n, debtToPay: 1n, calm: 0, waitOff: false, targetUsed: 0n, targetIsLtvCap: false, toleranceBps: 100, notBefore: 0n };
    const c = chain(1, true, {
      getLoanDetails: { principalAsset: LEND, collateralAsset: COLL, assetType: 0, collateralAssetType: 0, status: 0 },
      borrowingOf: 3n,
      previewExit: preview,
      getExitInstruction: { owner: ME, inForce: { form: EXIT_FORM.Close, levelHf: 2n } },
    });
    const r = await readExitReview(c.own, DIAMOND, 7n, EXIT_FORM.Close, 'x', null);
    expect(r.senderBar).toBe('flagged');
    expect(r.quote.route).toBe('not-found');
    expect(c.simulateContract).not.toHaveBeenCalled();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, encodeFunctionResult, toFunctionSelector, type Abi, type AbiFunction, type PublicClient } from 'viem';
import { ExitInstructionFacetABI } from '@vaipakam/contracts/abis';
import { EXIT_FORM, readExitReview } from './exit';
import { readRunGate } from './review';
import { readSenderBar, senderBar } from './sender';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const ORACLE = '0x00000000000000000000000000000000000000ff' as Hex;
const LEND = '0x0000000000000000000000000000000000000001' as Hex;
const COLL = '0x0000000000000000000000000000000000000002' as Hex;

const EXIT = ExitInstructionFacetABI as Abi;
const PREVIEW_EXIT = EXIT.find((e) => e.type === 'function' && e.name === 'previewExit') as AbiFunction;

const refusal = (functionName: string) => new BaseError('refused', { cause: new ContractFunctionRevertedError({ abi: [], functionName }) });

/** A chain whose screen answers `status` (0 clean, 1 flagged, 2 unreadable)
 *  and whose protocol answers `barred` for the wallet. A bar can come
 *  from the wallet or from the source its vault is barred for (VLT-173). */
function chain(status: number, barred: boolean, answers: Record<string, unknown> = {}) {
  const seen: { fn: string; args: unknown; block: unknown }[] = [];
  const read = vi.fn(async (q: { functionName: string; args?: unknown; blockNumber?: bigint }) => {
    seen.push({ fn: q.functionName, args: q.args, block: q.blockNumber });
    const all: Record<string, unknown> = { getSanctionsOracle: ORACLE, sanctionsStatus: status, isSanctionsConfirmedFlagged: false, isRecipientBarred: barred, ...answers };
    if (!(q.functionName in all)) throw refusal(q.functionName);
    return all[q.functionName];
  });
  const simulateContract = vi.fn(async (q: { functionName: string }) => {
    // The close-out preview is a read made by a simulated call.
    if (q.functionName === 'previewAsCloseOut' && answers.previewExit) {
      const data = encodeFunctionResult({ abi: EXIT, functionName: 'previewExit', result: answers.previewExit } as never);
      return { result: [{ ok: true, view_: toFunctionSelector(PREVIEW_EXIT), data }] };
    }
    throw refusal(q.functionName);
  });
  const client = { readContract: read, simulateContract, getBlockNumber: async () => 9n, getBlock: async () => ({ timestamp: 1_000n }) } as unknown as PublicClient;
  const own = { chainId: 1, account: ME, sources: [{ client }], read: async (fn: (c: PublicClient) => Promise<unknown>) => ({ value: await fn(client) }) } as never;
  return { client, own, seen, simulateContract };
}

/** A barred wallet's chain with an exit run due. */
function exitChain(status: number) {
  const preview = { set: true, due: true, skip: 0, form: 1, healthFactor: 1n, collateralToSell: 5n, minProceeds: 1n, debtToPay: 1n, calm: 0, waitOff: false, targetUsed: 0n, toleranceBps: 100, notBefore: 0n, onePriceSource: false };
  return chain(status, true, {
    getLoanDetails: { principalAsset: LEND, collateralAsset: COLL, assetType: 0, collateralAssetType: 0, status: 0 },
    borrowingOf: 3n,
    previewExit: preview,
    getExitInstruction: { owner: ME, inForce: { form: EXIT_FORM.Close, levelHf: 2n } },
  });
}

describe('whether this wallet may send a step', () => {
  it('bars a flagged wallet, and in an outage only one confirmed flagged before', () => {
    expect(senderBar('flagged')).toBe('flagged');
    expect(senderBar('outage')).toBe('outage');
  });
  it('bars nobody on an unread standing', () => {
    expect(senderBar('unknown')).toBeNull();
    expect(senderBar(undefined)).toBeNull();
    expect(senderBar(null)).toBeNull();
  });
  it('reads the wallet’s own standing at the review’s block', async () => {
    const flagged = chain(1, true);
    await expect(readSenderBar(flagged.client, DIAMOND, ME, 9n)).resolves.toBe('flagged');
    expect(flagged.seen.every((s) => s.block === 9n)).toBe(true);
    expect(flagged.seen.find((s) => s.fn === 'sanctionsStatus')?.args).toEqual([ME]);
    await expect(readSenderBar(chain(0, false).client, DIAMOND, ME, 9n)).resolves.toBeNull();
    await expect(readSenderBar(chain(2, true).client, DIAMOND, ME, 9n)).resolves.toBe('outage');
    await expect(readSenderBar(chain(2, false).client, DIAMOND, ME, 9n)).resolves.toBeNull();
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
  it('a settlement follows the same outage rule: only a wallet confirmed flagged before is barred', async () => {
    const at = async (barred: boolean) => (await readRunGate(chain(2, barred).own, DIAMOND, { ...quote, step: 'settle' })).senderBar;
    expect(await at(true)).toBe('outage');
    expect(await at(false)).toBeNull();
  });
  it('a default and an exit run carry a bar that comes from the vault’s declared source, in an outage', async () => {
    expect((await readRunGate(chain(2, true).own, DIAMOND, { ...quote, step: 'default' })).senderBar).toBe('outage');
    const c = exitChain(2);
    expect((await readExitReview(c.own, DIAMOND, 7n, EXIT_FORM.Close, 'x', null)).senderBar).toBe('outage');
    expect(c.simulateContract.mock.calls.map(([q]) => q.functionName)).toEqual(['previewAsCloseOut']);
  });
  it('an exit run by a flagged wallet carries the bar and tries no route or dry run', async () => {
    const c = exitChain(1);
    const r = await readExitReview(c.own, DIAMOND, 7n, EXIT_FORM.Close, 'x', null);
    expect(r.senderBar).toBe('flagged');
    expect(r.quote.route).toBe('not-found');
    expect(c.simulateContract.mock.calls.map(([q]) => q.functionName)).toEqual(['previewAsCloseOut']);
  });
});

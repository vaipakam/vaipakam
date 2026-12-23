/** #3744 — the list comes from the indexer; the amount, the token's holder
 *  and whether a collection would go through come from the chain. */
import { beforeEach, expect, it, vi } from 'vitest';
import { BaseError, ContractFunctionRevertedError, type Address, type PublicClient } from 'viem';
import type { IndexedKeptAmount } from './indexer';

type List = { kept: IndexedKeptAmount[]; truncated: boolean } | null;
const lists = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./indexer', () => ({ fetchKeptOfferAmounts: async (_c: number, h: string) => lists.get(h) ?? null }));

const LISTED = vi.hoisted(() => `0x${'0c'.repeat(20)}`);
vi.mock('./assetTrust', () => ({ isListedToken: (_c: number, a: string) => a === LISTED }));
vi.mock('../contracts/positionNft', () => ({ POSITION_NFT_ABI: [], positionNftForDiamond: () => ({ nft: '0xnft' }) }));

import { copy } from '../content/copy';
import { KEPT_LINES_STEP, readKeptAmounts, type KeptCtx } from './keptOfferAmounts';

const A = `0x${'aa'.repeat(20)}` as Address;
const B = `0x${'bb'.repeat(20)}` as Address;
const TOKEN = `0x${'01'.repeat(20)}` as Address;
const listed = (over: Partial<IndexedKeptAmount> = {}): IndexedKeptAmount => ({
  positionTokenId: '7', offerId: 3, assetKind: 0, asset: TOKEN, tokenId: '0', amount: '999', heldSince: 1, ...over,
});

let held: bigint | Error;
let holder: Address;
let refusal: unknown;
const simulated: unknown[] = [];
const ctx: KeptCtx = {
  diamond: `0x${'d1'.repeat(20)}`,
  wallet: A,
  client: {
    readContract: async (r: { address: string; functionName: string }) => {
      if (r.address === '0xnft') {
        // The read that answers for a retired token too.
        expect(r.functionName).toBe('holderOf');
        return holder;
      }
      if (held instanceof Error) throw held;
      return held;
    },
    simulateContract: async (req: unknown) => {
      simulated.push(req);
      if (refusal) throw refusal;
    },
  } as unknown as PublicClient,
};
const list = (h: Address, value: List) => lists.set(h, value);

beforeEach(() => {
  lists.clear();
  simulated.length = 0;
  held = 40n;
  holder = A;
  refusal = undefined;
});

it('states the contract’s own amount and offers what would go through', async () => {
  list(A, { kept: [listed()], truncated: false });
  const out = await readKeptAmounts(ctx, 1, [A]);
  expect(out!.rows).toMatchObject([{ amount: 40n, holder: A, collect: { kind: 'ready' } }]);
  expect(simulated).toMatchObject([{ account: A, functionName: 'collectOfferRefund', args: [7n, 0, TOKEN, 0n] }]);
});

it('collects a managed account’s amount as the wallet, into that account’s vault', async () => {
  holder = B;
  list(A, { kept: [], truncated: false });
  list(B, { kept: [listed()], truncated: false });
  const out = await readKeptAmounts(ctx, 1, [A, B]);
  expect(out!.rows).toMatchObject([{ holder: B, collect: { kind: 'ready' } }]);
  expect(simulated).toMatchObject([{ account: A }]);
});

it('drops a line already collected, and one whose token moved on', async () => {
  list(A, { kept: [listed()], truncated: false });
  held = 0n;
  expect((await readKeptAmounts(ctx, 1, [A]))!.rows).toEqual([]);
  held = 40n;
  holder = B;
  expect((await readKeptAmounts(ctx, 1, [A]))!.rows).toEqual([]);
});

it('counts a line it could not read, and carries a list cut short', async () => {
  list(A, { kept: [listed()], truncated: true });
  held = new Error('timeout');
  expect(await readKeptAmounts(ctx, 1, [A])).toEqual({ rows: [], unread: 1, notRead: 0, truncated: true });
});

it('answers "could not be checked" when any holder’s list is missing', async () => {
  list(A, { kept: [listed()], truncated: false });
  expect(await readKeptAmounts(ctx, 1, [A, B])).toBeNull();
});

it('offers nothing for an unknown asset kind, a refusal or a failed check', async () => {
  list(A, { kept: [listed({ assetKind: null })], truncated: false });
  expect((await readKeptAmounts(ctx, 1, [A]))!.rows[0].collect.kind).toBe('kind-unknown');
  expect(simulated).toEqual([]);

  list(A, { kept: [listed()], truncated: false });
  refusal = new Error('timeout');
  expect((await readKeptAmounts(ctx, 1, [A]))!.rows[0].collect.kind).toBe('unknown');
  const revert = new ContractFunctionRevertedError({ abi: [], functionName: 'collectOfferRefund' });
  Object.assign(revert, { data: { errorName: 'NotNFTOwner', args: [] } });
  refusal = new BaseError('simulation failed', { cause: revert });
  expect((await readKeptAmounts(ctx, 1, [A]))!.rows[0].collect.kind).toBe('refused');
});

it('reads a bounded number of lines, listed tokens first, and counts the rest', async () => {
  const junk = Array.from({ length: KEPT_LINES_STEP + 10 }, (_, i) => listed({ positionTokenId: String(i + 100) }));
  list(A, { kept: [...junk, listed({ positionTokenId: '7', asset: LISTED })], truncated: false });
  const first = await readKeptAmounts(ctx, 1, [A]);
  expect(first!.rows).toHaveLength(KEPT_LINES_STEP);
  expect(first!.rows[0]).toMatchObject({ positionTokenId: 7n, listed: true });
  expect(first!.rows[1]).toMatchObject({ listed: false });
  expect(first!.notRead).toBe(11);
  expect(await readKeptAmounts(ctx, 1, [A], 2 * KEPT_LINES_STEP)).toMatchObject({ notRead: 0 });
});

it('never shows a token’s own refusal text', async () => {
  list(A, { kept: [listed()], truncated: false });
  const revert = new ContractFunctionRevertedError({ abi: [], functionName: 'collectOfferRefund', message: 'go to example.test' });
  refusal = new BaseError('go to example.test', { cause: revert });
  expect((await readKeptAmounts(ctx, 1, [A]))!.rows[0].collect).toEqual({ kind: 'refused', reason: copy.errors.txFailed });
});

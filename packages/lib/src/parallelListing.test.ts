import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import { LISTING_DIAMOND_ABI, OFFER_CONTEXT_ABI, readParallelListing } from './parallelListing';

const A = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as Address;
const DIAMOND = A(0xd);
const EXECUTOR = A(0xe);
const TOKEN = A(0x20);
const HASH = `0x${'ab'.repeat(32)}` as Hex;
const START = 1_700_000_000n;

const record = (over: { offerId?: bigint; end?: bigint; mode?: number } = {}) =>
  [over.offerId ?? 7n, A(1), HASH, 1n, START, 5_000n, over.end ?? START + 86_400n, TOKEN, over.mode ?? 4, A(2), A(3), A(4), 1, 9n, 1n] as const;

const client = (answer: () => unknown, executor: Address = EXECUTOR, standing: { hash?: Hex; live?: boolean } = {}) =>
  ({
    getBlockNumber: async () => 50n,
    readContract: async (args: { address: Address; functionName: string; args?: readonly unknown[]; blockNumber?: bigint }) => {
      expect(args.blockNumber).toBe(50n);
      if (args.functionName === 'offerListing') {
        expect(args.args).toEqual([7n]);
        return [standing.hash ?? HASH, standing.live ?? true, A(3), 0n, true, 0n];
      }
      if (args.functionName === 'getCollateralListingExecutor') {
        expect(args.address).toBe(DIAMOND);
        return executor;
      }
      expect(args.address).toBe(EXECUTOR);
      expect(args.args).toEqual([HASH]);
      return answer();
    },
  }) as never;

describe('readParallelListing', () => {
  it('gives the price, its token and the end of the listing on this offer', async () => {
    expect(await readParallelListing(client(() => record()), DIAMOND, 7n, HASH)).toEqual({
      kind: 'listed',
      price: 5_000n,
      priceAsset: TOKEN,
      endsAt: START + 86_400n,
      fixedPrice: true,
    });
  });

  it('says when the listing has no end of its own', async () => {
    const out = await readParallelListing(client(() => record({ end: START + 100n * 365n * 86_400n })), DIAMOND, 7n, HASH);
    expect(out).toMatchObject({ kind: 'listed', endsAt: null });
  });

  it('does not call an unknown kind of listing fixed-price', async () => {
    expect(await readParallelListing(client(() => record({ mode: 9 })), DIAMOND, 7n, HASH)).toMatchObject({ fixedPrice: false });
  });

  it('finds nothing for a cleared record, another offer or a chain without listings', async () => {
    expect(await readParallelListing(client(() => record({ offerId: 0n })), DIAMOND, 7n, HASH)).toEqual({ kind: 'not-found' });
    expect(await readParallelListing(client(() => record({ offerId: 8n })), DIAMOND, 7n, HASH)).toEqual({ kind: 'not-found' });
    expect(await readParallelListing(client(() => record(), A(0)), DIAMOND, 7n, HASH)).toEqual({ kind: 'not-found' });
  });

  it('says a recorded listing that no longer stands has ended, and one replaced or taken down is not this one', async () => {
    expect(await readParallelListing(client(() => record(), EXECUTOR, { live: false }), DIAMOND, 7n, HASH)).toEqual({ kind: 'ended' });
    for (const hash of [`0x${'00'.repeat(32)}`, `0x${'cd'.repeat(32)}`] as Hex[])
      expect(await readParallelListing(client(() => record(), EXECUTOR, { hash }), DIAMOND, 7n, HASH)).toEqual({ kind: 'not-found' });
  });

  it('reads the Diamond by its exported interface', () => {
    const types = (e: { inputs: readonly { type: string }[]; outputs: readonly { type: string }[] }) => [e.inputs.map((i) => i.type), e.outputs.map((o) => o.type)];
    const abi = JSON.parse(readFileSync(new URL('../../contracts/src/diamondAbi.json', import.meta.url), 'utf8')) as {
      type: string;
      name?: string;
      inputs: { type: string }[];
      outputs: { type: string }[];
    }[];
    for (const mine of LISTING_DIAMOND_ABI)
      expect(types(abi.find((e) => e.type === 'function' && e.name === mine.name)!)).toEqual(types(mine));
  });

  it('keeps a failed read apart from a missing listing', async () => {
    const failing = client(() => {
      throw new Error('rpc');
    });
    expect(await readParallelListing(failing, DIAMOND, 7n, HASH)).toEqual({ kind: 'unread' });
  });

  it('reads the record in the order the contract declares it', () => {
    const src = readFileSync(new URL('../../../contracts/src/seaport/PrepayTypes.sol', import.meta.url), 'utf8');
    const body = /struct OfferContext \{([\s\S]*?)\n\}/.exec(src)![1].replace(/\/\/.*$/gm, '');
    const fields = [...body.matchAll(/(\w+)\s+(\w+);/g)].map((m) => ({ name: m[2], type: m[1] }));
    expect(OFFER_CONTEXT_ABI[0].outputs.map(({ name, type }) => ({ name, type }))).toEqual(fields);
    expect(src).toMatch(/PREPAY_MODE_PRE_LOAN_FIXED_PRICE = 4;/);
    expect(src).toMatch(/GTC_SEAPORT_END_TIME = 100 \* 365 \* 86400;/);
  });
});

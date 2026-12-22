/**
 * #4537 C4 (Codex #4824 r5) — the lender slices a token refused at the
 * lender's claim: the read that finds them and the receipt reading that
 * states what a claim or a retry moved.
 */
import { describe, expect, it } from 'vitest';
import {
  BaseError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeAbiParameters,
  encodeEventTopics,
  getContractError,
  RpcRequestError,
  type Log,
} from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { readBasketSlices, sliceOutcome, slicesFromLegs } from './basketSlices';

const DIAMOND = '0x00000000000000000000000000000000000000d1' as const;
const OTHER = '0x00000000000000000000000000000000000000d2' as const;
const WETH = '0x00000000000000000000000000000000000000e1' as `0x${string}`;
const WBTC = '0x00000000000000000000000000000000000000e2' as `0x${string}`;
const USDC = '0x00000000000000000000000000000000000000e3' as `0x${string}`;
const VAULT = '0x00000000000000000000000000000000000000f1' as `0x${string}`;

const revert = () =>
  new ContractFunctionExecutionError(
    new ContractFunctionRevertedError({ abi: [], functionName: 'x', data: '0xa9ad62f8' }) as unknown as BaseError,
    { abi: [], functionName: 'x', contractAddress: DIAMOND },
  );

/** A node's passing internal error (-32603), as viem itself reports it. */
const nodeFault = () =>
  getContractError(
    new RpcRequestError({ body: {}, url: 'http://rpc.test', error: { code: -32603, message: 'internal error' } }) as unknown as BaseError,
    { abi: [], functionName: 'x', args: [], address: DIAMOND },
  );

type Reads = Record<string, unknown | (() => unknown)>;
const client = (reads: Reads, blocks: unknown[] = []) =>
  ({
    getBlockNumber: async (o: { cacheTime?: number }) => {
      expect(o).toEqual({ cacheTime: 0 });
      return 50n;
    },
    readContract: async ({ functionName, blockNumber }: { functionName: string; blockNumber?: bigint }) => {
      blocks.push(blockNumber);
      if (!(functionName in reads)) throw new Error(`unexpected read ${functionName}`);
      const r = reads[functionName];
      return typeof r === 'function' ? (r as () => unknown)() : r;
    },
  }) as never;

const leg = (asset: `0x${string}`, amount: bigint) => ({ asset, amount });

describe('slicesFromLegs', () => {
  it('is each leg less the rest held for the borrower, matched by position, zero slices left out', () => {
    expect(
      slicesFromLegs(
        [leg(WETH, 10n), leg(WBTC, 5n), leg(USDC, 7n)],
        [leg(WETH, 4n), leg(WBTC, 5n), leg(USDC, 0n)],
      ),
    ).toEqual([leg(WETH, 6n), leg(USDC, 7n)]);
  });

  it('is unknown when the two reads do not name the same legs', () => {
    expect(slicesFromLegs([leg(WETH, 10n)], [leg(WBTC, 4n)])).toBeNull();
    expect(slicesFromLegs([leg(WETH, 10n)], [])).toBeNull();
  });
});

describe('readBasketSlices', () => {
  it('reads nothing recorded as no slices, and never reads the amounts', async () => {
    expect(await readBasketSlices(client({ basketSlicesRecorded: false }), DIAMOND, 7)).toEqual({ recorded: false });
  });

  it('lists each recorded slice from the leg record less the held rest, all read at one block', async () => {
    const blocks: unknown[] = [];
    const got = await readBasketSlices(
      client({
        basketSlicesRecorded: true,
        getClaimable: { claimed: false },
        getLoanCollateral: [1, [leg(WETH, 10n), leg(WBTC, 5n)]],
        getBasketRestHeld: [[WETH, WBTC], [0n, 2n]],
      }, blocks),
      DIAMOND,
      7,
    );
    expect(blocks).toEqual([50n, 50n, 50n, 50n]);
    expect(got).toEqual({ recorded: true, claimed: false, legs: [leg(WETH, 10n), leg(WBTC, 3n)] });
  });

  it('says whether the lender claim has run, and that it is unknown when the read fails', async () => {
    const answers = {
      basketSlicesRecorded: true,
      getLoanCollateral: [1, [leg(WETH, 10n)]],
      getBasketRestHeld: [[WETH], [0n]],
    };
    const claimed = async (getClaimable: unknown) =>
      readBasketSlices(client({ ...answers, getClaimable } as never), DIAMOND, 7);
    expect(await claimed([WETH, 0n, true])).toMatchObject({ recorded: true, claimed: true });
    expect(await claimed(() => { throw nodeFault(); })).toMatchObject({ recorded: true, claimed: null });
  });

  it('says slices remain with unread amounts when an amount read fails', async () => {
    const got = await readBasketSlices(
      client({
        basketSlicesRecorded: true,
        getLoanCollateral: () => {
          throw new Error('fetch failed');
        },
      }),
      DIAMOND,
      7,
    );
    expect(got).toMatchObject({ recorded: true, legs: null });
  });

  it('says the amounts are unread, never overstated, when the held rest is refused', async () => {
    for (const fail of [revert, nodeFault]) {
      const got = await readBasketSlices(
        client({
          basketSlicesRecorded: true,
          getLoanCollateral: [1, [leg(WETH, 10n)]],
          getBasketRestHeld: () => {
            throw fail();
          },
        }),
        DIAMOND,
        7,
      );
      expect(got).toMatchObject({ recorded: true, legs: null });
    }
  });

  it("reads a node's passing internal error on the record as unconfirmed, never as nothing", async () => {
    expect(
      await readBasketSlices(client({ basketSlicesRecorded: () => { throw nodeFault(); } }), DIAMOND, 7),
    ).toBe('unconfirmed');
  });

  it('reads a Diamond without the view as nothing recorded, and a transport failure as unconfirmed', async () => {
    expect(await readBasketSlices(client({ basketSlicesRecorded: () => { throw revert(); } }), DIAMOND, 7)).toEqual({
      recorded: false,
    });
    expect(
      await readBasketSlices(client({ basketSlicesRecorded: () => { throw new Error('fetch failed'); } }), DIAMOND, 7),
    ).toBe('unconfirmed');
  });
});

function eventLog(address: `0x${string}`, eventName: string, args: Record<string, unknown>): Log {
  const ev = DIAMOND_ABI_VIEM.find((e) => e.type === 'event' && e.name === eventName) as unknown as {
    inputs: { name: string; type: string; indexed?: boolean }[];
  };
  const topics = encodeEventTopics({ abi: DIAMOND_ABI_VIEM, eventName, args } as never);
  const data = encodeAbiParameters(
    ev.inputs.filter((i) => !i.indexed) as never,
    ev.inputs.filter((i) => !i.indexed).map((i) => args[i.name]) as never,
  );
  return { address, topics, data } as unknown as Log;
}

describe('sliceOutcome', () => {
  it('reads the measured arrival of each slice moved and each slice kept, for this loan from the Diamond only', () => {
    const logs = [
      eventLog(DIAMOND, 'BasketSliceHandedOver', { loanId: 7n, asset: WETH, amount: 10n, arrived: 9n, to: VAULT }),
      eventLog(DIAMOND, 'BasketSliceKept', { loanId: 7n, asset: WBTC, amount: 3n }),
      eventLog(DIAMOND, 'BasketSliceKept', { loanId: 8n, asset: USDC, amount: 1n }),
      eventLog(OTHER, 'BasketSliceKept', { loanId: 7n, asset: USDC, amount: 1n }),
    ];
    // Decoded addresses come back checksummed; compare them case-blind.
    const got = sliceOutcome(logs, DIAMOND, 7n);
    const lower = <T extends { asset: string }>(xs: T[]) => xs.map((x) => ({ ...x, asset: x.asset.toLowerCase() }));
    expect({ handedOver: lower(got.handedOver), kept: lower(got.kept) }).toEqual({
      handedOver: [{ asset: WETH, amount: 10n, arrived: 9n }],
      kept: [leg(WBTC, 3n)],
    });
  });

  it('is empty for a receipt with no slice events', () => {
    expect(sliceOutcome([], DIAMOND, 7n)).toEqual({ handedOver: [], kept: [] });
  });
});

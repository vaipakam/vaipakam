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

type Reads = Record<string, unknown | (() => unknown)>;
const client = (reads: Reads) =>
  ({
    readContract: async ({ functionName }: { functionName: string }) => {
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

  it('takes nothing off a leg whose held entry names another asset', () => {
    expect(slicesFromLegs([leg(WETH, 10n)], [leg(WBTC, 4n)])).toEqual([leg(WETH, 10n)]);
  });
});

describe('readBasketSlices', () => {
  it('reads nothing recorded as no slices, and never reads the amounts', async () => {
    expect(await readBasketSlices(client({ basketSlicesRecorded: false }), DIAMOND, 7)).toEqual({ recorded: false });
  });

  it('lists each recorded slice from the leg record less the held rest', async () => {
    const got = await readBasketSlices(
      client({
        basketSlicesRecorded: true,
        getLoanCollateral: [1, [leg(WETH, 10n), leg(WBTC, 5n)]],
        getBasketRestHeld: [[WETH, WBTC], [0n, 2n]],
      }),
      DIAMOND,
      7,
    );
    expect(got).toEqual({ recorded: true, legs: [leg(WETH, 10n), leg(WBTC, 3n)] });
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
    expect(got).toEqual({ recorded: true, legs: null });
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
      handedOver: [{ asset: WETH, arrived: 9n }],
      kept: [leg(WBTC, 3n)],
    });
  });

  it('is empty for a receipt with no slice events', () => {
    expect(sliceOutcome([], DIAMOND, 7n)).toEqual({ handedOver: [], kept: [] });
  });
});

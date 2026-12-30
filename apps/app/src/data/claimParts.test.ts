import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, type Log, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { claimLeftParts } from './claimParts';
import { readWaitingPayments } from './waitingPayments';

const DIAMOND = '0x00000000000000000000000000000000000000d1';
const USDC = '0x00000000000000000000000000000000000000c1';
const ALICE = '0x00000000000000000000000000000000000000a1';
const BOB = '0x00000000000000000000000000000000000000b1';
const ZERO = '0x0000000000000000000000000000000000000000';

function kept(loanId: bigint, lenderSide: boolean, address: string = DIAMOND): Log {
  return {
    address,
    topics: encodeEventTopics({ abi: DIAMOND_ABI_VIEM, eventName: 'ClaimPartKept', args: { loanId, lenderSide } } as never),
    data: encodeAbiParameters([{ type: 'uint8' }, { type: 'address' }, { type: 'uint256' }], [1, USDC, 5n]),
  } as unknown as Log;
}

describe('claimLeftParts', () => {
  it('counts a part kept for this loan and side, from the Diamond only', () => {
    expect(claimLeftParts([kept(7n, true)], DIAMOND, 7n, true)).toBe(true);
    expect(claimLeftParts([kept(7n, false)], DIAMOND, 7n, true)).toBe(false);
    expect(claimLeftParts([kept(8n, true)], DIAMOND, 7n, true)).toBe(false);
    expect(claimLeftParts([kept(7n, true, USDC)], DIAMOND, 7n, true)).toBe(false);
    expect(claimLeftParts([], DIAMOND, 7n, true)).toBe(false);
  });
});

describe('readWaitingPayments', () => {
  const chain = (rows: Record<string, bigint>, count: bigint) =>
    ({
      readContract: async ({ args }: { args: readonly [bigint, string] }) => {
        const amount = rows[args[1].toLowerCase()];
        return [{ payer: amount ? args[1] : ZERO, asset: USDC, amount: amount ?? 0n }, count];
      },
    }) as unknown as PublicClient;

  it('asks for no payers when the chain counts none', async () => {
    const payers = async () => {
      throw new Error('not asked');
    };
    expect(await readWaitingPayments(chain({}, 0n), DIAMOND, 7, payers)).toEqual({ count: 0, legs: [] });
  });

  it('keeps only payers the chain confirms, once each, and the chain’s own count', async () => {
    const got = await readWaitingPayments(chain({ [ALICE]: 5n }, 2n), DIAMOND, 7, async () => [ALICE, ALICE, BOB, 'x']);
    expect(got).toMatchObject({ count: 2, legs: [{ amount: 5n, asset: USDC }] });
  });

  it('is unconfirmed when the node cannot answer', async () => {
    const down = { readContract: async () => { throw new Error('fetch failed'); } } as unknown as PublicClient;
    expect(await readWaitingPayments(down, DIAMOND, 7, async () => [])).toBe('unconfirmed');
  });
});

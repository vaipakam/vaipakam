import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Log } from 'viem';
import { healthKnownAfterTopUp } from './collateralAdded';

const DIAMOND = '0x00000000000000000000000000000000000000D1' as const;
const OTHER = '0x00000000000000000000000000000000000000d2' as const;
const BORROWER = '0x00000000000000000000000000000000000000a1' as const;
const ABI = parseAbi([
  'event CollateralAdded(uint256 indexed loanId, address indexed borrower, uint256 amountAdded, uint256 newCollateralAmount, uint256 newHf, uint256 newLtv)',
]);

const added = (loanId: bigint, newHf: bigint, newLtv: bigint, address: string = DIAMOND): Log =>
  ({
    address,
    topics: encodeEventTopics({
      abi: ABI,
      eventName: 'CollateralAdded',
      args: { loanId, borrower: BORROWER },
    }),
    data: encodeAbiParameters(
      [{ type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
      [5n, 15n, newHf, newLtv],
    ),
  }) as unknown as Log;

const HF = 2n * 10n ** 18n;

describe('healthKnownAfterTopUp', () => {
  it('is known when the event carries both figures', () => {
    expect(healthKnownAfterTopUp([added(7n, HF, 4_000n)], DIAMOND.toLowerCase() as `0x${string}`, 7n)).toBe(true);
  });

  it('is unknown when either figure is 0', () => {
    expect(healthKnownAfterTopUp([added(7n, 0n, 0n)], DIAMOND, 7n)).toBe(false);
    expect(healthKnownAfterTopUp([added(7n, HF, 0n)], DIAMOND, 7n)).toBe(false);
    expect(healthKnownAfterTopUp([added(7n, 0n, 4_000n)], DIAMOND, 7n)).toBe(false);
  });

  it('reads neither another loan’s event nor another contract’s', () => {
    expect(healthKnownAfterTopUp([added(8n, HF, 4_000n)], DIAMOND, 7n)).toBe(false);
    expect(healthKnownAfterTopUp([added(7n, HF, 4_000n, OTHER)], DIAMOND, 7n)).toBe(false);
  });
});

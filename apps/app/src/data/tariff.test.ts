/** What a loan's parties paid at its start stays known after an extension. */
import { describe, expect, it } from 'vitest';
import { encodeAbiParameters, encodeEventTopics, pad, toHex } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { FEE_MODE_FULL, FEE_MODE_HOLD_ONLY, FEE_MODE_NONE, readFeeEntitlement, tariffWasPaid } from './tariff';

const DIAMOND = '0xd1a0000000000000000000000000000000000000' as const;
const LOAN = 9;

const stamped = (lenderTariffPaid: bigint) => ({
  address: DIAMOND,
  topics: encodeEventTopics({ abi: DIAMOND_ABI_VIEM, eventName: 'FeeEntitlementStamped', args: { loanId: BigInt(LOAN) } } as never),
  data: encodeAbiParameters(
    [{ type: 'uint8' }, { type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }, { type: 'uint256' }],
    [FEE_MODE_NONE, FEE_MODE_FULL, 0n, lenderTariffPaid, 5n, 0n],
  ),
  blockNumber: toHex(100),
  blockHash: pad('0x1'),
  transactionHash: pad('0x2'),
  transactionIndex: '0x0',
  logIndex: '0x0',
  removed: false,
});

function client(lenderMode: number, lenderTariffPaid: bigint, logs: unknown[] | Error) {
  const asked: unknown[] = [];
  return {
    asked,
    readContract: async () => ({
      borrowerMode: FEE_MODE_NONE,
      lenderMode,
      openDays: 30,
      borrowerTariffPaid: 0n,
      lenderTariffPaid,
      cStarOpen: 5n,
    }),
    request: async (r: { params: unknown[] }) => {
      asked.push(r.params[0]);
      if (logs instanceof Error) throw logs;
      return logs;
    },
  };
}
const read = (c: ReturnType<typeof client>, startBlock: number | undefined = 100) =>
  readFeeEntitlement(c as never, DIAMOND, LOAN, startBlock);

describe('what the lender paid at the start', () => {
  it('is read from the opening block once an extension ended the plan', async () => {
    const c = client(FEE_MODE_NONE, 0n, [stamped(7n)]);
    const fe = await read(c);
    expect(fe).toMatchObject({ lenderMode: FEE_MODE_NONE, lenderTariffPaid: 0n, lenderPaidAtOpen: 7n });
    expect(tariffWasPaid(fe)).toBe(true);
    expect(c.asked).toMatchObject([{ fromBlock: '0x64', toBlock: '0x64' }]);
  });

  it('is nothing for a lender that never paid', async () => {
    const fe = await read(client(FEE_MODE_NONE, 0n, [stamped(0n)]));
    expect(tariffWasPaid(fe)).toBe(false);
  });

  it('is not known without the opening block, its record or an answer', async () => {
    for (const fe of [
      await read(client(FEE_MODE_NONE, 0n, [stamped(7n)]), 0),
      await read(client(FEE_MODE_NONE, 0n, [])),
      await read(client(FEE_MODE_NONE, 0n, new Error('rpc down'))),
    ]) {
      expect(fe.lenderPaidAtOpen).toBeNull();
      expect(tariffWasPaid(fe)).toBeNull();
    }
  });

  it('needs no second read while the record is as it opened', async () => {
    const full = client(FEE_MODE_FULL, 7n, new Error('not asked'));
    expect((await read(full)).lenderPaidAtOpen).toBe(7n);
    const hold = client(FEE_MODE_HOLD_ONLY, 0n, new Error('not asked'));
    expect(tariffWasPaid(await read(hold))).toBe(false);
    expect([...full.asked, ...hold.asked]).toEqual([]);
  });
});

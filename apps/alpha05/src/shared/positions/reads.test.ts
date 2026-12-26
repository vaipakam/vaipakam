import { describe, expect, it } from 'vitest';
import type { PublicClient } from 'viem';
import { LOAN_STATUS_DEFAULTED, LOAN_STATUS_FALLBACK_PENDING, ASSET_ERC20 } from './model';
import { readPositionBook } from './reads';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;

/** One held position token: which loan, which side, who the protocol
 *  recorded for that side, and the loan's status. */
interface Held {
  loanId: bigint;
  side: 'lender' | 'borrower';
  recorded: Hex;
  status: number;
}

const tokenOf = (loanId: bigint, side: Held['side']) => loanId * 10n + (side === 'borrower' ? 2n : 1n);

function client(held: Held[], claimable: { loanId: bigint; side: Held['side'] }[]): PublicClient {
  return {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      if (functionName === 'getUserPositionLoansPaginated') {
        return [held.map((h) => h.loanId), held.map((h) => tokenOf(h.loanId, h.side)), BigInt(held.length)];
      }
      if (functionName === 'getLoansBatch') {
        return (args[0] as bigint[]).map((id) => {
          const h = held.find((x) => x.loanId === id)!;
          return {
            loan: { id, status: h.status, assetType: ASSET_ERC20, lenderTokenId: tokenOf(id, 'lender'), borrowerTokenId: tokenOf(id, 'borrower') },
            lender: held.find((x) => x.loanId === id && x.side === 'lender')?.recorded ?? OTHER,
            borrower: held.find((x) => x.loanId === id && x.side === 'borrower')?.recorded ?? OTHER,
          };
        });
      }
      if (functionName === 'getUserDashboardClaimables') {
        const side = args[1] ? 'borrower' : 'lender';
        const ids = claimable.filter((c) => c.side === side).map((c) => c.loanId);
        return [ids, ids.map(() => ({})), BigInt(held.length)];
      }
      throw new Error(`unexpected read ${functionName}`);
    },
  } as unknown as PublicClient;
}

const payouts = async (held: Held[], claimable: { loanId: bigint; side: Held['side'] }[]) => {
  const { payouts: p } = await readPositionBook(client(held, claimable), DIAMOND, ME);
  return { rows: p.rows, unlisted: p.unlisted };
};

const received: Held = { loanId: 7n, side: 'lender', recorded: OTHER, status: LOAN_STATUS_DEFAULTED };

describe('payouts of held positions', () => {
  it('lists a received position the dashboard returns once', async () => {
    const p = await payouts([received], [{ loanId: 7n, side: 'lender' }]);
    expect(p.rows).toEqual([{ loanId: 7n, side: 'lender' }]);
    expect(p.unlisted).toEqual([]);
  });

  it('keeps a received position the dashboard does not return', async () => {
    const p = await payouts([received], []);
    expect(p.rows).toEqual([]);
    expect(p.unlisted).toEqual([{ loanId: 7n, side: 'lender' }]);
  });

  it('keeps a received position waiting in the fallback state', async () => {
    const p = await payouts([{ ...received, status: LOAN_STATUS_FALLBACK_PENDING }], []);
    expect(p.unlisted).toEqual([{ loanId: 7n, side: 'lender' }]);
  });

  it('keeps a retry on the wallet’s own lender position that is not listed', async () => {
    const p = await payouts([{ ...received, recorded: ME }], []);
    expect(p.unlisted).toEqual([{ loanId: 7n, side: 'lender' }]);
  });

  it('keeps both sides of one loan as two entries', async () => {
    const borrower: Held = { ...received, side: 'borrower' };
    const p = await payouts([received, borrower], [{ loanId: 7n, side: 'lender' }]);
    expect(p.rows).toEqual([{ loanId: 7n, side: 'lender' }]);
    expect(p.unlisted).toEqual([{ loanId: 7n, side: 'borrower' }]);
  });
});

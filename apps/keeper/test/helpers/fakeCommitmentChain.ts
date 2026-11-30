/**
 * #3734 — a fake chain for the Terms announcement alert and the wallet
 * commitment read: the announcement, each wallet's acceptances and
 * commitments (every paged source paged as the contract pages it), the loans,
 * their caps and the borrowings. It records every multicall, so a test can
 * see what was asked and in how many pages.
 */
import type { BorrowingRead } from '../../src/walletCommitments';

export const NOW = 1_800_000_000;
export const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}`;

export interface WalletState {
  accepted: number[];
  offers?: number;
  /** Each Auto-lend slot's active flag, in order. */
  slots?: boolean[];
  /** Every read of this wallet fails. */
  fail?: boolean;
  /** Position tokens held, in index order: [loanId, tokenId]. A null loan is
   *  a retired token, counted in the balance but listed nowhere. */
  positions?: [number | null, number][];
}

/** A loan's token ids and which due-date caps are switched on. */
export interface LoanState {
  status: number;
  lenderTokenId: number;
  borrowerTokenId: number;
  extendB?: boolean;
  refinance?: boolean;
  extendL?: boolean;
  failCaps?: boolean;
  /** The borrowing the loan was added to last (0 = none). */
  borrowing?: number;
}

/** A borrowing as `getBorrowing` reads it: no instruction unless given. */
export const borrowing = (
  owner: string,
  loans: number[],
  set: Partial<{ topUp: boolean; payInterest: boolean; repayAtDue: boolean; exit: number; pendingExit: number; pendingExtend: boolean }> = {},
): BorrowingRead => ({
  owner,
  instructions: { topUpTriggerHf: set.topUp ? 1_200_000_000_000_000_000n : 0n, payInterest: set.payInterest ?? false, repayAtDue: set.repayAtDue ?? false },
  exitLive: { form: set.exit ?? 0 },
  exitPending: { form: set.pendingExit ?? 0 },
  exitPendingAt: set.pendingExit ? BigInt(NOW + 3600) : 0n,
  extendCapsPending: { enabled: set.pendingExtend ?? false },
  extendCapsPendingAt: set.pendingExtend ? BigInt(NOW + 3600) : 0n,
  countedLoans: loans.map(BigInt),
});

export interface FakeChain {
  announcement?: readonly [number, string, bigint, number, boolean] | 'throw';
  wallets: Record<string, WalletState>;
  inForce?: Record<number, bigint>;
  loans?: Record<string, LoanState>;
  borrowings?: Record<string, BorrowingRead>;
}

type Call = { functionName: string; args: readonly unknown[] };

export function fakeClient(chain: FakeChain) {
  const calls: Call[] = [];
  const ok = (result: unknown) => ({ status: 'success', result });
  const fail = { status: 'failure', error: new Error('reverted') };
  return {
    calls,
    async readContract({ functionName, args }: { functionName: string; args?: readonly unknown[] }) {
      if (functionName === 'getAnnouncedTos') {
        if (chain.announcement === 'throw') throw new Error('rpc down');
        return chain.announcement ?? [5, '0x', BigInt(NOW + 86_400), 4, false];
      }
      if (functionName === 'getTosVersionInForceAt') return chain.inForce?.[Number(args![0])] ?? 0n;
      throw new Error(`unexpected ${functionName}`);
    },
    // Like viem's chainless client: no `multicallAddress`, no read. A read
    // that bypasses the keeper's batch helper fails here as it would live.
    async multicall({ contracts, multicallAddress }: { contracts: Call[]; multicallAddress?: string }) {
      if (!multicallAddress) throw new Error('multicallAddress is required');
      calls.push(...contracts);
      return contracts.map((c) => {
        if (c.functionName === 'getBorrowing') {
          const b = chain.borrowings?.[String(c.args[0])];
          return b === undefined ? fail : ok(b);
        }
        const loan = chain.loans?.[String(c.args[0])];
        if (c.functionName === 'getLoanDetails') {
          return loan ? ok({ status: loan.status, lenderTokenId: BigInt(loan.lenderTokenId), borrowerTokenId: BigInt(loan.borrowerTokenId) }) : fail;
        }
        if (c.functionName === 'borrowingOf') return loan ? ok(BigInt(loan.borrowing ?? 0)) : fail;
        const caps = { getAutoExtendBorrowerCaps: 'extendB', getAutoRefinanceCaps: 'refinance', getAutoExtendLenderCaps: 'extendL' } as const;
        if (c.functionName in caps) {
          if (!loan || loan.failCaps) return fail;
          return ok({ enabled: loan[caps[c.functionName as keyof typeof caps]] ?? false });
        }
        const w = chain.wallets[String(c.args[0]).toLowerCase()];
        if (!w || w.fail) return fail;
        if (c.functionName === 'getUserAcceptedTosVersions') return ok(w.accepted);
        if (c.functionName === 'getUserActiveOffers') return ok(Array.from({ length: w.offers ?? 0 }, (_, i) => BigInt(i + 1)));
        const offset = Number(c.args[1]);
        const limit = Number(c.args[2]);
        if (c.functionName === 'getLenderIntentsByOwner') {
          const s = w.slots ?? [];
          return ok([s.slice(offset, offset + limit).map((active) => ({ active })), BigInt(s.length)]);
        }
        if (c.functionName === 'getUserPositionLoansPaginated') {
          const page = (w.positions ?? []).slice(offset, offset + limit).filter(([l]) => l !== null) as [number, number][];
          return ok([page.map(([l]) => BigInt(l)), page.map(([, tk]) => BigInt(tk)), BigInt((w.positions ?? []).length)]);
        }
        throw new Error(`unexpected ${c.functionName}`);
      });
    },
  };
}

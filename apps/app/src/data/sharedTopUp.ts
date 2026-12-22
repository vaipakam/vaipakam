/**
 * #4534 — the shared top-up of a borrowing (one owner's group of loans): the
 * owner's setting that lets the collateral top-up walk move spare collateral
 * from one of their loans to another in the same borrowing, inside the owner's
 * own vault (a lien moves, no token moves).
 *
 * Two readers, one read:
 *   - the borrowing's OWNER sees the setting as stored and in force, the
 *     network's switch, the lowest keep level allowed now, and whether a
 *     change waits their protection delay;
 *   - the loan's LENDER sees `sharedTopUpCoverOf(loanId)`: whether the loan's
 *     collateral may move to the borrower's other loans, and the lowest
 *     health factor it may fall to that way (a waiting change counts from when
 *     it waits, so the lender sees the lowest level the loan may reach).
 *
 * Trust rules: a Diamond that does not route the shared top-up reads as
 * `unsupported` (said, never drawn as "off"); any other failed read is
 * `unknown`, never "off". Every figure is read at one block, and that block's
 * time is the clock a waiting change is compared against.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { readSharedTopUpWith, type SharedTopUpState } from '@vaipakam/lib/sharedTopUpView';
import { useActiveChain } from '../chain/useActiveChain';
import { freshData } from '../lib/freshData';
import { isFunctionDoesNotExistRevert } from '../contracts/preflights';

export {
  floorInput,
  ownerStatus,
  parseHf,
  setWaits,
  type OwnerStatus,
  type SharedCover,
  type SharedSetting,
  type SharedTopUpRaw,
  type SharedTopUpState,
} from '@vaipakam/lib/sharedTopUpView';

type Ctx = { client: PublicClient; diamond: Address };

/** Reads every figure at one block. */
export async function readSharedTopUp(ctx: Ctx, loanId: number): Promise<SharedTopUpState> {
  const blockNumber = await ctx.client.getBlockNumber();
  return readSharedTopUpWith(
    {
      read: <T,>(functionName: string, args: readonly unknown[] = []) =>
        ctx.client.readContract({
          address: ctx.diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: functionName as never,
          args: args as never,
          blockNumber,
        }) as Promise<T>,
      blockTime: async () => (await ctx.client.getBlock({ blockNumber })).timestamp,
      isMissing: isFunctionDoesNotExistRevert,
    },
    BigInt(loanId),
  );
}

export const sharedTopUpQueryKey = (chainId: number, loanId: number) => ['sharedTopUp', chainId, loanId] as const;

export function useSharedTopUp(loanId: number, enabled: boolean) {
  const { readChain } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: sharedTopUpQueryKey(readChain.chainId, loanId),
    enabled: enabled && Boolean(client),
    // A waiting change applies on chain time, so a waiting card is read again.
    refetchInterval: (query: { state: { data?: SharedTopUpState } }) => {
      const d = query.state.data;
      if (d?.kind === 'ready' && d.view.pendingAt !== 0n) return 30_000;
      return d?.kind === 'unknown' ? 60_000 : false;
    },
    queryFn: async (): Promise<SharedTopUpState> => {
      try {
        return await readSharedTopUp({ client: client as PublicClient, diamond: readChain.diamondAddress as Address }, loanId);
      } catch {
        return { kind: 'unknown' };
      }
    },
  });
  return { ...q, data: freshData(q) };
}

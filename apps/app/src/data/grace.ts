/**
 * UX-004 — an open loan's grace window, surfaced to the UI. It was
 * previously read only at repay-submit time, so a past-due borrower
 * could never see how long they had before liquidation became
 * possible.
 *
 * A loan is held to the grace schedule it recorded when it opened, never to
 * the one in force for new loans, so the window is read for the LOAN. Its
 * term can still change (an extension), which the key follows.
 */
import { useQuery } from '@tanstack/react-query';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { readLoanGraceSecondsLive } from '../contracts/preflights';
import { idleAware } from '../lib/idle';

export function useGraceSeconds(
  loan:
    | {
        loanId: number;
        durationDays: number;
        /** The loan's schedule number, when a live read of it is at hand; a
         *  served row carries none, and it is then read here. */
        graceSchedule?: number;
      }
    | undefined,
) {
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  return useQuery({
    // The number is not part of the key: it never changes for a loan.
    queryKey: ['graceSeconds', readChain.chainId, loan?.loanId, loan?.durationDays],
    enabled: loan !== undefined && Boolean(publicClient),
    staleTime: 5 * 60 * 1000,
    refetchInterval: idleAware(10 * 60 * 1000),
    queryFn: async () => {
      const { loanId, durationDays, graceSchedule } = loan!;
      const number =
        graceSchedule ??
        Number(
          (
            (await publicClient!.readContract({
              address: readChain.diamondAddress,
              abi: DIAMOND_ABI_VIEM,
              functionName: 'getLoanDetails',
              args: [BigInt(loanId)],
            })) as { graceSchedule: number }
          ).graceSchedule,
        );
      return readLoanGraceSecondsLive({
        publicClient: publicClient!,
        diamondAddress: readChain.diamondAddress,
        loan: { durationDays: BigInt(durationDays), graceSchedule: number },
      });
    },
  });
}

/** "2d 4h" / "5h 12m" / "under a minute" — for grace countdowns. */
export function formatRemaining(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

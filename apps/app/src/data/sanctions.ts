/**
 * The wallet screens the app asks before a step, and the hooks and live
 * checks every surface shares. The contract has two rules, and so does this
 * module; a step uses the one its entry point asks:
 *
 * - THE OPENING SCREEN ({@link assertMayOpenLive}): offers, accepts, matches,
 *   signed offers, new money into a vault, adoptions, lending slots, service
 *   deposits, and turning on a setting that commits the wallet to more. The
 *   contract refuses a flagged party, and refuses everyone while a list it
 *   asks can't be read. The app refuses the same two, and also refuses when
 *   its own read fails: an approval must not be paid for on a guess.
 * - THE BAR ({@link assertRecipientNotBarredLive}): every other step —
 *   withdrawing, claiming, repaying, closing out, moving a position, rewards,
 *   funding a reserve. The contract lets these through when the list can't be
 *   read, except for a wallet it confirmed flagged earlier. A failed read here
 *   doesn't stop the step; the contract screens it itself.
 *
 * Each screen's readiness is false until its own first read settles, and write
 * flows hold their checklist pending until then, so a flagged wallet never
 * signs an approval before the answer is in. A step waits for the screen it
 * uses and never for the other one.
 *
 * The full banner copy is shown ONLY to a flagged wallet — never on
 * marketing surfaces (retail-deploy policy in CLAUDE.md).
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import {
  keepLastAnswers,
  readOpeningScreen,
  readRecipientBarred,
  readSanctionsSnapshot,
  takeAnswer,
  type OpeningScreen,
  type SanctionsSnapshot,
  type SanctionsSource,
} from './sanctionsSource';

export { readRecipientBarred };

export interface SanctionsState {
  /** The wallet is refused in every step that opens nothing. */
  barred: boolean;
  /** Whether the bar has ever answered; `barred` is false while it hasn't. */
  barRead: boolean;
  /** True once the bar's own read settled (or no wallet is connected). */
  barReady: boolean;
  /** The opening screen's answer; `unread` while none has ever arrived. */
  opening: OpeningScreen | 'unread';
  /** True once the opening screen's own read settled (or no wallet is
   *  connected). */
  openingReady: boolean;
  /** Why the wallet is flagged, read at the same block as the flag itself
   *  (#2439); empty when it is not flagged or no answer has arrived yet. */
  reasons: SanctionsSource[];
}

/** How often the check re-reads, flagged or not. A flag can be added (an
 *  operator flags the wallet or the sender it declared during recovery) or
 *  cleared (an operator clears it, a list's provider delists it), and the
 *  banner and every blocked action hang off this answer, so it is re-read on
 *  this cycle rather than held until a reload. */
export const SANCTIONS_REFRESH_MS = 30_000;

/** THE sanctions check — one query, one cache entry, one refresh cycle and
 *  one error policy for both screens and the explanation alike. They are read
 *  together at one block ({@link readSanctionsSnapshot}), so the banner can
 *  never show a flag with an explanation from another moment, nor outlive or
 *  lag a flag that changed. Each answer stands on its own read: it is shown the
 *  moment it arrives, and one that fails keeps that answer as it was and leaves
 *  the other fresh. */
export function useSanctionsCheck(): SanctionsState {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  const queryClient = useQueryClient();
  const queryKey = ['sanctions', readChain.chainId, address?.toLowerCase()];

  const { data, isFetched } = useQuery({
    queryKey,
    enabled: Boolean(address) && Boolean(publicClient),
    staleTime: SANCTIONS_REFRESH_MS,
    refetchInterval: SANCTIONS_REFRESH_MS,
    // A failed read settles the check at once (no retry delay before `ready`)
    // and is retried on the next cycle instead.
    retry: false,
    // A failed read never overwrites an answer: a refresh that reads neither
    // throws, and one that reads only one keeps the other as the contract last
    // gave it (a known flag stays up through an outage; nothing is read as a
    // delisting).
    queryFn: async ({ signal }) => {
      const next = await readSanctionsSnapshot(publicClient!, readChain.diamondAddress, address!, (answer) => {
        if (!signal.aborted) queryClient.setQueryData<SanctionsSnapshot>(queryKey, (last) => takeAnswer(last, answer));
      });
      return keepLastAnswers(queryClient.getQueryData<SanctionsSnapshot>(queryKey), next);
    },
  });

  // A published answer marks the query fetched while the other still runs, so
  // with data each answer speaks for itself; with none, a failed query has
  // settled both.
  const settled = (answer: unknown) => (data ? answer !== undefined : isFetched);
  if (!address) {
    return { barred: false, barRead: true, barReady: true, opening: 'clean', openingReady: true, reasons: [] };
  }
  return {
    barred: data?.barred ?? false,
    barRead: typeof data?.barred === 'boolean',
    barReady: settled(data?.barred),
    opening: data?.opening ?? 'unread',
    openingReady: settled(data?.opening),
    reasons: data?.reasons ?? [],
  };
}

/** What an opening flow says when the wallet may not open now; null when it
 *  may, or while the first check is still running. */
export function openingNotice(s: Pick<SanctionsState, 'opening' | 'openingReady'>): string | null {
  if (!s.openingReady) return null;
  switch (s.opening) {
    case 'clean':
      return null;
    case 'flagged':
      return copy.sanctions.line2;
    case 'unavailable':
      return copy.errors.openingScreenUnavailable;
    case 'unread':
      return copy.checks.sanctionsUnread;
  }
}

/** The bar alone, for a surface that opens nothing. `known` is false while no
 *  answer has EVER arrived — a first read that failed settles `ready` (the
 *  button stays open, the contract decides) but must not be described as
 *  "ready to claim" (security review of #2489): the copy says only "set
 *  aside". */
export function useRecipientBarCheck(): { barred: boolean; ready: boolean; known: boolean } {
  const { barred, barRead, barReady } = useSanctionsCheck();
  return { barred, ready: barReady, known: barRead };
}

/** LIVE submit-time re-read of the bar; throws the user-facing message when
 *  the wallet is barred. The hook re-reads every {@link SANCTIONS_REFRESH_MS},
 *  so a wallet flagged inside that window would still see enabled buttons.
 *  `failClosed` refuses a failed read too, for a flow whose every pre-check
 *  must have answered. */
export async function assertRecipientNotBarredLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  wallet: `0x${string}`,
  opts?: { failClosed?: boolean },
): Promise<void> {
  let barred = false;
  try {
    barred = await readRecipientBarred(publicClient, diamondAddress, wallet);
  } catch {
    if (opts?.failClosed) throw new Error(copy.errors.sanctionsCheckRetry);
  }
  if (barred) throw new Error(copy.errors.sanctionsBlocked);
}

/** The opening screen could not be read, by the contract or by this app: a
 *  passing condition, unlike a flag. */
class OpeningUnread extends Error {}

export function isOpeningUnread(err: Error): boolean {
  return err instanceof OpeningUnread;
}

async function assertScreenOpen(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  party: `0x${string}`,
  flaggedText: string,
): Promise<void> {
  let screen: OpeningScreen;
  try {
    screen = await readOpeningScreen(publicClient, diamondAddress, party);
  } catch {
    throw new OpeningUnread(copy.errors.sanctionsCheckRetry);
  }
  if (screen === 'unavailable') throw new OpeningUnread(copy.errors.openingScreenUnavailable);
  if (screen === 'flagged') throw new Error(flaggedText);
}

/** LIVE submit-time opening screen of the connected wallet. Call it in an
 *  opening flow BEFORE any signature or approval; throws the user-facing
 *  message unless the wallet passes. */
export function assertMayOpenLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  wallet: `0x${string}`,
): Promise<void> {
  return assertScreenOpen(publicClient, diamondAddress, wallet, copy.errors.openingBlocked);
}

/** The same screen for the other party the step opens for. */
export function assertCounterpartyMayOpenLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  party: `0x${string}`,
): Promise<void> {
  return assertScreenOpen(publicClient, diamondAddress, party, copy.match.counterpartyBlocked);
}

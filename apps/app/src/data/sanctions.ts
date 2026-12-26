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
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import {
  readFlagReasons,
  readOpeningScreen,
  readRecipientBarred,
  type OpeningScreen,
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
  /** Why the wallet is flagged (#2439); empty when it is not flagged or no
   *  explanation has arrived yet. */
  reasons: SanctionsSource[];
}

/** How often the check re-reads, flagged or not. A flag can be added (an
 *  operator flags the wallet or the sender it declared during recovery) or
 *  cleared (an operator clears it, a list's provider delists it), and the
 *  banner and every blocked action hang off this answer, so it is re-read on
 *  this cycle rather than held until a reload. */
export const SANCTIONS_REFRESH_MS = 30_000;

/** THE sanctions check. Each screen is its own query, with its own readiness
 *  and its own refresh cycle, so one that is slow or failing never holds back
 *  the other, on the first read or on any later one. The explanation is a third
 *  query, read only while a screen flags the wallet and dropped when none does,
 *  so an earlier flag's reason is never shown for a later one.
 *
 *  A failed read settles its screen at once (no retry delay before ready), is
 *  tried again on the next cycle, and never overwrites the answer the contract
 *  last gave: a known flag stays up through an outage, and nothing is read as a
 *  delisting. */
export function useSanctionsCheck(): SanctionsState {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const key = ['sanctions', readChain.chainId, address?.toLowerCase()];
  const connected = Boolean(address) && Boolean(publicClient);
  const cycle = { staleTime: SANCTIONS_REFRESH_MS, refetchInterval: SANCTIONS_REFRESH_MS, retry: false } as const;

  const bar = useQuery({
    ...cycle,
    queryKey: [...key, 'bar'],
    enabled: connected,
    queryFn: () => readRecipientBarred(publicClient!, readChain.diamondAddress, address!),
  });
  const screen = useQuery({
    ...cycle,
    queryKey: [...key, 'opening'],
    enabled: connected,
    queryFn: () => readOpeningScreen(publicClient!, readChain.diamondAddress, address!),
  });
  const flagged = bar.data === true || screen.data === 'flagged';
  const why = useQuery({
    ...cycle,
    queryKey: [...key, 'why', flagged],
    enabled: connected && flagged,
    gcTime: 0,
    queryFn: () => readFlagReasons(publicClient!, readChain.diamondAddress, address!),
  });

  if (!address) {
    return { barred: false, barRead: true, barReady: true, opening: 'clean', openingReady: true, reasons: [] };
  }
  return {
    barred: bar.data ?? false,
    barRead: bar.data !== undefined,
    barReady: bar.isFetched,
    opening: screen.data ?? 'unread',
    openingReady: screen.isFetched,
    reasons: !flagged ? [] : (why.data ?? (why.isError ? ['unknown'] : [])),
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

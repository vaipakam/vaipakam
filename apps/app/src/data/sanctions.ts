/**
 * Sanctions screening read — `ProfileFacet.isSanctionedAddress(who)`.
 * FAIL-OPEN when it has NO ANSWER (matches the contract's posture: no
 * oracle configured or oracle outage → not flagged), though a failed
 * refresh keeps the last answer it had, and NOT fail-open on
 * LOADING: `ready` is false until the read settles, and write flows
 * hold their checklist pending — otherwise a genuinely flagged wallet
 * could sign an approval in the pre-read window and only then hit the
 * contract's SanctionedAddress revert.
 *
 * The full banner copy is shown ONLY to a flagged wallet — never on
 * marketing surfaces (retail-deploy policy in CLAUDE.md).
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import { readSanctionsSnapshot, type SanctionsSource } from './sanctionsSource';

export interface SanctionsState {
  flagged: boolean;
  /** True once the check settled (or no wallet is connected). */
  ready: boolean;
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
 *  one error policy for the flag and its explanation alike. They are read
 *  together at one block ({@link readSanctionsSnapshot}), so the banner can
 *  never show a flag with an explanation from another moment, nor outlive or
 *  lag a flag that changed. */
export function useSanctionsCheck(): SanctionsState {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  const { data, isFetched } = useQuery({
    queryKey: ['sanctions', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(publicClient),
    staleTime: SANCTIONS_REFRESH_MS,
    refetchInterval: SANCTIONS_REFRESH_MS,
    // A failed read settles the check at once (no retry delay before `ready`)
    // and is retried on the next cycle instead.
    retry: false,
    // A failed flag read THROWS rather than answering `false`, so it never
    // overwrites an answer: a failed refresh keeps the last answer the oracle
    // gave (a known flag stays up through an outage; nothing is read as a
    // delisting), and only a check that has never been answered falls open.
    queryFn: () => readSanctionsSnapshot(publicClient!, readChain.diamondAddress, address!),
  });

  if (!address) return { flagged: false, ready: true, reasons: [] };
  // Fail open on ERRORS only: no answer yet after a settled (failed) read.
  return { flagged: data?.flagged ?? false, ready: isFetched, reasons: data?.reasons ?? [] };
}

/** The reward claims' bar (#1566), and the sender's bar on a default (#4537)
 *  and an interest settlement (#4944 r7): `ProfileFacet.isRecipientBarred(who)` —
 *  flagged now, OR carrying a committed flag (the #1123 marker), its own or
 *  its declared sender's, while the oracle is unreachable. Both reward claim entries refuse exactly this
 *  predicate, so the reward surfaces read it rather than the plain oracle
 *  answer (Codex #2489 r8): during an outage the plain read falls open for a
 *  MARKED wallet whose claim reverts deterministically, and the set-aside
 *  balance was described as ready. Still fail-open for an UNMARKED wallet in
 *  an outage, exactly as the contract is. */
export async function readRecipientBarred(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  wallet: `0x${string}`,
): Promise<boolean> {
  return (await publicClient.readContract({
    address: diamondAddress,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'isRecipientBarred',
    args: [wallet],
  })) as boolean;
}

/** The cached bar check for those surfaces (same cadence and
 *  error policy as {@link useSanctionsCheck}: a failed refresh keeps its last
 *  answer, only a never-answered check falls open). `known` is false while no
 *  answer has EVER arrived — a first read that failed settles `ready` (the
 *  button stays fail-open, the contract decides) but must not be described as
 *  "ready to claim" (security review of #2489): the copy says only "set aside". */
export function useRecipientBarCheck(): { barred: boolean; ready: boolean; known: boolean } {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const { data, isFetched } = useQuery({
    queryKey: ['rewardBar', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(address) && Boolean(publicClient),
    staleTime: SANCTIONS_REFRESH_MS,
    refetchInterval: SANCTIONS_REFRESH_MS,
    retry: false,
    queryFn: () => readRecipientBarred(publicClient!, readChain.diamondAddress, address!),
  });
  if (!address) return { barred: false, ready: true, known: true };
  return { barred: data ?? false, ready: isFetched, known: data !== undefined };
}

/** LIVE submit-time re-read of that bar, fail-open on a read error
 *  (the contract screens the step itself); throws the user-facing message
 *  when barred. */
export async function assertRecipientNotBarredLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  wallet: `0x${string}`,
): Promise<void> {
  let barred = false;
  try {
    barred = await readRecipientBarred(publicClient, diamondAddress, wallet);
  } catch {
    barred = false; // fail-open: the contract still screens this path
  }
  if (barred) throw new Error(copy.errors.sanctionsBlocked);
}

/** LIVE submit-time re-read. The hook above re-reads every
 *  {@link SANCTIONS_REFRESH_MS} — a wallet flagged inside that window would
 *  still see enabled buttons
 *  and could mine an approval before the contract's SanctionedAddress
 *  revert. Call this in submit paths BEFORE any approval; throws the
 *  user-facing message when flagged. Fail-open on read errors, same
 *  posture as the contract (oracle outage ≠ flagged); the hook differs only in
 *  keeping an answer it already has through a failed refresh. */
export async function assertWalletNotSanctionedLive(
  publicClient: PublicClient,
  diamondAddress: `0x${string}`,
  wallet: `0x${string}`,
  opts?: {
    /** Fail CLOSED on read errors. Use for paths where this UI check
     *  is the ONLY enforcement (no on-chain screen — e.g. the
     *  interaction-rewards claim): an unreadable oracle must block,
     *  not wave through. Default false = fail-open, matching the
     *  contract's own posture for paths it screens itself. */
    failClosed?: boolean;
  },
): Promise<void> {
  let flagged: boolean;
  try {
    flagged = (await publicClient.readContract({
      address: diamondAddress,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'isSanctionedAddress',
      args: [wallet],
    })) as boolean;
  } catch (err) {
    if (opts?.failClosed) {
      throw new Error(copy.errors.sanctionsCheckRetry);
    }
    flagged = false; // fail-open: contract still screens this path
    void err;
  }
  if (flagged) {
    throw new Error(copy.errors.sanctionsBlocked);
  }
}

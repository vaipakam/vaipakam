/**
 * Whether a wallet's position tokens can move now, and what holds them. The
 * token contract answers for both: the lock set on the tokens themselves,
 * and the wallet's own vault (its account is locked, was replaced or was
 * recovered). `isLocked` and `lockOf` speak of the first alone, so they
 * never say that the tokens can move.
 */
import { parseAbi, type Abi, type PublicClient } from 'viem';
import { answerOrNull } from '../reads/answer';

type Hex = `0x${string}`;

/** The token contract's reads and refusals this app uses, written out so a
 *  page does not carry its whole ABI. */
export const POSITION_HOLD_ABI = parseAbi([
  'function holdOf(address holder) view returns (bool held, bool ownLock, bool vaultHolds, bool vaultUnread)',
  'function lockOf(address holder) view returns (bool locked, uint256 delay, uint256 unlockAt, uint256 lowerDelay, uint256 lowerAt, uint256 unlockLapsesAt, uint256 lowerLapsesAt)',
  'function requestUnlock()',
  'function executeUnlock(address holder)',
  'event HolderUnlockRequested(address indexed holder, uint256 executableAt)',
  'event HolderUnlocked(address indexed holder)',
  'error HolderIsLocked(address holder)',
  'error HolderHeldByVault(address holder)',
  'error HolderVaultUnreadable(address holder)',
  'error HolderVaultDecides(address holder)',
  'error HolderNotLocked(address holder)',
  'error HolderRetired(address holder)',
  'error UnlockPending(address holder)',
  'error NoUnlockPending(address holder)',
  'error TooEarly(uint256 executableAt)',
  'error Lapsed(uint256 lapsedAt)',
]);

/** `PositionNFT.LAPSE`: how long an unlock asked at the token contract can be
 *  applied once its wait is over. */
export const TOKEN_UNLOCK_WINDOW = 7 * 86_400;

/** What holds the tokens, as the token contract states it. */
export interface PositionHold {
  /** The lock set on the tokens themselves. */
  ownLock: boolean;
  /** The wait of that lock: how long an unlock asked at the token contract
   *  waits (0 = it takes effect at once). */
  delay: number;
  /** When a requested unlock of the tokens can be applied (0 = none), and
   *  when it lapses if nobody applies it. */
  unlockAt: number;
  unlockLapsesAt: number;
  /** What the account's own vault says: `free`; `holds` them, because the
   *  account is locked, replaced or recovered; or `unread`, which holds them
   *  too. */
  vault: 'free' | 'holds' | 'unread';
}

/** The hold on `account`'s position tokens, both reads at one block; null
 *  when the token contract gave no answer. A failed source is thrown. */
export async function readPositionHold(c: Pick<PublicClient, 'readContract'>, nft: Hex, account: Hex, blockNumber: bigint): Promise<PositionHold | null> {
  const at = { address: nft, abi: POSITION_HOLD_ABI, args: [account], blockNumber } as const;
  const [hold, lock] = await Promise.all([
    answerOrNull(c.readContract({ ...at, functionName: 'holdOf' })),
    answerOrNull(c.readContract({ ...at, functionName: 'lockOf' })),
  ]);
  if (hold === null || lock === null) return null;
  return { ownLock: hold[1], delay: Number(lock[1]), unlockAt: Number(lock[2]), unlockLapsesAt: Number(lock[5]), vault: hold[3] ? 'unread' : hold[2] ? 'holds' : 'free' };
}

/** Its refusals, for a decoder that takes an `Abi`. */
export const POSITION_HOLD_ERRORS = POSITION_HOLD_ABI.filter((e) => e.type === 'error') as Abi;

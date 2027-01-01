/**
 * #4319 — how a recovery's declared sender is screened, asked the way
 * `adoptUntracked` asks it.
 *
 * The network's sanctions list answers two questions. `listedByOwnList` is
 * the platform's own list alone: only its flag bars a vault, and only its
 * flag is ever recorded. `isSanctioned` is the whole screen, which may also
 * ask a second list: a sender only that one flags, or a second list that
 * can't be read, refuses the recovery and records nothing. The own list is
 * asked first, as on chain, so the app can tell the two apart BEFORE a
 * signature instead of learning which one it was from the outcome.
 */
import { parseAbi, zeroAddress, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';

const SCREEN_ABI = parseAbi([
  'function isSanctioned(address) view returns (bool)',
  'function listedByOwnList(address) view returns (bool)',
]);

type Reader = Pick<PublicClient, 'readContract' | 'getBlockNumber'>;

const readList = (publicClient: Reader, diamond: `0x${string}`, blockNumber?: bigint) =>
  publicClient.readContract({
    address: diamond,
    abi: DIAMOND_ABI_VIEM,
    functionName: 'getSanctionsOracle',
    ...(blockNumber === undefined ? {} : { blockNumber }),
  }) as Promise<`0x${string}`>;

/**
 * Whether recovery can be decided on this network at all. A configured list
 * that can't answer either question would let the user sign into a refusal, so
 * both are asked about a fixed harmless address. False when no list is set;
 * any failed read propagates, and the caller reads it as "not ready".
 */
export async function probeSanctionsOracle(
  publicClient: Reader,
  diamond: `0x${string}`,
): Promise<boolean> {
  const list = await readList(publicClient, diamond);
  if (list.toLowerCase() === zeroAddress) return false;
  for (const functionName of ['listedByOwnList', 'isSanctioned'] as const) {
    await publicClient.readContract({ address: list, abi: SCREEN_ABI, functionName, args: [zeroAddress] });
  }
  return true;
}

/** The platform's own listing of a wallet, as every step but an opening asks
 *  it (PLT-067): a second screen, its flag or its outage, never counts.
 *  0 clear, 1 listed, 2 can't be read. */
export async function readOwnListing(
  publicClient: Pick<PublicClient, 'readContract'>,
  list: `0x${string}`,
  who: `0x${string}`,
  blockNumber: bigint,
): Promise<0 | 1 | 2> {
  if (list.toLowerCase() === zeroAddress) return 0;
  try {
    const listed = await publicClient.readContract({
      address: list,
      abi: SCREEN_ABI,
      functionName: 'listedByOwnList',
      args: [who],
      blockNumber,
    });
    return listed ? 1 : 0;
  } catch {
    return 2;
  }
}

/** What declaring this sender would do:
 *  - `clear`: the recovery is not refused for its sender;
 *  - `bars-vault`: the platform's own list flags it, so the recovery would
 *    credit nothing and lock the vault while the flag stands;
 *  - `refused`: only a second screen flags it, so the recovery is refused and
 *    nothing is recorded against the vault;
 *  - `unread`: not known now, which the contract refuses too. */
export type DeclaredSourceVerdict = 'clear' | 'bars-vault' | 'refused' | 'unread';

/** Reads {@link DeclaredSourceVerdict} at one block, own list first. */
export async function readDeclaredSource(
  publicClient: Reader,
  diamond: `0x${string}`,
  source: `0x${string}`,
): Promise<DeclaredSourceVerdict> {
  try {
    // Never a cached height: the answer is for a signature about to be asked.
    const blockNumber = await publicClient.getBlockNumber({ cacheTime: 0 });
    const list = await readList(publicClient, diamond, blockNumber);
    if (list.toLowerCase() === zeroAddress) return 'unread';
    const ask = (functionName: 'listedByOwnList' | 'isSanctioned') =>
      publicClient.readContract({ address: list, abi: SCREEN_ABI, functionName, args: [source], blockNumber });
    if (await ask('listedByOwnList')) return 'bars-vault';
    return (await ask('isSanctioned')) ? 'refused' : 'clear';
  } catch {
    return 'unread';
  }
}

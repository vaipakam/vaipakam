/**
 * Why a position NFT id does not currently exist (#2529).
 *
 * `ownerOf` reverts the same way for a token the protocol retired and for
 * an id never minted, so the verifier used to state both possibilities.
 * `VaipakamNFTFacet.highestTokenId()` closes that: ids are never reused,
 * and every id from the network's base + 1 up to that value was minted
 * once, so an id in that range whose `ownerOf` reverts was retired, and an
 * id outside it was never minted on this network.
 *
 * The base is `positionTokenIdBase()` (#4365): the position token contract
 * has one address on every network, so a network's ids start at its chain
 * id * 10^10. A network deployed before that view numbers from 1, so a
 * missing view reads as base 0.
 *
 * Both reads are taken at ONE block. Read separately, a token minted
 * between them would have `ownerOf` revert at the earlier block and
 * `highestTokenId` cover it at the later one, and a brand-new position
 * would be reported retired.
 */
import type { PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { isMissingSelectorError } from '../contracts/preflights';

/** - `retired`: minted here once, no longer exists.
 *  - `never-minted`: no token with this id has been created here.
 *  - `unrecorded`: this network's contracts predate the view, so the
 *    chain cannot say which — a fact about the deployment.
 *  - `unchecked`: the view exists but the read failed; a reload may
 *    answer. */
export type NftAbsence = 'retired' | 'never-minted' | 'unrecorded' | 'unchecked';

/** The classification itself, pure so it is tested without a chain. */
export function classifyAbsence(
  tokenId: bigint,
  highestTokenId: bigint,
  tokenIdBase: bigint = 0n,
): NftAbsence {
  return tokenId > tokenIdBase && tokenId <= highestTokenId ? 'retired' : 'never-minted';
}

/** Read why `tokenId` is absent, at `blockNumber` — the block whose
 *  `ownerOf` revert established the absence. */
export async function readNftAbsence(
  client: PublicClient,
  diamond: `0x${string}`,
  tokenId: bigint,
  blockNumber: bigint,
): Promise<NftAbsence> {
  try {
    const [highest, base] = await Promise.all([
      client.readContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM,
        functionName: 'highestTokenId',
        blockNumber,
      }) as Promise<bigint>,
      readTokenIdBase(client, diamond, blockNumber),
    ]);
    return classifyAbsence(tokenId, highest, base);
  } catch (err) {
    // The absence itself is already proven by the `ownerOf` revert, so a
    // failure here costs only the reason, never the verdict.
    return isMissingSelectorError(err) ? 'unrecorded' : 'unchecked';
  }
}

/** The network's position token id base at `blockNumber`; 0 on a network
 *  deployed before the view (ids from 1 there). Any other failure throws,
 *  so the caller reports the reason as unchecked. */
async function readTokenIdBase(
  client: PublicClient,
  diamond: `0x${string}`,
  blockNumber: bigint,
): Promise<bigint> {
  try {
    return (await client.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'positionTokenIdBase',
      blockNumber,
    })) as bigint;
  } catch (err) {
    if (isMissingSelectorError(err)) return 0n;
    throw err;
  }
}

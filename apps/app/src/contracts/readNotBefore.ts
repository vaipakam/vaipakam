/**
 * A chain read that must not answer about the time before this app's own
 * mined transaction: the one rule for what an allowance or an NFT approval is
 * after its approval mined.
 */
import type { PublicClient } from 'viem';

/**
 * `read`'s answer at a head that has reached `notBefore`. The head is asked of
 * the node each time (`cacheTime: 0`): the client otherwise keeps a head for
 * seconds, longer than every attempt here, and one from before the
 * transaction would answer all of them. The read is pinned to that head, so a
 * load-balanced provider routing it to a laggard errors rather than answering
 * about an earlier state. `null` when no node answered at or beyond it.
 */
export async function readNotBefore<T>(
  publicClient: Pick<PublicClient, 'getBlockNumber'>,
  notBefore: bigint,
  read: (head: bigint) => Promise<T>,
): Promise<{ value: T } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const head = await publicClient.getBlockNumber({ cacheTime: 0 });
      if (head >= notBefore) return { value: await read(head) };
    } catch {
      /* ask again below */
    }
    await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
  }
  return null;
}

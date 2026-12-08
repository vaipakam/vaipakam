/**
 * #4365 — how alpha05 writes a position token id: the full id, with the
 * short form "#57 · Base" beside it when the id carries the network it was
 * read on. The split is the shared rule in `@vaipakam/lib/positionTokenId`;
 * this file only joins the two. An id from before the network prefix, or one
 * that names another network, is shown in full alone, never relabelled.
 * Ids stay big integers or decimal strings throughout.
 */
import { positionTokenShortLabel } from '@vaipakam/lib/positionTokenId';

/** The network a position token id was read on. */
export interface ReadNetwork {
  chainId: number;
  name: string;
}

/** "84530000000057 (#57 · Base)", or the full id alone. */
export function positionTokenText(id: bigint | string, on: ReadNetwork): string {
  const full = typeof id === 'bigint' ? id.toString() : id;
  const short = positionTokenShortLabel(id, on.chainId, on.name);
  return short === null ? full : `${full} (${short})`;
}

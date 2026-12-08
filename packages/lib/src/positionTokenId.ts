/**
 * #4365 — the network number in a position token id.
 *
 * Every network shares one position token contract address, so a bare id
 * would repeat across networks. From the fresh deploy, a network's ids start
 * at its chain id times 10^10: Base token 57 is `84530000000057`. A Diamond
 * that never set the base (a test Diamond, or a deploy before #4365) keeps
 * ids from 1, so an id below 10^10 carries no network.
 *
 * Ids are read and passed as big integers or decimal strings, never as plain
 * numbers. The largest prefixed id is about 4.2 × 10^15 (Arbitrum Sepolia),
 * under JavaScript's safe integer limit today, but the rule is the type, not
 * the margin.
 */

/** The size of one network's id range: ids run from `chainId * 10^10`. */
export const POSITION_TOKEN_ID_RANGE = 10_000_000_000n;

/** An id's network and its number within that network's range. */
export interface PositionTokenIdParts {
  /** The chain id the range belongs to. */
  chainId: number;
  /** The id less the range's start: 57 for `84530000000057`. */
  serial: bigint;
}

/** Read a decimal string or big integer as a token id, or null when it is not one. */
export function toPositionTokenId(id: bigint | string): bigint | null {
  if (typeof id === 'bigint') return id >= 0n ? id : null;
  return /^\d{1,78}$/.test(id) ? BigInt(id) : null;
}

/**
 * Split an id into its network and number, or null when the id carries no
 * network (below 10^10), is malformed, or names a chain id too large to be
 * one. The caller decides what a null means; it never means "network unknown,
 * so guess".
 */
export function splitPositionTokenId(id: bigint | string): PositionTokenIdParts | null {
  const n = toPositionTokenId(id);
  if (n === null || n < POSITION_TOKEN_ID_RANGE) return null;
  const chain = n / POSITION_TOKEN_ID_RANGE;
  if (chain > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return { chainId: Number(chain), serial: n % POSITION_TOKEN_ID_RANGE };
}

/**
 * The short form shown beside a full id, "#57 · Base", or null when the id
 * carries no network or carries a different one than `onChainId`, the network
 * it was read on. A mismatch is never relabelled: the caller shows the full
 * id alone.
 */
export function positionTokenShortLabel(
  id: bigint | string,
  onChainId: number,
  networkName: string,
): string | null {
  const parts = splitPositionTokenId(id);
  if (!parts || parts.chainId !== onChainId) return null;
  return `#${parts.serial.toString()} · ${networkName}`;
}

/**
 * The shared, session-cached token metadata hook. The read and the
 * formatters are `tokenMeta.ts` (no wallet code), re-exported here so every
 * surface keeps one import.
 */
import { useChainRead } from './chainRead';
import { readTokenMeta } from './tokenMeta';

export { assetName, exactTokenAmount, readTokenMeta, tokenAmount, type TokenMeta, type TokenMetaMap } from './tokenMeta';

/** The metadata of every address in `addresses` (any order, duplicates
 *  allowed), read once and kept for the session. */
export function useTokenMeta(addresses: readonly `0x${string}`[]) {
  const unique = [...new Set(addresses.map((a) => a.toLowerCase() as `0x${string}`))].sort();
  return useChainRead(['tokenMeta', ...unique], (client) => readTokenMeta(client, unique), { immutable: true, enabled: unique.length > 0 });
}

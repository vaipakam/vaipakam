/**
 * #4431 ruling C — the chain-only copy's Terms check, at load.
 *
 * The copy carries the Terms text (`virtual:chain-only-terms`, built from
 * the frozen files by `termsBundle.ts`). Before it offers to accept the
 * Terms the chain names, it hashes the text it carries and compares it
 * with the chain's (version, hash). Only a match lets the wallet accept
 * here; otherwise the copy says why and offers no accept. The gate applies
 * to opening steps only, as in the hosted app (`tosExitRoutes`,
 * `tosWriteGate`): steps that end or protect a position never wait on it.
 * It reads the chain only, never a service.
 */
import { keccak256, toBytes } from 'viem';
import type { BundledTerms } from './termsBundle';

export type CopyTermsVerdict =
  /** The copy carries this version, and its text hashes to the chain's hash. */
  | { kind: 'match'; terms: BundledTerms }
  /** The chain names a version newer than any this copy carries. */
  | { kind: 'predates'; newest: number }
  /** The copy does not carry this version, or its text does not hash to the chain's. */
  | { kind: 'mismatch' };

export function copyTermsVerdict(
  bundled: readonly BundledTerms[],
  chain: { version: number; hash: string },
): CopyTermsVerdict {
  const newest = bundled.reduce((n, t) => Math.max(n, t.version), 0);
  if (chain.version > newest) return { kind: 'predates', newest };
  const terms = bundled.find((t) => t.version === chain.version);
  if (!terms) return { kind: 'mismatch' };
  // Hashed again here, from the bytes this copy actually carries.
  const hash = keccak256(toBytes(terms.text));
  if (hash.toLowerCase() !== chain.hash.toLowerCase()) return { kind: 'mismatch' };
  return { kind: 'match', terms };
}

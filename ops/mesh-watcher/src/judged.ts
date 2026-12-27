/**
 * Which alerts a tick was able to judge.
 *
 * A stored alert record may be forgotten only when this tick read what
 * that alert is computed from and found nothing. A read that failed says
 * nothing either way, so its alerts keep their records.
 */

import type { MeshObservation } from './invariants';

/**
 * What a finding is computed from: a coverage gap's `source`, or
 * `own-ledger-fresh` for a comparison across chains, which needs a current
 * snapshot of the observed chain.
 */
type Read = MeshObservation['gaps'][number]['source'] | 'own-ledger-fresh';

const BASE: readonly Read[] = ['base-books'];
const AVAILABILITY: readonly Read[] = ['base-books', 'base-books-repat', 'base-books-keeper'];
const OWN: readonly Read[] = ['own-ledger', 'own-ledger-composition'];
const ACROSS: readonly Read[] = ['base-books', 'own-ledger', 'own-ledger-fresh'];

/** Every finding code the tick can raise, and the reads it needs. */
export const READS_BEHIND: Readonly<Record<string, readonly Read[]>> = {
  'commit-identity': BASE,
  'clamp-chain': BASE,
  'consumed-cap': BASE,
  'attribution-ceiling': BASE,
  'repat-cap': ['base-books', 'base-books-repat'],
  'availability-formula': AVAILABILITY,
  'keeper-cap': AVAILABILITY,
  'base-self-inert': AVAILABILITY,
  'base-ahead-of-chain': [...ACROSS, 'base-books-relocation'],
  'role-consistency': OWN,
  'bucket-coverage': OWN,
  'recovery-reservation-backing': ['own-ledger', 'own-ledger-backing'],
  'bucket-composition': [...OWN, 'own-ledger-repat', 'own-ledger-reattribution'],
  'stuck-settlement': ['base-books', 'own-ledger'],
  'report-lag': ACROSS,
  'coverage-gap': ['base-books', 'own-ledger'],
  'watcher-state-unavailable': [],
  'watcher-tick-failed': [],
};

/**
 * The codes this tick could not judge. A code with no row is judged only
 * by a tick with nothing missing.
 */
export function unjudgedCodes(
  obs: MeshObservation,
  gaps: MeshObservation['gaps'],
  storedCodes: readonly string[] = Object.keys(READS_BEHIND),
): string[] {
  const missing = new Set<Read>(
    // A stale head is judged below: a chain's own books stay readable on it.
    gaps.filter((g) => !(g.reason === 'stale-head' && g.source === 'own-ledger')).map((g) => g.source),
  );
  const chain = obs.observedChainId;
  if (chain === null || !obs.books.some((b) => b.chainId === chain)) missing.add('base-books');
  if (chain === null || !obs.allLocals.has(chain)) missing.add('own-ledger');
  if (chain === null || !obs.freshLocals.has(chain)) missing.add('own-ledger-fresh');
  return storedCodes.filter((code) => {
    const reads = READS_BEHIND[code];
    return reads ? reads.some((r) => missing.has(r)) : missing.size > 0;
  });
}

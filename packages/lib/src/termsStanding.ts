/**
 * Where a wallet stands on the Terms of Service of one network: what is in
 * force, what the wallet's acceptances are worth, and what is announced and
 * not yet accepted. One rule for every app and every network it reads.
 *
 * The input is what the Diamond answers at one block (`getTosVersions`,
 * `getAnnouncedTos`, `getUserAcceptedTosVersions`, `getTosVersionInForceAt`);
 * the time says whether an announced change has taken effect since. Whether a
 * wallet may act now is the protocol's own verdict (`isTermsCurrent`), which
 * an app asks for and never replaces by `current` here.
 */

/** A change waiting for its date: from `effectiveAt` the oldest version that
 *  counts is `minVersion`. `newVersion` says it brings a new text, which a
 *  wallet may accept now; otherwise `version` is the one already latest. */
export interface TermsAnnounced {
  version: number;
  hash: `0x${string}`;
  effectiveAt: number;
  minVersion: number;
  newVersion: boolean;
}

export interface TermsFacts {
  /** The newest version in force; 0 while the network has none. */
  latest: number;
  latestHash: `0x${string}`;
  /** The oldest version whose acceptance counts. */
  minimum: number;
  announced: TermsAnnounced | null;
  /** Every version the wallet accepted, a withdrawn or pending one included. */
  accepted: readonly number[];
  /** Of {@link termsVersionsToAsk}, the ones that never came into force. */
  neverInForce: readonly number[];
}

export interface TermsStanding {
  /** The version in force, or null while the network has none. */
  inForce: { version: number; hash: `0x${string}` } | null;
  /** The wallet accepted the version in force. */
  latestAccepted: boolean;
  /** The newest version the wallet accepted that counts now; 0 for none. */
  counting: number;
  /** By these facts the wallet may take a new position: it has a version that
   *  counts, or none is in force. */
  current: boolean;
  /** The change still waiting for its date, or null. */
  announced: TermsAnnounced | null;
  /** That change, when the wallet's acceptances would no longer do from its
   *  date. The first version of a network is one like any other. */
  due: TermsAnnounced | null;
}

/** The accepted versions that count only if they came into force: a number
 *  between the oldest that counts and the latest may have been withdrawn. */
export function termsVersionsToAsk({ latest, minimum, accepted }: Pick<TermsFacts, 'latest' | 'minimum' | 'accepted'>): number[] {
  return accepted.filter((v) => v >= minimum && v < latest);
}

export function termsStanding(facts: TermsFacts, nowSec: number): TermsStanding {
  let { latest, latestHash, minimum, announced } = facts;
  if (announced !== null && announced.effectiveAt <= nowSec) {
    if (announced.newVersion) ({ version: latest, hash: latestHash } = announced);
    minimum = announced.minVersion;
    announced = null;
  }
  const newestFrom = (from: number, to: number) =>
    facts.accepted.filter((v) => v >= from && v <= to && !facts.neverInForce.includes(v)).reduce((most, v) => Math.max(most, v), 0);
  const counting = newestFrom(minimum, latest);
  const due = announced !== null && newestFrom(announced.minVersion, announced.newVersion ? announced.version : latest) === 0 ? announced : null;
  return {
    inForce: latest === 0 ? null : { version: latest, hash: latestHash },
    latestAccepted: latest !== 0 && facts.accepted.includes(latest),
    counting,
    current: latest === 0 || counting !== 0,
    announced,
    due,
  };
}

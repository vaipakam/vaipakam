/**
 * #4944 r6 — when a signed order stops being fillable: the ONE off-chain copy
 * of the contract's two limits (`LibSignedOffer.vet`), each 0 for none.
 *
 *  - The offer's expiry ends it AT its second
 *    (`LibVaipakam.offerExpiryPassed`).
 *  - The signature's deadline is still valid during its own second and ends it
 *    after (`LibTiming.deadlinePassed`).
 *
 * `signedUnexpiredSql` (`offerTermSql.ts`) is the same rule in SQL;
 * `signedOfferEnd.test.ts` holds the two equal.
 */

/** The first second at which nobody can fill the order, or null when neither
 *  limit is set. */
export function signedOfferEndsAt(expiresAt: number, deadline: number): number | null {
  const ends = [expiresAt > 0 ? expiresAt : null, deadline > 0 ? deadline + 1 : null].filter((t): t is number => t !== null);
  return ends.length === 0 ? null : Math.min(...ends);
}

/** Whether the order is inside both limits at `at` (unix seconds). */
export function signedOfferUnexpired(expiresAt: number, deadline: number, at: number): boolean {
  const end = signedOfferEndsAt(expiresAt, deadline);
  return end === null || at < end;
}

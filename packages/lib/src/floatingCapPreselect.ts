/**
 * Which cap level a floating-rate borrow preselects (#4066). This is the one
 * rule apps/app and apps/alpha05 both use, so the two cannot drift.
 *
 * Background (FloatingRateCapFloorLevelsDesign.md): each lending asset lists
 * up to four cap levels. A cap bounds the REFERENCE, not the margin, and a
 * loan with no cap has no upper limit on its rate. The owner approved
 * (design review 2026-11-29, G2-2) that the borrow form preselects a cap
 * level and the borrower may clear it. The preselection is a default the
 * borrower sees before signing, never a requirement.
 *
 * "Nearest" means the lowest OPEN cap level at or above the current
 * reference. A level below the reference would bind from the first second,
 * so it is chosen only when no open level is at or above the reference; in
 * that case the highest open level is used. Retired levels are never
 * preselected, because no new loan may open on one. No open level means
 * nothing is preselected.
 */

/** One cap level as the level-list view reports it. */
export interface CapLevel {
  /** The level's permanent id. */
  id: bigint;
  /** The level's rate, in basis points. Immutable once added. */
  rateBps: number;
  /** False once retired: no new offer may name it. */
  open: boolean;
}

/**
 * Returns the id of the cap level to preselect, or null when the asset has
 * no open cap level. `referenceBps` is the reference rate the form shows.
 */
export function preselectCapLevel(
  levels: readonly CapLevel[],
  referenceBps: number,
): bigint | null {
  const open = levels.filter((l) => l.open);
  if (open.length === 0) return null;
  const byRate = [...open].sort((a, b) => a.rateBps - b.rateBps || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const atOrAbove = byRate.find((l) => l.rateBps >= referenceBps);
  return (atOrAbove ?? byRate[byRate.length - 1]).id;
}

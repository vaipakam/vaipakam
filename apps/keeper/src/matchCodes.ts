/**
 * The match previews' answers that hold for every pair of a run, whichever
 * offers were asked about: the Diamond is paused, the opening screen refuses
 * this keeper (or cannot be read), or matching is switched off
 * (`LibOfferMatch.MatchError`). A walk that meets one stops for the run.
 */
export const MATCH_ERR_PAUSED = 19;
export const MATCH_ERR_SANCTIONED = 20;
export const MATCH_ERR_MATCHER_DISABLED = 21;

export function isEntryGateRefusal(code: number): boolean {
  return code === MATCH_ERR_PAUSED || code === MATCH_ERR_SANCTIONED || code === MATCH_ERR_MATCHER_DISABLED;
}

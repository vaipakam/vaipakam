import { copy } from '../content/copy';

/** One source for the interest-mode consent line (accept + post).
 *  The pro-rata phrasing is audience-specific: "repaying early costs
 *  less" is the borrower's frame; the lender's is "early repayment
 *  earns less". */
export function interestModeNote(
  useFullTermInterest: boolean,
  audience: 'borrower' | 'lender',
): string {
  if (useFullTermInterest) return copy.match.interestModeFullTerm;
  return audience === 'borrower'
    ? copy.match.interestModeProRata
    : copy.match.interestModeProRataLender;
}

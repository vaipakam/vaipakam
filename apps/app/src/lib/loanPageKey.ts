/** What one loan page's session state belongs to: the loan number alone names a
 *  different loan on every network, and what a wallet did is its own. A change
 *  of any of the three starts the page fresh. Pure. */
export function loanPageKey(chainId: number, account: string | undefined, loanId: string | undefined): string {
  return `${chainId}:${account?.toLowerCase() ?? 'none'}:${loanId ?? 'none'}`;
}

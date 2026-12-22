export type LoanOrphanRelatedTable = 'activity_events' | 'loan_participants' | 'notifications' | 'rental_rights';
export const LOAN_ORPHAN_RELATED_TABLES: readonly LoanOrphanRelatedTable[];
export const LOAN_ORPHAN_RELATED_LATER: readonly LoanOrphanRelatedTable[];
export function loanOrphanRelatedKeysProblem(keys: readonly string[]): string | null;

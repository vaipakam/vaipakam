/**
 * The steps that lower an open loan's principal and state by how much, in one
 * place: which event, and which field holds the principal it took off. Read
 * by the historical share (`statement/lenderShare.ts`); a new step that lowers
 * principal is added here, and its event is then selected and applied.
 *
 * NOT HERE: `PartialRepaid`, which restates the principal left, and
 * `InternalMatchExecuted`, whose principal is read from the chain at its block.
 */
import { basketSettlementForm } from '@vaipakam/lib/basketSettlementKind';

/** The event of each step, and the field that states the principal it took off. */
const PRINCIPAL_FIELD = {
  LoanPartiallyLiquidated: 'principalRepaid',
  SwapToRepayPartialExecuted: 'partialPrincipal',
  // #4537 — a basket loan's reduce, and its holder's (or exit instruction's)
  // own partial swap-to-repay.
  BasketReduced: 'principalRepaid',
  BasketRepaySettled: 'principalPaid',
} as const;

export const PRINCIPAL_STEP_KINDS = Object.keys(PRINCIPAL_FIELD) as (keyof typeof PRINCIPAL_FIELD)[];

/**
 * The principal field of an event that lowered an open loan's principal, or
 * null when the event is no such step (a settlement that closed the loan
 * included: the loan's status says it ended).
 */
export function principalStepField(kind: string, args: Record<string, unknown>): string | null {
  if (!Object.hasOwn(PRINCIPAL_FIELD, kind)) return null;
  if (kind === 'BasketRepaySettled' && basketSettlementForm(args.kind) !== 'partial') return null;
  return PRINCIPAL_FIELD[kind as keyof typeof PRINCIPAL_FIELD];
}

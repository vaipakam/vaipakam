/**
 * #3434 — what one owner alert invocation may spend.
 *
 * The agent runs on the free plan, where one invocation may make a bounded
 * number of subrequests (D1 queries, RPC reads, the Telegram state object,
 * Telegram and Push sends). The two owner alert passes each run in an
 * invocation of their own (`tickCadence.ts`) and carry one budget across all
 * networks: every step charges what it may cost BEFORE it runs, and a step
 * the budget cannot afford is not started. Whatever a pass could not reach
 * is left exactly as it was, so the next invocation picks it up: nothing is
 * marked done that was not done, and nothing done is repeated.
 *
 * The figure stays under the plan's 50 with the same margin the reminder
 * pass keeps (`MAX_SUBREQUESTS_PER_INVOCATION`).
 */
export const OWNER_ALERT_SUBREQUESTS = 40;

/** What one invocation has left. */
export interface AlertBudget {
  remaining: number;
}

export function newAlertBudget(total = OWNER_ALERT_SUBREQUESTS): AlertBudget {
  return { remaining: total };
}

/** Charge `cost` if the budget affords it; false (and nothing charged) when
 *  it does not. */
export function take(b: AlertBudget, cost: number): boolean {
  if (b.remaining < cost) return false;
  b.remaining -= cost;
  return true;
}

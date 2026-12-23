/**
 * Overdue steps, read from the chain alone (#4430): work the keeper should
 * have done by now. Each count is kept only for a pass the chain's settings
 * arm (`keeper.armed` in the chain's desired state); an unarmed pass is
 * expected to leave its work undone. A count above zero is a finding, and
 * like every finding it reaches the ops chat only when seen twice running,
 * so one late keeper tick is not an alert.
 *
 *   grace      an open loan past its grace end by more than SLACK_SECONDS
 *              (GRACE_DEFAULT_ENABLED);
 *   periodic   a periodic settlement the chain says can run now, past its
 *              grace by more than SLACK_SECONDS (PERIODIC_SETTLE_ENABLED);
 *   checkpoint an asset of an open ERC-20 loan with no hourly price
 *              checkpoint in either of the two hours before the pinned
 *              block's hour although its price reads now
 *              (PRICE_CHECKPOINT_ENABLED). The keeper writes each hour twice
 *              over; a price that did not read is skipped by the contract
 *              too, so only an asset whose price reads is counted.
 */
import type { Finding } from './types';

/** One hour: the keeper's passes run at least this often. */
export const SLACK_SECONDS = 3600n;

export const OVERDUE_FLAGS = {
  grace: 'GRACE_DEFAULT_ENABLED',
  periodic: 'PERIODIC_SETTLE_ENABLED',
  checkpoint: 'PRICE_CHECKPOINT_ENABLED',
} as const;
export type OverdueKind = keyof typeof OVERDUE_FLAGS;

export interface OverdueCounts {
  grace: number | null;
  periodic: number | null;
  checkpoint: number | null;
}

export function pastGrace(now: bigint, graceEnd: bigint): boolean {
  return graceEnd > 0n && now > graceEnd + SLACK_SECONDS;
}

/** The two hours before the hour of `now`, as the contract numbers them. */
export function checkpointHours(now: bigint): [bigint, bigint] {
  const hour = now / 3600n;
  return [hour - 1n, hour - 2n];
}

export function overdueFindings(chainId: number, counts: OverdueCounts): Finding[] {
  const out: Finding[] = [];
  const what: Record<OverdueKind, string> = {
    grace: 'open loans past their grace end',
    periodic: 'periodic settlements past their grace',
    checkpoint: 'assets with no price checkpoint for two hours',
  };
  for (const kind of Object.keys(OVERDUE_FLAGS) as OverdueKind[]) {
    const n = counts[kind];
    if (n !== null && n > 0) {
      out.push({ key: `overdue:${chainId}:${kind}`, kind: 'overdue', text: `${n} ${what[kind]} (${OVERDUE_FLAGS[kind]} is armed): the keeper may be down` });
    }
  }
  return out;
}

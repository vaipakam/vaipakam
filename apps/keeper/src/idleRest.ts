import type { PassTick } from './passSchedule';

/**
 * The slower pace of a pass while a network has no work for it.
 *
 * Some passes do a bounded amount each run, so their cadence is also how fast
 * they clear a backlog, and slowing the cadence would slow the backlog. They
 * keep the cadence and rest instead: a network whose look ran to its end and
 * found nothing waiting is not looked at again for {@link IDLE_REST_MS}. A
 * look that found work, failed, or was cut short leaves the network at the
 * pass's own cadence, so only a pass that KNOWS there is nothing rests.
 *
 * Process memory: the keeper machine runs its passes in one long-lived
 * process, and a restart only means one early look.
 */
export const IDLE_REST_MS = 30 * 60_000;

export class IdleRest {
  readonly #until = new Map<string, number>();

  /**
   * Look at `chain`, unless it rests. `look` answers whether it ran to its end
   * and found nothing waiting; one that throws rests nothing. The rest is
   * reckoned from the tick's scheduled time, so it ends on a tick however long
   * the look took.
   */
  async run(tick: PassTick, chain: { id: number; diamond?: string | null }, look: () => Promise<boolean>): Promise<void> {
    const key = `${chain.id}:${String(chain.diamond).toLowerCase()}`;
    const at = tick.scheduledTimeMs ?? Date.now();
    if (at < (this.#until.get(key) ?? 0)) return;
    this.#until.delete(key);
    if (await look()) this.#until.set(key, at + IDLE_REST_MS);
  }

  /** Forget every rest (tests). */
  reset(): void {
    this.#until.clear();
  }
}

/**
 * Chain-only mode (#4850): the passes that may run while a database is down,
 * and why each is safe to repeat (Security condition 2: no row, no pass).
 *
 * A pass is listed only when BOTH hold:
 *   - it finds its work from the configured Diamond (paged lists, previews)
 *     and never from a database row, so a throwing database leaves its sends
 *     intact (`test/chainOnlyPasses.test.ts` runs each against throwing
 *     bindings);
 *   - the contract refuses a second send of the same step, or makes it a
 *     no-op that moves no value, so two runners with one key, or a send
 *     repeated after a restart, cost gas and nothing else.
 *
 * Left out, with the reason: every reward pass (day close, remit, ack,
 * transport: their repeat safety rests on keeper-private records), tier
 * holds, the sanctions passes, every alert-only pass (subscriber alerts pause
 * in the mode), `standingInstructions` (finds its borrowings from the
 * indexer's activity ledger) and `priceCheckpoint` (finds loan and offer
 * assets from the indexer's tables, so it would run on part of its work).
 *
 * `sale` marks a pass whose sends sell collateral. In case B those passes
 * send nothing on a network that has a private route and no public fallback
 * allowed (`PRIVATE_TX_FALLBACK_CHAIN_IDS`), since case B sends on the public
 * route only (Security point 6).
 */

export interface AllowedPass {
  pass: string;
  /** The contract check that refuses a repeat of the pass's step. */
  repeatRefusal: string;
  /** True when the pass's sends sell collateral. */
  sale: boolean;
  /** The schedule slot it runs in, when it has none of its own (it shares
   *  another pass's slot in the normal tick, and runs alone in the mode). */
  runsIn?: string;
}

export const CHAIN_ONLY_PASSES: readonly AllowedPass[] = [
  {
    pass: 'liquidator',
    repeatRefusal: 'a liquidated loan is no longer Active and a healthy one (health factor at or above 1) is refused, so a repeat reverts before any value moves',
    sale: true,
  },
  {
    pass: 'graceDefault',
    repeatRefusal: 'triggerDefault refuses a loan that is no longer defaultable, which it stops being once the first default lands',
    sale: true,
  },
  {
    pass: 'periodicSettle',
    repeatRefusal: 'settlePeriodicInterest refuses a period already settled',
    sale: true,
  },
  {
    pass: 'exitRunner',
    repeatRefusal: 'runExit and runReduce refuse once the instruction has run or the loan has closed',
    sale: true,
  },
  {
    pass: 'matcher',
    repeatRefusal: 'a matched offer is consumed and a rolled loan is no longer rollable, so a repeat match or roll reverts',
    sale: false,
  },
  {
    pass: 'autoLifecycle',
    repeatRefusal: 'extendLoanInPlace refuses a loan whose extension already landed (its due date moved past the window)',
    sale: false,
  },
  {
    pass: 'fallbackEnd',
    repeatRefusal: 'finishFallbackInKind refuses a loan no longer in the fallback state, and a finished loan is Defaulted',
    sale: false,
    // In the normal tick it runs after the rental days in positionUpkeep's
    // slot; the rental-day steps are not in the mode, so it runs alone.
    runsIn: 'positionUpkeep',
  },
  {
    pass: 'sequencerRecord',
    repeatRefusal: 'recording an episode or a round already recorded changes nothing but the time it was last confirmed',
    sale: false,
  },
  {
    pass: 'rateReferenceUpdate',
    repeatRefusal: 'an update inside the series spacing changes nothing',
    sale: false,
  },
];

const byName = new Map(CHAIN_ONLY_PASSES.map((p) => [p.pass, p]));

/** The table's row for `pass`, or undefined when the pass may not run in the mode. */
export function chainOnlyPass(pass: string): AllowedPass | undefined {
  return byName.get(pass);
}

/**
 * Why a sale pass sends nothing on `chainId` in case B, or null. A network
 * with a private route and no public fallback keeps its sales paused; a
 * network with no private route sends sales publicly anyway.
 */
export function salePausedReason(
  pass: AllowedPass,
  chainId: number,
  privateRouteChains: ReadonlySet<number>,
  publicFallbackChains: ReadonlySet<number>,
): string | null {
  if (!pass.sale) return null;
  if (!privateRouteChains.has(chainId) || publicFallbackChains.has(chainId)) return null;
  return `${pass.pass} sells collateral, and network ${chainId} sends sales privately with no public fallback allowed (PRIVATE_TX_FALLBACK_CHAIN_IDS), so it is paused while the keeper database is down`;
}

/** Per network, the sale passes paused in case B: what the alerts name. */
export function pausedSales(
  chainIds: readonly number[],
  privateRouteChains: ReadonlySet<number>,
  publicFallbackChains: ReadonlySet<number>,
): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const id of chainIds) {
    const names = CHAIN_ONLY_PASSES.filter((p) => salePausedReason(p, id, privateRouteChains, publicFallbackChains) !== null).map((p) => p.pass);
    if (names.length > 0) out.set(id, names);
  }
  return out;
}

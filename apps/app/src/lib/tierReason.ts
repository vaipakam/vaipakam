/**
 * The sentence that says why the VPFI discount is what it is, from the
 * protocol's own explanation (`@vaipakam/lib/tierStanding`). Null when there
 * is nothing to explain: the discount is the one the counted VPFI gives.
 */
import type { TierState } from '@vaipakam/lib/tierStanding';
import { copy } from '../content/copy';
import { formatBpsAsPercent, formatDateTime } from './format';

/** `discountOf`: a tier's discount from this network's table, when read. */
export function tierReasonText(
  state: TierState,
  discountOf: (tier: number) => string | undefined,
): string | null {
  const words = copy.vpfi.tierReason;
  const named = (tier: number): string => {
    if (tier === 0) return words.noDiscount;
    const discount = discountOf(tier);
    return discount ? words.discountOf(discount) : words.tierNumber(String(tier));
  };
  switch (state.kind) {
    case 'unread':
      return words.unread;
    case 'consent-off':
      if (state.would === null) return words.consentOff;
      return state.would.bps === 0n
        ? words.consentOffNone
        : words.consentOffWould(formatBpsAsPercent(Number(state.would.bps)));
    case 'copy':
      return words.mirror;
    case 'applies':
      return state.explained ? null : words.unread;
    case 'held-down': {
      const counted = named(state.counted);
      switch (state.held.by) {
        case 'no-holding':
          return words.noHolding(counted);
        case 'too-young':
          return words.tooYoung(counted, formatDateTime(state.held.since), formatDateTime(state.held.ends));
        case 'average':
          return words.average(counted, named(state.held.averageTier));
        case 'lookback-dip':
          return words.lookback(counted, named(state.held.lookbackTier));
        default:
          return words.heldDown(counted);
      }
    }
  }
}

export interface Exposure {
  short: boolean;
  priced: boolean;
  roomAmount: bigint;
}

// PRC-636. A short record stops new exposure even if the price is unreadable.
// Keep a known stop visible through refresh failures, never stale headroom.
export function collateralRoom(data: Exposure | null, failed: boolean) {
  if (data?.short) return 'stopped';
  if (failed || !data?.priced) return null;
  return data.roomAmount;
}

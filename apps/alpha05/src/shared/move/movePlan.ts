/**
 * #4533 — the rules of a move between two of the caller's own borrowings,
 * apart from any read: which of the two moves a pair of loans allows, the
 * least a sale may bring, and how much of the second loan that least pays.
 */
type Hex = `0x${string}`;

const BPS = 10_000n;
const YEAR = 31_536_000n;
/** How long the interest may still run before the transaction lands: the
 *  deadline a price-exposed step carries. */
const RUN_ON = 1_800n;

/** What moving `from`'s collateral does for `to`: added as it is, or sold to
 *  repay. `lending` names a pair this screen has no step for: the collateral
 *  released is itself what the second loan owes. */
export type MoveKind = 'add' | 'repay' | 'lending';

const same = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();

export function moveKind(from: { collateralAsset: Hex }, to: { collateralAsset: Hex; principalAsset: Hex }): MoveKind {
  if (same(from.collateralAsset, to.collateralAsset)) return 'add';
  return same(from.collateralAsset, to.principalAsset) ? 'lending' : 'repay';
}

/** The least the sale may bring: the price guard's value less what the owner
 *  allows below it. */
export function leastOut(expected: bigint, belowBps: number): bigint {
  return (expected * (BPS - BigInt(belowBps))) / BPS;
}

/** A percentage typed for how far below the guard's value the sale may go:
 *  whole basis points, at most the platform's own limit. */
export function parseBelow(text: string, capBps: number | null): { ok: true; bps: number } | { ok: false; error: 'empty' | 'invalid' | 'over' } {
  const t = text.trim();
  if (t === '') return { ok: false, error: 'empty' };
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return { ok: false, error: 'invalid' };
  const bps = Math.round(Number(t) * 100);
  if (capBps !== null && bps > capBps) return { ok: false, error: 'over' };
  return bps >= Number(BPS) ? { ok: false, error: 'invalid' } : { ok: true, bps };
}

/** The interest that can still accrue on `principal` before the send lands. */
export function runOn(principal: bigint, rateBps: bigint): bigint {
  return (principal * rateBps * RUN_ON) / (BPS * YEAR) + 1n;
}

/** The principal the least pays, with the interest due on it; the whole loan
 *  when it covers that, null when it does not cover the interest. */
export type RepayShare = { full: true } | { full: false; principal: bigint };

/** The principal a part repayment is first asked for, before its interest is
 *  known: never the whole loan, which is a full repayment. */
export function askedPrincipal(least: bigint, principal: bigint): bigint {
  return least < principal ? least : principal - 1n;
}

export function repayShare(i: {
  least: bigint;
  principal: bigint;
  rateBps: bigint;
  /** The full repayment now. */
  payoff: bigint;
  /** Interest and any late fee a part repayment of `askedPrincipal` pays. */
  charge: bigint;
}): RepayShare | null {
  const margin = runOn(i.principal, i.rateBps);
  if (i.least >= i.payoff + margin) return { full: true };
  const asked = askedPrincipal(i.least, i.principal);
  const room = i.least - i.charge - margin;
  const principal = room < asked ? room : asked;
  return principal > 0n ? { full: false, principal } : null;
}

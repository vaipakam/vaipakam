/**
 * A basket close-out in kind (#4537 C4), read strictly: a part is stated only
 * when the reads behind it agree. A missing, reordered or over-large figure is
 * never taken as zero.
 */
type Hex = `0x${string}`;

export interface BasketPart {
  asset: Hex;
  amount: bigint;
}

/** The two lists `getBasketRestHeld` returns, paired; null when they do not
 *  have the same length. */
export function pairBasketRest(assets: readonly Hex[], amounts: readonly bigint[]): BasketPart[] | null {
  if (assets.length !== amounts.length) return null;
  return assets.map((asset, i) => ({ asset, amount: amounts[i]! }));
}

/** Each leg's lender share: the leg record less the rest held for the
 *  borrower's side, matched by position (both reads are in leg order), legs
 *  with nothing left out. Null when the two do not name the same legs in the
 *  same order, or a rest is above its leg: the shares cannot be told then. */
export function basketSlicesFromRest(legs: readonly BasketPart[], rest: readonly BasketPart[] | null): BasketPart[] | null {
  if (rest === null || rest.length !== legs.length) return null;
  const out: BasketPart[] = [];
  for (const [i, leg] of legs.entries()) {
    const held = rest[i]!;
    if (held.asset.toLowerCase() !== leg.asset.toLowerCase() || held.amount > leg.amount) return null;
    if (leg.amount > held.amount) out.push({ asset: leg.asset, amount: leg.amount - held.amount });
  }
  return out;
}

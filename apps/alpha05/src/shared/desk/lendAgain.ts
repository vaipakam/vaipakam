/**
 * #4204 — "lend again on the same terms": from a repaid loan, the desk
 * ticket filled in for a new private order between the same two wallets, on
 * the same tokens, term, rate, amount and collateral. It only fills the
 * ticket: nothing is signed until the person reviews the order there.
 *
 * Offered to either party of the loan as the protocol recorded them, on a
 * repaid token loan with token collateral (a private order takes token
 * collateral only). An amount whose token decimals are unknown, or that the
 * loan no longer records, is left for the person to type.
 *
 * "The same terms" includes how the loan ran: interest charged for the full
 * term or by time used, whether part repayments were allowed, and whether
 * interest was paid in periods. The ticket sends the post form's defaults for
 * those (`DEFAULT_INPUT`: full term, no part repayment, no periods), so a loan
 * that ran otherwise is not offered, and says why, rather than repeated on
 * terms that only look the same.
 */
import { formatUnits } from 'viem';
import { ASSET_ERC20, type LoanSummary } from '../positions/model';
import type { TokenMetaMap } from '../reads/tokens';
import { marketKey } from './markets';
import { DEFAULT_INPUT } from '../post/postModel';
import { DEFAULT_TICKET, type TicketInput, type TicketMarket } from './ticket';

type Hex = `0x${string}`;

/** `formatBps`-free percent text the ticket parses back exactly ("9.5"). */
export function rateText(bps: bigint): string {
  const whole = bps / 100n;
  const rest = bps % 100n;
  return rest === 0n ? whole.toString() : `${whole}.${rest.toString().padStart(2, '0').replace(/0$/, '')}`;
}

export type LendAgain =
  | { kind: 'offer'; market: TicketMarket; key: string; input: TicketInput }
  /** A party of the loan, but a private order from the ticket cannot repeat
   *  it: NFT collateral, lifecycle settings the ticket does not set, or
   *  another reason (an unusable counterparty or term). */
  | { kind: 'not-offered'; reason: 'nft-collateral' | 'lifecycle' | 'other' }
  /** Not a party, or not a repaid token loan: nothing is said. */
  | { kind: 'none' };

export function lendAgain(
  l: Pick<LoanSummary, 'principal' | 'principalAsset' | 'assetType' | 'interestRateBps' | 'durationDays' | 'collateralAsset' | 'collateralAmount' | 'collateralAssetType'> & {
    lender: Hex;
    borrower: Hex;
    useFullTermInterest: boolean;
    allowsPartialRepay: boolean;
    periodicInterestCadence: number;
  },
  repaid: boolean,
  viewer: Hex,
  meta: TokenMetaMap | null,
): LendAgain {
  if (!repaid || l.assetType !== ASSET_ERC20) return { kind: 'none' };
  const me = viewer.toLowerCase();
  const side = l.lender.toLowerCase() === me ? 'lender' : l.borrower.toLowerCase() === me ? 'borrower' : null;
  if (side === null) return { kind: 'none' };
  const other = (side === 'lender' ? l.borrower : l.lender).toLowerCase();
  if (l.collateralAssetType !== ASSET_ERC20) return { kind: 'not-offered', reason: 'nft-collateral' };
  if (other === me || /^0x0{40}$/.test(other) || l.durationDays <= 0n || l.durationDays > 99_999n) return { kind: 'not-offered', reason: 'other' };
  if (l.useFullTermInterest !== DEFAULT_INPUT.fullTerm || l.allowsPartialRepay !== DEFAULT_INPUT.allowsPartialRepay || l.periodicInterestCadence !== 0) {
    return { kind: 'not-offered', reason: 'lifecycle' };
  }
  const decimals = (a: Hex) => meta?.[a.toLowerCase()]?.decimals ?? null;
  const text = (v: bigint, a: Hex) => {
    const d = decimals(a);
    return v > 0n && d !== null ? formatUnits(v, d) : '';
  };
  const market: TicketMarket = { lending: l.principalAsset, collateral: l.collateralAsset, durationDays: Number(l.durationDays) };
  const input: TicketInput = {
    ...DEFAULT_TICKET,
    side,
    amount: text(l.principal, l.principalAsset),
    collateral: text(l.collateralAmount, l.collateralAsset),
    rate: rateText(l.interestRateBps),
    mode: 'private',
    taker: other,
  };
  return { kind: 'offer', market, key: marketKey(market), input };
}

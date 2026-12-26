import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { bookRowFrom, type BookRow } from '../offers/book';
import type { BookLink } from '../offers/bookLinks';
import { BORROWER, LENDER, TLIQ, WETH } from '../offers/testOffer';
import { waitingRate } from './waitingRate';

const MARKET = { lending: getAddress(WETH), collateral: getAddress(TLIQ), durationDays: 30 };
const ME = '0x00000000000000000000000000000000000000ee';
function row(offerId: number, offerType: 0 | 1, bps: number, creator: string = offerType === 0 ? LENDER : BORROWER): BookRow {
  return bookRowFrom({
    offerId, status: 'active', creator, offerType, lendingAsset: WETH, collateralAsset: TLIQ, assetType: 0, collateralAssetType: 0,
    tokenId: '0', collateralTokenId: '0', collateralQuantity: '0', quantity: '0', amount: '1000', amountMax: '1000', amountFilled: '0',
    interestRateBps: bps, interestRateBpsMax: bps, collateralAmount: '5000', durationDays: 30,
    prepayAsset: '0x0000000000000000000000000000000000000000', expiresAt: 0, isSaleVehicle: false, isOffsetVehicle: false, refinanceTargetLoanId: 0, positionFlow: null,
    dueBy: 0,
  });
}
const rows = [row(1, 0, 500), row(2, 0, 450), row(3, 1, 400), row(4, 1, 420)];
const links = new Map<string, BookLink>(['1', '2', '3', '4', '5'].map((id) => [id, 'none' as BookLink]));
const ask = (lender: boolean, bps: bigint, over: { rows?: BookRow[]; more?: boolean; links?: typeof links | null } = {}) =>
  waitingRate({ rows: over.rows ?? rows, more: over.more ?? false, unread: 0 } as never, MARKET, ME, 1_800_000_000, over.links === undefined ? links : over.links, lender, bps);

describe('a rate that already crosses a waiting offer (#4531)', () => {
  it('a borrower at or above the lowest rate lenders ask', () => {
    expect(ask(false, 450n)).toEqual({ bestBps: 450n, crosses: true, partial: false });
    expect(ask(false, 449n).crosses).toBe(false);
  });
  it('a lender at or below the highest rate borrowers accept', () => {
    expect(ask(true, 420n)).toEqual({ bestBps: 420n, crosses: true, partial: false });
    expect(ask(true, 421n).crosses).toBe(false);
  });
  it('leaves out the reader’s own offers', () => {
    expect(ask(false, 450n, { rows: [row(5, 0, 100, ME), rows[0]!] })).toMatchObject({ bestBps: 500n, crosses: false });
  });
  it('says when only part of the waiting offers was read', () => {
    expect(ask(false, 450n, { more: true }).partial).toBe(true);
    expect(ask(false, 450n, { links: null }).partial).toBe(true);
  });
  it('no waiting offer, no crossing', () => {
    expect(ask(false, 450n, { rows: [] })).toEqual({ bestBps: null, crosses: false, partial: false });
  });
});

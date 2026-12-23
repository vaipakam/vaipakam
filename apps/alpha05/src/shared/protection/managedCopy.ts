/**
 * The words of a payout review when the reader collects for an account they
 * manage (`manager.ts`) and not for themselves. What is paid is that
 * account's and goes into its vault, so a sentence that says "your payout" or
 * "your vault" has a twin here that names the account instead. A key with no
 * twin says nothing about whose money it is, or speaks of the reader as the
 * one acting (a matching reward is the collecting wallet's own).
 */
import type { CopyKey } from '../copy/useCopy';

export const TWIN: Partial<Record<CopyKey, CopyKey>> = {
  'loanClaim.laneLender': 'loanClaim.mLaneLender',
  'loanClaim.laneCollateral': 'loanClaim.mLaneCollateral',
  'loanClaim.laneHeld': 'loanClaim.mLaneHeld',
  'loanClaim.laneRental': 'loanClaim.mLaneRental',
  'loanClaim.laneSurplus': 'loanClaim.mLaneSurplus',
  'loanClaim.laneLiened': 'loanClaim.mLaneLiened',
  'loanClaim.laneBasketSlice': 'loanClaim.mLaneBasketSlice',
  'loanClaim.laneBasketRest': 'loanClaim.mLaneBasketRest',
  'loanClaim.slicesUnread': 'loanClaim.mSlicesUnread',
  'loanClaim.rowReceive': 'loanClaim.mRowReceive',
  'loanClaim.zeroClaim': 'loanClaim.mZeroClaim',
  'loanClaim.closes': 'loanClaim.mCloses',
  'loanClaim.closesAfterShares': 'loanClaim.mClosesAfterShares',
  'loanClaim.slicesKeptNote': 'loanClaim.mSlicesKeptNote',
  'loanClaim.retryCloses': 'loanClaim.mRetryCloses',
  'loanClaim.sellersNote': 'loanClaim.mSellersNote',
  'loanClaim.sellersUnreadNote': 'loanClaim.mSellersUnreadNote',
  'loanClaim.legSlices': 'loanClaim.mLaneBasketSlice',
  'loanClaim.legSliceKept': 'loanClaim.mLegSliceKept',
  'loanClaim.sliceKept': 'loanClaim.mSliceKept',
  'reserve.sectionTitle': 'reserve.mSectionTitle',
  'reserve.rowReserved': 'reserve.mRowReserved',
  'reserve.rowUnread': 'reserve.mRowUnread',
  'reserve.action': 'reserve.mAction',
  'reserve.title': 'reserve.mTitle',
  'reserve.collateralTitle': 'reserve.mCollateralTitle',
  'reserve.paused': 'reserve.mPaused',
  'reserve.changed': 'reserve.mChanged',
  'reserve.notDrawable': 'reserve.mNotDrawable',
  'reserve.collateralNotDrawable': 'reserve.mCollateralNotDrawable',
  'reserve.afterDrawable': 'reserve.mAfterDrawable',
  'reserve.collateralAfterDrawable': 'reserve.mCollateralAfterDrawable',
  'reserve.notWithdrawn': 'reserve.mNotWithdrawn',
  'reserve.rowsFailed': 'reserve.mRowsFailed',
  'reserve.reading': 'reserve.mReading',
  'reserve.discoveryStale': 'reserve.mDiscoveryStale',
  'reserve.discoveryIncomplete': 'reserve.mDiscoveryIncomplete',
  'reserve.chainReading': 'reserve.mChainReading',
  'reserve.chainFound': 'reserve.mChainFound',
  'reserve.chainPartial': 'reserve.mChainPartial',
  'reserve.chainFailed': 'reserve.mChainFailed',
  'reserve.empty': 'reserve.mEmpty',
  'reserve.lookupNothing': 'reserve.mLookupNothing',
  'kept.reading': 'kept.mReading',
  'kept.discoveryFailed': 'kept.mDiscoveryFailed',
  'kept.discoveryStale': 'kept.mDiscoveryStale',
  'kept.rowsFailed': 'kept.mRowsFailed',
  'kept.empty': 'kept.mEmpty',
  'kept.action': 'kept.mAction',
  'kept.moved': 'kept.mMoved',
};

/** `key`, or its twin when the reader acts for an account they manage. */
export function forReader(key: CopyKey, managed: string | null): CopyKey {
  return managed === null ? key : (TWIN[key] ?? key);
}

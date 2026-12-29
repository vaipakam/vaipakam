/**
 * #4537 — what a position's loan has locked as collateral now, from the
 * chain's position summary (`getNFTPositionSummary`).
 *
 * A basket leaves every single collateral field of the summary empty and
 * states each asset in `collateralLegs`, so reading the single fields alone
 * would say "nothing" for a loan that holds two or three assets. This is the
 * one place the app turns the summary into a list, so no screen has to know
 * which fields apply.
 */
import { zeroAddress } from 'viem';
import { cleanTokenLabel } from '@vaipakam/lib/tokenLabel';
import { formatTokenAmountExact } from '../lib/format';
import { AssetType } from '../lib/types';

/** `LibVaipakam.CollateralKind.Basket`. */
const KIND_BASKET = 1;
/** `LibVaipakam.LoanStatus`: the two states that keep collateral locked. */
const STATUS_ACTIVE = 0;
const STATUS_FALLBACK_PENDING = 4;

/** The summary's fields this reads, as viem decodes them. */
export interface CollateralSummary {
  loanId: bigint;
  loanStatus: number;
  principalAssetType: number;
  collateralAsset: string;
  collateralSymbol: string;
  collateralDecimals: number;
  /** Whether the chain read the token's decimals; an amount is never
   *  scaled without them. */
  collateralScaleKnown: boolean;
  collateralLockedNow: bigint;
  collateralAssetType: number;
  collateralKind: number;
  collateralLegs: readonly { asset: string; symbol: string; decimals: number; amount: bigint; scaleKnown: boolean }[];
}

/** One locked asset. `amount` is null for an NFT and for a token whose own
 *  details the chain could not read: its amount cannot be scaled then. */
export interface LockedAsset {
  asset: `0x${string}`;
  /** The token's cleaned symbol; '' when it gave none. */
  symbol: string;
  amount: string | null;
}

export interface LockedCollateral {
  basket: boolean;
  assets: LockedAsset[];
}

/** The chain writes "?" for a token whose symbol it could not read, and says
 *  apart whether it read the decimals. */
function lockedAsset(
  t: { asset: string; symbol: string; decimals: number; amount: bigint; scaleKnown: boolean },
  fungible: boolean,
): LockedAsset {
  return {
    asset: t.asset as `0x${string}`,
    symbol: t.symbol === '?' ? '' : cleanTokenLabel(t.symbol, 'symbol'),
    amount: fungible && t.scaleKnown ? formatTokenAmountExact(t.amount, t.decimals) : null,
  };
}

/**
 * The collateral locked for the position's loan now, or null when there is
 * none to state: no loan yet, a loan that has closed, or a rental.
 */
export function lockedCollateral(s: CollateralSummary): LockedCollateral | null {
  if (s.loanId === 0n) return null;
  if (s.loanStatus !== STATUS_ACTIVE && s.loanStatus !== STATUS_FALLBACK_PENDING) return null;
  if (s.principalAssetType !== AssetType.ERC20) return null;
  if (s.collateralKind === KIND_BASKET) {
    return {
      basket: true,
      assets: s.collateralLegs.map((l) => lockedAsset(l, true)),
    };
  }
  if (s.collateralAsset.toLowerCase() === zeroAddress) return null;
  return {
    basket: false,
    assets: [
      lockedAsset(
        {
          asset: s.collateralAsset,
          symbol: s.collateralSymbol,
          decimals: s.collateralDecimals,
          amount: s.collateralLockedNow,
          scaleKnown: s.collateralScaleKnown,
        },
        s.collateralAssetType === AssetType.ERC20,
      ),
    ],
  };
}

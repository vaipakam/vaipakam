/**
 * Browsing-surface token-risk badge (#1036 badges slice).
 *
 * The accept-review gate is the ENFORCEMENT point (fail-closed); this
 * badge is the EARLY WARNING on the surfaces where the user is still
 * choosing — the Offer Book rows and the guided-match cards — so a
 * booby-trapped offer is visibly marked before anyone clicks into it.
 * Browse-tier semantics are deliberately fail-open: a pending screen
 * shows nothing (no crying wolf while loading), 'unsupported' chains
 * show nothing (testnets would badge every faucet mock), and only a
 * concrete signal — flagged, cautioned, or positively-unscreenable —
 * renders. Absence of a badge is the default state everywhere, so it
 * never reads as a cleanliness claim.
 */
import { copy } from '../content/copy';
import { AssetType } from '../lib/types';
import {
  legVerdictKey,
  needsSecurityCheck,
  tokenCheckRunsHere,
  type ScreenableLeg,
  type TokenSecurityVerdict,
} from '../data/tokenSecurity';
import type { IndexedOffer } from '../data/indexer';
import { offerBasketShape } from '../data/basketLegs';

export type OfferRiskLevel = 'block' | 'warn' | 'unchecked';

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** The ERC-20 legs of an offer the screen applies to: the lending
 *  asset (or the rental's prepay asset — an NFT contract is not a
 *  token) plus the ERC-20 collateral, which for a basket is every leg the
 *  indexer has read. Curated legs drop out via needsSecurityCheck. Legs
 *  not read yet cannot be listed here: `offerRiskLevel` marks such an
 *  offer "unchecked", so it never reads as clear. */
export function offerScreenableLegs(offer: IndexedOffer): ScreenableLeg[] {
  const candidates: string[] = [];
  if (offer.assetType === AssetType.ERC20) {
    candidates.push(offer.lendingAsset);
  } else if (
    offer.prepayAsset &&
    offer.prepayAsset.toLowerCase() !== ZERO_ADDRESS
  ) {
    candidates.push(offer.prepayAsset);
  }
  const basket = offerBasketShape(offer);
  if (basket.kind === 'basket') {
    candidates.push(...(basket.legs ?? []).map((l) => l.asset));
  } else if (
    offer.collateralAssetType === AssetType.ERC20 &&
    offer.collateralAsset.toLowerCase() !== ZERO_ADDRESS
  ) {
    candidates.push(offer.collateralAsset);
  }
  return candidates
    .filter((address) => needsSecurityCheck(offer.chainId, address))
    .map((address) => ({ chainId: offer.chainId, address }));
}

/** The offer's collateral is a basket whose legs are not read yet, so the
 *  tokens it names are unknown. */
function basketLegsUnread(offer: IndexedOffer): boolean {
  const basket = offerBasketShape(offer);
  return basket.kind === 'basket' && (basket.legs === null || basket.legs.length === 0);
}

/** Worst concrete signal across the offer's screenable legs, or null
 *  when there is nothing to show (curated/clean legs, unscreened
 *  chain, or the screen is still loading). A basket whose legs are not read
 *  yet has tokens nothing screened, so it is at least "unchecked". */
export function offerRiskLevel(
  offer: IndexedOffer,
  verdicts: Record<string, TokenSecurityVerdict | undefined>,
): OfferRiskLevel | null {
  const rank: Record<OfferRiskLevel, number> = {
    block: 3,
    warn: 2,
    unchecked: 1,
  };
  let worst: OfferRiskLevel | null = basketLegsUnread(offer) ? 'unchecked' : null;
  for (const leg of offerScreenableLegs(offer)) {
    const v = verdicts[legVerdictKey(leg.chainId, leg.address)];
    const level: OfferRiskLevel | null =
      v === undefined
        ? null // still loading — no badge, not "unchecked"
        : v.kind === 'block'
          ? 'block'
          : v.kind === 'warn'
            ? 'warn'
            : v.kind === 'unknown'
              ? 'unchecked'
              : null; // clean | unsupported
    if (level !== null && (worst === null || rank[level] > rank[worst])) {
      worst = level;
    }
  }
  return worst;
}

/** True while any screenable leg of the offer has no verdict yet (#2535).
 *  `offerRiskLevel` reads that state as "nothing to show", which is the
 *  right browse-tier answer and the wrong RECOMMENDATION-tier one: a
 *  guided match must not be offered as a pick before its screen has
 *  answered. A leg the screen does not apply to (curated, or an NFT)
 *  is never pending. */
export function offerScreenPending(
  offer: IndexedOffer,
  verdicts: Record<string, TokenSecurityVerdict | undefined>,
): boolean {
  return offerScreenableLegs(offer).some(
    (leg) => verdicts[legVerdictKey(leg.chainId, leg.address)] === undefined,
  );
}

export function OfferRiskBadge({ level }: { level: OfferRiskLevel | null }) {
  if (level === null) return null;
  const text = copy.tokenSecurity.badge[level];
  const cls =
    level === 'block'
      ? 'badge-danger'
      : level === 'warn'
        ? 'badge-warn'
        : 'badge-neutral';
  return (
    <span
      className={`badge ${cls}`}
      title={level === 'unchecked' && !tokenCheckRunsHere() ? copy.tokenSecurity.copyNotRun : text.title}
    >
      {text.label}
    </span>
  );
}

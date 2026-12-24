/**
 * Offer Book — a browse surface (advanced navigation, still readable
 * in plain language). Each ERC-20/ERC-20 row deep-links into the
 * guided flow's review step ("Use this offer" → /borrow?offer=N for
 * lending offers, /lend?offer=N for borrow requests), so accepting
 * from the book shares the exact receipt/checklist/signing path.
 *
 * Advanced mode reveals power controls IN PLACE (H1: switching mode
 * never navigates): side filter, rate/duration sorting, an asset-
 * address filter, and a per-row detail line with the exact rate, the
 * offer id, expiry, and range bounds. Basic mode keeps the plain
 * newest-first list. Rates render as percent EVERYWHERE — integer
 * bps divide into at most two decimal places, so the percent form
 * is lossless and raw "N bps" never appears as visible text (user
 * directive 2026-07-22; spec: WebsiteReadme "human units").
 *
 * Empty-state honesty rule (audit F-20260702-001): "no offers" is
 * only said when the indexer POSITIVELY returned zero offers; a
 * failed load shows the unavailable state instead. A filter that
 * matches nothing says "no match for these filters" — never "the
 * market is empty".
 */
import { useMemo, useState } from 'react';
import { BookOpen, LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { copy } from '../content/copy';
import { PowerSurfaceNote } from '../components/PowerSurfaceNote';
import { AddressName } from '../components/AddressName';
import { SelectMenu } from '../components/SelectMenu';
import { useActiveOffers } from '../data/hooks';
import { useActiveChain } from '../chain/useActiveChain';
import { useMode } from '../app/ModeContext';
import { EmptyState, UnavailableState } from '../components/EmptyState';
import { MarketFreshnessNote } from '../components/MarketFreshnessNote';
import { offerCollateralText } from '../lib/offerCollateral';
import { basketCollateralText, offerBasketShape } from '../data/basketLegs';
import { useTokenMeta } from '../contracts/erc20';
import {
  OfferRiskBadge,
  offerRiskLevel,
  offerScreenableLegs,
  type OfferRiskLevel as RiskLevel,
} from '../components/TokenRiskBadge';
import { useBookTokenSecurity } from '../data/tokenSecurity';
import { ltvLegs, offerLtv, type OfferLtv } from '../data/offerLtv';
import { useAssetPricing } from '../data/useAssetPricing';
import { ShowMoreButton, useVisibleWindow } from '../lib/visibleWindow';
import { AssetType } from '../lib/types';
import {
  formatBpsAsPercent,
  formatDate,
  formatDurationDays,
  formatTokenAmount,
  shortAddress,
} from '../lib/format';
import type { IndexedOffer } from '../data/indexer';
import { isRentalListing as isRental, offerAcceptPath } from '../data/offerLinks';
import { listRowMoved } from '../data/positionFlowMoved';
import {
  MIN_SIZE_CHOICES,
  compareBySizeDesc,
  keepsAtMinSize,
  offerSize,
  offerSizeAsset,
  type MinSizeChoice,
} from '../data/offerSize';
import { useNumeraire } from '../data/useNumeraire';
import { offerTermNow } from '../lib/dueBy';

type SideFilter = 'all' | 'lending' | 'borrowing' | 'rentals';
type SortKey =
  | 'largest'
  | 'newest'
  | 'rate-low'
  | 'rate-high'
  | 'duration-short'
  | 'duration-long';

/** Comparable APR for sorting; rentals have no APR → null (sinks). */
function rateOf(offer: IndexedOffer): number | null {
  if (isRental(offer)) return null;
  return offer.offerType === 0
    ? offer.interestRateBps
    : offer.interestRateBpsMax;
}

function ltvText(ltv: OfferLtv): string | null {
  switch (ltv.kind) {
    case 'value': {
      const pct = formatBpsAsPercent(Number(ltv.bps));
      if (ltv.atFloor) return copy.offers.ltvValueAtFloor(pct);
      return ltv.ranged ? copy.offers.ltvValueRanged(pct) : copy.offers.ltvValue(pct);
    }
    case 'illiquid':
      return copy.offers.ltvIlliquid;
    case 'tooSmall':
      return copy.offers.ltvTooSmall;
    case 'unknown':
      return copy.offers.ltvUnknown;
    case 'loading':
      return copy.offers.ltvLoading;
    case 'partFilled':
      return copy.offers.ltvPartFilled;
    case 'none':
      return null;
  }
}

function OfferRow({
  offer,
  risk,
  ltv,
}: {
  offer: IndexedOffer;
  risk: RiskLevel | null;
  /** #2384 — the card's loan-to-value, resolved for the visible page. */
  ltv: OfferLtv;
}) {
  const { address } = useActiveChain();
  const { isAdvanced } = useMode();
  const isLending = offer.offerType === 0;
  const isRentalListing = isRental(offer);
  // A rental listing's "lending asset" is the NFT contract and its
  // price lives in the prepay asset — never format it through the
  // ERC-20 loan template (it renders "… / 0% yearly / 0x0000…0000").
  const meta = useTokenMeta(isRentalListing ? undefined : offer.lendingAsset);
  const prepayMeta = useTokenMeta(isRentalListing ? offer.prepayAsset : undefined);
  const hasCollateral =
    offer.collateralAsset.toLowerCase() !==
    '0x0000000000000000000000000000000000000000';
  // ERC-20 details only: an NFT has no decimals, and asking would only
  // produce a failed read (#2378 r1).
  const collateralMeta = useTokenMeta(
    hasCollateral && offer.collateralAssetType === AssetType.ERC20 ? offer.collateralAsset : undefined,
  );
  // #4537 part F — a basket row's collateral is its legs, not the single
  // columns (which are empty). Fixed hook count: three leg slots.
  const basket = offerBasketShape(offer);
  const basketLegs = basket.kind === 'basket' ? basket.legs : null;
  const legMetas = [
    useTokenMeta(basketLegs?.[0]?.asset as `0x${string}` | undefined),
    useTokenMeta(basketLegs?.[1]?.asset as `0x${string}` | undefined),
    useTokenMeta(basketLegs?.[2]?.asset as `0x${string}` | undefined),
  ];

  const notMine =
    !address || offer.creator.toLowerCase() !== address.toLowerCase();
  // #3205 — a sale listing, offset offer or refinance request whose loan
  // position moved since it was posted can never complete. The row stays
  // and says so; no button is offered for it.
  const rowMoved = listRowMoved(offer);
  const positionMoved = rowMoved === 'yes';
  // #4245 — a position-bound row the indexer cannot place is stated as
  // unknown, never presented as certainly takeable; the review checks.
  const positionUnknown = rowMoved === 'unknown';
  const acceptable =
    notMine &&
    !positionMoved &&
    // Partially-filled offers are matcher-only — direct acceptOffer
    // reverts OfferPartiallyFilled, so never offer the button.
    BigInt(offer.amountFilled || '0') === 0n &&
    (isRentalListing ||
      (offer.assetType === AssetType.ERC20 &&
        offer.collateralAssetType === AssetType.ERC20));
  // #2378 r6 — why someone else's row has no button. Only for other
  // people's offers: your own row is not takeable by you, which needs
  // no explanation.
  const notTakeableReason =
    !notMine || acceptable
      ? null
      : positionMoved
        ? copy.offers.notTakeableMoved
      : BigInt(offer.amountFilled || '0') !== 0n
        ? copy.offers.notTakeablePartial
        : copy.offers.notTakeableNft;
  const acceptHref = offerAcceptPath(offer);

  const title = isRentalListing
    ? `${copy.offers.rentalListing} · ${shortAddress(offer.lendingAsset)} #${offer.tokenId}${
        offer.assetType === AssetType.ERC1155 ? ` ×${offer.quantity}` : ''
      }`
    : `${isLending ? copy.offers.lenderOffer : copy.offers.borrowerOffer} · ${
        meta.data
          ? formatTokenAmount(
              isLending ? offer.amountMax : offer.amount,
              meta.data.decimals,
            )
          : '…'
      } ${meta.data?.symbol ?? ''}`;

  const sub = isRentalListing
    ? `${
        prepayMeta.data
          ? copy.offers.perDayInline(
              formatTokenAmount(offer.amount, prepayMeta.data.decimals),
              prepayMeta.data.symbol,
            )
          : copy.offers.dailyFeeLoading
      } · ${formatDurationDays(offerTermNow(offer))} · ${copy.offers.feesPrepaid}`
    : `${formatBpsAsPercent(
        isLending ? offer.interestRateBps : offer.interestRateBpsMax,
      )} ${copy.offers.yearly} · ${formatDurationDays(offerTermNow(offer))} · ${copy.offers.collateralLabel} ${
        offer.isSaleVehicle
          ? // #2378 r4 — a sale vehicle's own row carries zero collateral by
            // design: the collateral stays with the running loan being sold.
            copy.offers.collateralOfRunningLoan
          : basket.kind === 'basket'
          ? basketCollateralText({
              legs: basketLegs,
              isLending,
              metaOf: (asset) => {
                const i = (basketLegs ?? []).findIndex(
                  (l) => l.asset.toLowerCase() === asset.toLowerCase(),
                );
                const m = i >= 0 && i < 3 ? legMetas[i]?.data : undefined;
                return m ? { symbol: m.symbol, decimals: m.decimals } : undefined;
              },
              formatAmount: formatTokenAmount,
              labels: {
                notRead: copy.offers.collateralBasketNotRead,
                accepts: copy.offers.collateralBasketAccepts,
                pledges: copy.offers.collateralBasketPledges,
              },
            })
          : hasCollateral
          ? // UX3-007 — the AMOUNT, not just the symbol: for a lender
            // pressing "Fund this request" it is the deciding number. The
            // same figure the guided flow's match rows and review show.
            // #2378 r1 — an NFT is named by token id / quantity, and an
            // ERC-20 whose details are loading or failed says so, instead
            // of falling back to a bare contract address.
            offerCollateralText({
              assetType: offer.collateralAssetType,
              asset: offer.collateralAsset,
              amount: offer.collateralAmount,
              tokenId: offer.collateralTokenId,
              quantity: offer.collateralQuantity,
              meta: collateralMeta.data,
              metaFailed: collateralMeta.isError,
              // A borrower offer's indexed collateral is its committed floor;
              // #2382 — and its range, once the indexer has read it.
              floorOnly: !isLending,
              borrowerRange: isLending
                ? undefined
                : {
                    ceiling: offer.collateralAmountMax ?? null,
                    filled: offer.collateralAmountFilled ?? null,
                  },
              // #2378 r8 — a lender offer's figure is its full-amount
              // requirement; say so where it can be taken in part.
              scalesWithAmount:
                isLending &&
                (BigInt(offer.amountMax || '0') > BigInt(offer.amount || '0') ||
                  BigInt(offer.amountFilled || '0') > 0n),
              labels: {
                amountLoading: copy.offers.collateralAmountLoading,
                amountRaw: copy.offers.collateralAmountRaw,
                inBaseUnits: copy.offers.collateralInBaseUnits,
                atLeast: copy.offers.collateralAtLeast,
                forFullOffer: copy.offers.collateralForFullOffer,
                range: copy.offers.collateralRange,
                rangeRemaining: copy.offers.collateralRangeRemaining,
                single: copy.offers.collateralSingle,
                remainingBelowFloor: copy.offers.collateralRemainingBelowFloor,
              },
            })
          : copy.offers.collateralNone
      }${
        // UX3-007 — say so when the collateral is illiquid: on default it is
        // handed over as-is rather than sold. Only on a POSITIVE flag — a
        // signed off-chain row carries 0 for "not assessed", so absence is
        // never presented as "liquid". The guided review re-checks live.
        !offer.isSaleVehicle && hasCollateral && offer.collateralLiquidity === 1
          ? ` · ${copy.offers.illiquidCollateralTag}`
          : ''
      }${ltvText(ltv) ? ` · ${ltvText(ltv)}` : ''}${
        // #2528 — a borrow request tagged with the running loan it asks to
        // refinance. Only on a POSITIVE tag: null is an unread tag (unknown),
        // so its absence is never presented as "not a refinance request".
        (offer.refinanceTargetLoanId ?? 0) > 0
          ? ` · ${copy.offers.refinanceRequestTag(String(offer.refinanceTargetLoanId))}`
          : ''
      }`;

  // Advanced detail line: the exact numbers a DEX-versed user expects
  // to see before clicking through — id, rate, expiry, range bounds.
  const advancedBits: string[] = [];
  if (isAdvanced) {
    advancedBits.push(`offer #${offer.offerId}`);
    if (!isRentalListing) {
      const bps = isLending ? offer.interestRateBps : offer.interestRateBpsMax;
      advancedBits.push(copy.offers.rateInline(formatBpsAsPercent(bps)));
      // Range offers: a lender can post a size band, a borrower a rate
      // band — direct accept binds one end, matching can fill within.
      if (isLending && offer.amount !== offer.amountMax && meta.data) {
        advancedBits.push(
          `size ${formatTokenAmount(offer.amount, meta.data.decimals)}–${formatTokenAmount(offer.amountMax, meta.data.decimals)} ${meta.data.symbol}`,
        );
      }
      // Borrow requests posted by this app carry floor 0 / ceiling Y by
      // design — a zero floor is still a real band, so don't suppress it.
      if (!isLending && offer.interestRateBpsMax !== offer.interestRateBps) {
        advancedBits.push(
          copy.offers.rateBand(
            formatBpsAsPercent(offer.interestRateBps),
            formatBpsAsPercent(offer.interestRateBpsMax),
          ),
        );
      }
      // Always state the flag both ways — on rows where it's absent an
      // advanced user can't tell "disabled" from "not rendered".
      advancedBits.push(
        offer.allowsPartialRepay
          ? copy.offers.advancedPartialRepayOk
          : copy.offers.advancedNoPartialRepay,
      );
    }
    advancedBits.push(
      offer.expiresAt
        ? copy.offers.expiresLabel(formatDate(offer.expiresAt))
        : copy.offers.advancedNoExpiry,
    );
  }

  return (
    <div className="item-row">
      <span className="row-main">
        <span className="row-title">
          {title} <OfferRiskBadge level={risk} />
        </span>
        <br />
        <span className="row-sub">
          {sub} · {copy.offers.byCreator} <AddressName address={offer.creator} />
        </span>
        {notTakeableReason ? (
          <>
            <br />
            <span className="row-sub muted">{notTakeableReason}</span>
          </>
        ) : positionUnknown && notMine ? (
          <>
            <br />
            <span className="row-sub muted">{copy.offers.notTakeableUnknown}</span>
          </>
        ) : null}
        {isAdvanced && advancedBits.length > 0 ? (
          <>
            <br />
            <span className="row-sub muted">{advancedBits.join(' · ')}</span>
          </>
        ) : null}
      </span>
      {acceptable ? (
        <Link to={acceptHref} className="btn btn-primary btn-sm">
          {/* UX-018 — role-specific CTA: "Use this offer" hid the money
              direction. Taking a LENDER offer makes you the borrower;
              taking a BORROW request makes you the lender. A sale
              vehicle is a borrower-STYLE row (offerType 1) but accepting
              it BUYS a running lender position, not funds a new borrow —
              so it must not read "Fund this request" (Codex #1175 r1). */}
          {isRentalListing
            ? copy.offers.ctaRent
            : offer.isSaleVehicle
              ? copy.offers.ctaBuyPosition
              : isLending
                ? copy.offers.ctaBorrow
                : copy.offers.ctaFund}
        </Link>
      ) : (
        <span className={`badge ${isLending ? 'badge-info' : 'badge-neutral'}`}>
          {isLending ? copy.offers.badgeLender : copy.offers.badgeBorrower}
        </span>
      )}
    </div>
  );
}

export function Offers() {
  const offers = useActiveOffers();
  const { isAdvanced } = useMode();
  const { readChain } = useActiveChain();

  const [side, setSide] = useState<SideFilter>('all');
  // #3242 — the book ranks largest first by default, so the market's real
  // depth leads and a run of tiny offers sinks instead of crowding the top.
  const [sort, setSort] = useState<SortKey>('largest');
  const [assetFilter, setAssetFilter] = useState('');
  const [minSize, setMinSize] = useState<MinSizeChoice>(0);
  // Sizes are in the protocol's reference currency; the unit is read, never
  // assumed, and named generically when the read fails.
  const numeraire = useNumeraire();
  const sizeUnit = numeraire?.symbol ?? copy.offers.filters.minSizeUnitUnknown;

  // Basic mode ignores the power controls entirely (they aren't
  // rendered), so switching back to Basic restores the plain list.
  // Naive-user redesign — "Show" and "Sort by" are plain choices anyone
  // can use, so they apply in Basic mode too. The raw asset-ADDRESS filter
  // stays an Advanced tool.
  const activeSide: SideFilter = side;
  const activeSort: SortKey = sort;
  const activeAssetFilter = isAdvanced ? assetFilter.trim().toLowerCase() : '';

  // #3242 — sizing needs the price of every row's lending asset, not only
  // the visible window's: the filter and the ranking act on the whole book.
  // The distinct assets are few, so this is one small batched read.
  const sizePricing = useAssetPricing(
    Array.isArray(offers.data)
      ? offers.data.flatMap((o) => {
          const asset = offerSizeAsset(o);
          return asset ? [asset] : [];
        })
      : [],
  );

  const visible = useMemo(() => {
    if (!Array.isArray(offers.data)) return offers.data;
    const sizes = new Map(offers.data.map((o) => [o.offerId, offerSize(o, sizePricing)]));
    const sizeOf = (o: IndexedOffer) => sizes.get(o.offerId) ?? { kind: 'none' as const };
    let rows = offers.data.filter((o) => {
      if (!keepsAtMinSize(sizeOf(o), minSize)) return false;
      const lending = o.offerType === 0;
      const rental = isRental(o);
      if (activeSide === 'lending' && (!lending || rental)) return false;
      if (activeSide === 'borrowing' && lending) return false;
      if (activeSide === 'rentals' && !rental) return false;
      if (
        activeAssetFilter &&
        !o.lendingAsset.toLowerCase().includes(activeAssetFilter) &&
        !o.collateralAsset.toLowerCase().includes(activeAssetFilter) &&
        !(o.prepayAsset ?? '').toLowerCase().includes(activeAssetFilter)
      ) {
        return false;
      }
      return true;
    });
    if (activeSort !== 'newest') {
      rows = [...rows].sort((a, b) => {
        switch (activeSort) {
          case 'largest':
            return compareBySizeDesc(sizeOf(a), sizeOf(b));
          case 'rate-low': {
            // Rentals have no APR — sink them below every priced row.
            const ra = rateOf(a) ?? Number.POSITIVE_INFINITY;
            const rb = rateOf(b) ?? Number.POSITIVE_INFINITY;
            return ra - rb;
          }
          case 'rate-high': {
            const ra = rateOf(a) ?? Number.NEGATIVE_INFINITY;
            const rb = rateOf(b) ?? Number.NEGATIVE_INFINITY;
            return rb - ra;
          }
          case 'duration-short':
            return offerTermNow(a) - offerTermNow(b);
          case 'duration-long':
            return offerTermNow(b) - offerTermNow(a);
          default:
            return 0;
        }
      });
    }
    return rows;
  }, [offers.data, activeSide, activeSort, activeAssetFilter, minSize, sizePricing]);

  // #1247 PAG-002 — the render window. The filtered/sorted array can
  // hold up to the 500-row data cap; rows (and their per-row reads)
  // render a page at a time. The window collapses when any
  // row-removing/reordering control changes — a deep window over a
  // DIFFERENT list must not persist.
  const bookWindow = useVisibleWindow(
    Array.isArray(visible) ? visible : [],
    // Chain identity too (Codex #1265 r2): a network switch with the
    // same filters must collapse the window over the NEW book.
    `${readChain.chainId}|${activeSide}|${activeSort}|${activeAssetFilter}|${minSize}`,
  );

  // #1036 badges: one batched screen for every distinct non-curated
  // leg on the visible WINDOW (rows keep their own chainId) — the
  // screen set grows with Show-more, in step with the rows it badges
  // (#1247 PAG-002). Browse tier is early-warning only — rows are
  // never hidden here, the book must not lie about what the market
  // holds; the accept gate downstream is the enforcement point.
  const screenLegs = useMemo(
    () => bookWindow.shown.flatMap(offerScreenableLegs),
    [bookWindow.shown],
  );
  const verdicts = useBookTokenSecurity(screenLegs);
  // #2384 — one batched pricing read for the ERC-20 legs on the visible
  // WINDOW (it grows with Show-more, like the badge screen above).
  const pricing = useAssetPricing(
    bookWindow.shown.flatMap((o) => {
      const legs = ltvLegs(o);
      return legs ? [legs.lending, legs.collateral] : [];
    }),
  );

  // Only ROW-REMOVING controls count (sort can never empty a list),
  // and the filter-empty copy may only ever appear when the unfiltered
  // book actually has rows — a truly empty market must say so even
  // with filters set (empty-state honesty rule).
  const filtersActive = activeSide !== 'all' || activeAssetFilter !== '' || minSize !== 0;
  const marketHasRows = Array.isArray(offers.data) && offers.data.length > 0;

  return (
    <div>
      <h1 className="page-title">{copy.offers.title}</h1>
      <p className="page-lede">{copy.offers.lede}</p>

      {/* UX-026 — orient Basic-mode visitors landing here by URL. */}
      <PowerSurfaceNote body={copy.powerSurface.bodyOffers} />

      <MarketFreshnessNote />

      <div className="card" style={{ marginBottom: 16 }}>
          <div className="cluster" style={{ flexWrap: 'wrap', gap: 12 }}>
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="book-side">{copy.offers.filters.showLabel}</label>
              <SelectMenu
                id="book-side"
                value={side}
                onChange={(next) => setSide(next as SideFilter)}
                options={[
                  { value: 'all', label: copy.offers.filters.sideAll },
                  { value: 'lending', label: copy.offers.filters.sideLending },
                  { value: 'borrowing', label: copy.offers.filters.sideBorrowing },
                  { value: 'rentals', label: copy.offers.filters.sideRentals },
                ]}
              />
            </div>
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="book-sort">{copy.offers.filters.sortLabel}</label>
              <SelectMenu
                id="book-sort"
                value={sort}
                onChange={(next) => setSort(next as SortKey)}
                options={[
                  { value: 'largest', label: copy.offers.filters.sortLargest },
                  { value: 'newest', label: copy.offers.filters.sortNewest },
                  { value: 'rate-low', label: copy.offers.filters.sortRateLow },
                  { value: 'rate-high', label: copy.offers.filters.sortRateHigh },
                  { value: 'duration-short', label: copy.offers.filters.sortDurationShort },
                  { value: 'duration-long', label: copy.offers.filters.sortDurationLong },
                ]}
              />
            </div>
            <div className="field" style={{ margin: 0 }}>
              <label htmlFor="book-min-size">{copy.offers.filters.minSizeLabel}</label>
              <SelectMenu
                id="book-min-size"
                value={String(minSize)}
                onChange={(next) => setMinSize(Number(next) as MinSizeChoice)}
                options={MIN_SIZE_CHOICES.map((n) => ({
                  value: String(n),
                  label:
                    n === 0
                      ? copy.offers.filters.minSizeAny
                      : copy.offers.filters.minSizeAtLeast(n.toLocaleString('en-US'), sizeUnit),
                }))}
              />
            </div>
            {isAdvanced ? (
              <div className="field" style={{ margin: 0, flex: 1, minWidth: 220 }}>
                <label htmlFor="book-asset">{copy.offers.filters.assetLabel}</label>
                <input
                  id="book-asset"
                  className="input"
                  placeholder={copy.offers.filters.assetPlaceholder}
                  value={assetFilter}
                  onChange={(e) => setAssetFilter(e.target.value)}
                  spellCheck={false}
                  autoComplete="off"
                />
              </div>
            ) : null}
          </div>
          {/* #3242 — size is measured at the protocol's oracle price; a row
              in a token with no reliable price has no measured size, so the
              filter never hides it and the ranking places it last. Said
              whenever size shapes the list, never implied. */}
          {minSize !== 0 || activeSort === 'largest' ? (
            <p className="muted" data-testid="book-size-note" style={{ margin: '12px 0 0' }}>
              {copy.offers.filters.sizeNote}
            </p>
          ) : null}
        </div>

      {offers.isLoading ? (
        <EmptyState icon={LoaderCircle} title={copy.offers.loading} />
      ) : visible === null || visible === undefined ? (
        <UnavailableState body={copy.offers.unavailable} failed={offers.failedRead} />
      ) : visible.length === 0 ? (
        filtersActive && marketHasRows ? (
          // The MARKET isn't empty — the filters matched nothing.
          <EmptyState
            icon={BookOpen}
            title={copy.offers.filteredEmptyTitle}
            body={copy.offers.filteredEmptyBody}
            action={
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => {
                  setSide('all');
                  setSort('largest');
                  setAssetFilter('');
                  setMinSize(0);
                }}
              >
                {copy.offers.filters.clear}
              </button>
            }
          />
        ) : (
          <EmptyState
            icon={BookOpen}
            title={copy.offers.emptyTitle}
            body={copy.offers.emptyBody}
            action={
              <Link to="/" className="btn btn-primary">
                {copy.offers.createOffer}
              </Link>
            }
          />
        )
      ) : (
        <>
          <div className="row-list">
            {bookWindow.shown.map((o) => (
              <OfferRow
                key={o.offerId}
                offer={o}
                risk={offerRiskLevel(o, verdicts)}
                ltv={offerLtv(o, pricing)}
              />
            ))}
          </div>
          <ShowMoreButton
            hasMore={bookWindow.hasMore}
            hiddenCount={bookWindow.hiddenCount}
            nextCount={bookWindow.nextCount}
            onClick={bookWindow.loadMore}
          />
          <p className="muted" style={{ marginTop: 16 }}>
            {/* Copy follows the role-specific card CTAs (Codex #1175 r2)
                — the button no longer reads "Use this offer". Sentence
                spacing lives inside the footerParts strings. */}
            {copy.offers.footerParts.lead}
            <Link to="/borrow">{copy.offers.footerParts.borrowLink}</Link>
            {copy.offers.footerParts.mid}
            <Link to="/lend">{copy.offers.footerParts.lendLink}</Link>
            {copy.offers.footerParts.tail}
          </p>
        </>
      )}
    </div>
  );
}

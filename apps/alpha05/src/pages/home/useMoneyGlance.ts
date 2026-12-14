import { useFrozenState } from '../../shared/sanctions/FrozenNotice';
import { useReadySum } from '../../shared/claims/ReadyToClaim';
import { useLoanClaims } from '../../shared/claims/useLoanClaims';
import { groupByAsset, sumFigure, GLANCE_FIGURES, type GlanceAsset, type GlanceFigure, type GlanceLine, type GlanceResult } from '../../shared/money/glance';
import { readGlanceValuation, borrowedAssets } from '../../shared/money/glanceRead';
import { ASSET_ERC20 } from '../../shared/positions/model';
import type { PositionBookRead } from '../../shared/positions/usePositionBook';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { holdingFigures } from '../../shared/vault/holdings';
import { useVaultHoldings } from '../../shared/vault/useVaultHoldings';

/** One figure as Home states it: still reading, or its result. */
export type GlanceState = { kind: 'reading' } | GlanceResult;

export interface MoneyGlance {
  figures: Record<GlanceFigure, GlanceState>;
  /** The block the prices and owed amounts are read at, and its time; null
   *  before an answer. The balances come from each source's own latest read. */
  asOf: { block: bigint; at: number } | null;
  /** Why the valuation read failed, when it did. */
  failed: string | null;
}

/** A figure's lines, or null while a read behind it is still out; a failed
 *  read is a complete-false input, so the figure says "not read". */
interface Pending {
  assets: GlanceAsset[];
  complete: boolean;
  /** Amounts the figure knows exist but cannot state yet (a payout on a
   *  loan in fallback, whose claim runs a match first). */
  notCounted?: number;
}

/** A read the figure may state: answered, and its last refresh did not
 *  fail. A cached answer whose refresh failed is withheld ("not read")
 *  rather than shown beside fresher figures as if it were current. */
const current = (r: { data: unknown; error: string | null }) => r.data !== null && r.error === null;

/**
 * #4521 — Home's four money figures for the connected wallet, from the
 * reads the Vault, Positions and Claims pages already state (one vault
 * holdings read, one position book, one claims sum), valued at one block.
 */
export function useMoneyGlance(book: PositionBookRead): MoneyGlance {
  const { holdings } = useVaultHoldings(book);
  const { claims } = useLoanClaims();
  const frozen = useFrozenState(book.diamond, book.chain ? book.account : null);
  const ready = useReadySum(claims, frozen, book.account);

  const free: Pending | null =
    holdings.data !== null
      ? {
          // An NFT collection the deposit record names is held with no price
          // and its tokens are not listed, so it is named, never left out.
          assets: groupByAsset([
            ...holdings.data.rows.map((r): GlanceLine => ({ asset: r.asset, amount: holdingFigures(r).withdrawable, priceable: r.standard === 'erc20' })),
            ...holdings.data.collections.map((c): GlanceLine => ({ asset: c.asset, amount: 0n, priceable: false, uncounted: true })),
          ]),
          complete: holdings.data.listComplete && holdings.data.positionsComplete && current(holdings),
        }
      : holdings.state === 'failed'
        ? { assets: [], complete: false }
        : null;

  const loans = book.loans.data;
  const loansFailed = loans === null && book.loans.state === 'failed';
  const lentRows = (loans?.rows ?? []).filter((r) => !r.borrowerSide);
  const borrowedRows = (loans?.rows ?? []).filter((r) => r.borrowerSide);
  const lent: Pending | null = loans
    ? {
        assets: groupByAsset(lentRows.map((r) => ({ asset: r.loan.principalAsset, amount: r.loan.principal, priceable: Number(r.loan.assetType) === ASSET_ERC20 }))),
        complete: loans.complete && current(book.loans),
      }
    : loansFailed
      ? { assets: [], complete: false }
      : null;
  // An ERC-20 borrowing owes its settlement figure, read at the valuation
  // block; an NFT rental's is not a figure the protocol values.
  const borrowings = borrowedRows.filter((r) => Number(r.loan.assetType) === ASSET_ERC20).map((r) => ({ loanId: r.loan.id, asset: r.loan.principalAsset }));
  const rentals = groupByAsset(
    borrowedRows.filter((r) => Number(r.loan.assetType) !== ASSET_ERC20).map((r) => ({ asset: r.loan.principalAsset, amount: 1n, priceable: false })),
  );

  const claimData = claims.data;
  const claim: Pending | null = claimData
    ? {
        assets: groupByAsset(ready.totals.map((t) => ({ asset: t.asset, amount: t.amount, priceable: t.assetType === ASSET_ERC20 }))),
        complete: claimData.complete && ready.unread === 0 && current(claims) && current(book.payouts),
        notCounted: ready.contingent,
      }
    : claims.state === 'failed' || book.payouts.state === 'failed'
      ? { assets: [], complete: false }
      : null;

  const settled = free !== null && lent !== null && claim !== null;
  const sig = [
    ...(free?.assets ?? []).map((a) => `f:${a.asset}:${String(a.amount)}`),
    ...(lent?.assets ?? []).map((a) => `l:${a.asset}:${String(a.amount)}`),
    ...(claim?.assets ?? []).map((a) => `c:${a.asset}:${String(a.amount)}`),
    ...borrowings.map((b) => `b:${b.loanId}`),
  ].join(',');
  const valuation = useOwnRead(
    ['home', 'glance', book.diamond, sig],
    (c) => readGlanceValuation(c, book.diamond, { free: free!.assets, lent: lent!.assets, claim: claim!.assets, borrowings }),
    { enabled: book.chain !== null && settled },
  );

  const v = valuation.data;
  const figure = (name: GlanceFigure, pending: Pending | null): GlanceState => {
    if (pending === null) return { kind: 'reading' };
    if (!pending.complete) return { kind: 'notRead' };
    if (v === null) return valuation.state === 'failed' ? { kind: 'notRead' } : { kind: 'reading' };
    if (valuation.error !== null) return { kind: 'notRead' };
    const result = sumFigure(pending, v.values[name]);
    return pending.notCounted && result.kind !== 'notRead' ? { ...result, notCounted: pending.notCounted } : result;
  };
  const borrowedPending: Pending | null =
    lent === null ? null : { assets: v ? [...borrowedAssets(borrowings, v.owed), ...rentals] : [], complete: lent.complete };
  const figures = {} as Record<GlanceFigure, GlanceState>;
  for (const name of GLANCE_FIGURES) {
    figures[name] = name === 'free' ? figure(name, free) : name === 'lent' ? figure(name, lent) : name === 'claim' ? figure(name, claim) : figure(name, borrowedPending);
  }
  return {
    figures,
    asOf: v && valuation.error === null ? { block: v.block, at: v.at } : null,
    failed: valuation.error !== null ? valuation.error : null,
  };
}


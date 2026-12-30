/**
 * Loan risk reads: the health factor and loan-to-value as a close-out of
 * the loan would read them now (`previewAsCloseOut`), and on the position
 * page the collateral price the liquidation price is derived from (#2531)
 * and whether the figures rest on one price source. A loan whose legs
 * opened without a price has no ratio; that's not an error, it's the
 * protocol saying "no automatic liquidation applies here", and the UI copy
 * reflects exactly that. A price that can't be used NOW is the other case:
 * the read fails, the screen says so, and it keeps asking.
 *
 * Every read is one Multicall3 aggregate (`loanRiskReads.ts`), so the
 * health factor, the LTV and the price behind the liquidation price share
 * one block, and the loan's own answers are told from a provider failure
 * by where they sit, not by error class.
 *
 * The health factor is 1e18-scaled; the LTV is in basis points.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { useActiveChain } from '../chain/useActiveChain';
import { tipAware } from '../chain/railHealth';
import { readAggregate } from '../contracts/aggregate';
import { copy } from '../content/copy';
import { formatBpsAsPercent, formatTokenAmountUp } from '../lib/format';
import { freshData } from '../lib/freshData';
import {
  loanRiskFromSlots,
  loanRiskReadPlan,
  type LoanRisk,
  type RiskCollateral,
} from './loanRiskReads';

export type { LiquidationPrice, LoanRisk, RiskCollateral } from './loanRiskReads';

/** What the risk read currently knows. `data` is present only while the
 *  LATEST read succeeded (`freshData`): a health factor, LTV or
 *  liquidation price that failed to refresh is unknown, not the last
 *  figure the app heard, since interest and prices move the line between
 *  reads. `isError` tells "the read failed" from "still checking". */
export interface LoanRiskRead {
  data: LoanRisk | undefined;
  isError: boolean;
}

/** `detail` is the position page's: it adds the price basis to the read, and
 *  with a `collateral` the liquidation price. List rows pass neither. */
export function useLoanRisk(
  loanId: number | undefined,
  enabled: boolean,
  detail?: { collateral?: RiskCollateral },
): LoanRiskRead {
  const collateral = detail?.collateral;
  const priceBasis = detail !== undefined;
  const { readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });

  const query = useQuery({
    // The details asked for are part of the key: they change the plan.
    queryKey: [
      'loanRisk',
      readChain.chainId,
      loanId,
      collateral?.asset.toLowerCase() ?? '',
      collateral?.decimals ?? '',
      priceBasis,
    ],
    enabled: enabled && loanId !== undefined && Boolean(publicClient),
    // Stop polling once a loan is known unpriceable — that
    // classification doesn't change for an open loan. Otherwise the
    // cadence is tipAware (RPC read-diet PR A, Codex #1228 r5): the
    // root is in the tip subset, so the per-block nudge carries HF/LTV
    // freshness while both rails deliver and 60s stands as the
    // fallback.
    refetchInterval: (query) =>
      query.state.data?.priced === false
        ? false
        : tipAware('loanRisk', 60_000, Boolean(readChain.wsUrl))(),
    queryFn: async (): Promise<LoanRisk> => {
      const plan = loanRiskReadPlan({
        diamond: readChain.diamondAddress as `0x${string}`,
        loanId: BigInt(loanId!),
        collateral,
        priceBasis,
      });
      // ONLY the protocol's own "this loan has no ratio" reads as
      // priced:false (`loanRiskFromSlots`). An RPC outage rejects
      // `readAggregate`, and a price that can't be used now throws in the
      // mapper: both surface as a query ERROR and keep polling — otherwise
      // a possibly liquidatable loan would show as "no automatic
      // liquidation applies".
      const slots = await readAggregate(
        publicClient!,
        plan.map((e) => e.contract),
      );
      return loanRiskFromSlots(plan, slots);
    },
  });
  // Every consumer reads "no data" as unknown, so the stale answer is
  // dropped HERE rather than at each of them (#2996 r2).
  return { data: freshData(query), isError: query.isError };
}

const WAD = 10n ** 18n;

export interface HealthView {
  label: string;
  badge: 'ok' | 'warn' | 'danger';
  /** e.g. "1.82" */
  ratio: string;
  /** The loan-to-value, which the protocol reports in basis points, e.g. "55%";
   *  null when it has none for this loan. */
  ltvPct: string | null;
  /** How far the collateral's VALUE can fall before liquidation
   *  (health factor 1.0) — e.g. "45%". Health scales linearly with
   *  collateral value, so the drop is 1 − 1/HF; null when already
   *  at/below the liquidation line. Derived, no price feed needed —
   *  and therefore approximate if the LOAN side's value also moves. */
  dropToLiquidationPct: string | null;
}

/** Plain-language health labels; thresholds mirror the protocol:
 *  liquidation at HF < 1.0, admission floor 1.5. */
export function healthView(risk: LoanRisk): HealthView {
  const hf = risk.healthFactor;
  const label =
    hf < WAD
      ? copy.risk.liquidatable
      : hf < (11n * WAD) / 10n
        ? copy.risk.danger
        : hf < (15n * WAD) / 10n
          ? copy.risk.watch
          : copy.risk.healthy;
  const badge: HealthView['badge'] =
    hf < WAD ? 'danger' : hf < (15n * WAD) / 10n ? 'warn' : 'ok';
  return {
    label,
    badge,
    ratio: (Number(hf) / 1e18).toFixed(2),
    ltvPct: risk.ltv === null ? null : formatBpsAsPercent(Number(risk.ltv)),
    // Suppressed below 1% — "falls about 0%" next to a non-liquidatable
    // badge reads as a contradiction exactly for the borrower hovering
    // at the line, who needs clarity most.
    dropToLiquidationPct: (() => {
      if (hf <= WAD) return null;
      const pct = Math.round((1 - 1e18 / Number(hf)) * 100);
      return pct >= 1 ? `${pct}%` : null;
    })(),
  };
}

/** The Advanced line beside the health badge. A loan the protocol has no
 *  loan-to-value for states its health factor alone. */
export function healthDetailText(view: HealthView): string {
  const drop = view.dropToLiquidationPct ? copy.risk.advancedDetailDrop(view.dropToLiquidationPct) : '';
  return view.ltvPct === null
    ? copy.risk.advancedDetailHealth(view.ratio, drop)
    : copy.risk.advancedDetail(view.ratio, view.ltvPct, drop);
}

/**
 * The liquidation-price sentence for the position page (#2531). Every
 * branch states what it knows or why it has no figure; no branch renders a
 * zero price.
 *
 * `collateralSymbol` is `undefined` when the collateral token's details
 * could not be read, in which case the read was never asked for the price
 * and `risk.liquidationPrice` is absent.
 */
export function liquidationPriceText(
  risk: LoanRisk,
  collateralSymbol: string | undefined,
): string {
  if (!risk.priced) return copy.risk.liquidationPriceNotPriced;
  const lp = risk.liquidationPrice;
  if (lp === undefined || collateralSymbol === undefined) {
    return copy.risk.liquidationPriceTokenUnknown;
  }
  switch (lp.kind) {
    case 'none':
      return copy.risk.liquidationPriceNone;
    case 'unknown':
      return copy.risk.liquidationPriceUnknown;
    case 'priced': {
      // Rounded UP at the shown precision too: `perUnitWad` is already a
      // ceiling, and a to-nearest display would undo it (33.3333…34 shown
      // as 33.3333, below the line).
      const price = formatTokenAmountUp(lp.perUnitWad, 18);
      const unit = lp.numeraire?.symbol ?? copy.risk.liquidationPriceUnitUnknown;
      return risk.healthFactor < WAD
        ? copy.risk.liquidationPricePassed(price, unit, collateralSymbol)
        : copy.risk.liquidationPriceAt(price, unit, collateralSymbol);
    }
  }
}

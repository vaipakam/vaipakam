import { useCopy } from '../../shared/copy/useCopy';
import { formatBps } from '../../shared/ui/format';
import { Notice } from '../../shared/ui/Notice';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import { roleOf, type LoanView } from '../../shared/positions/loanView';
import { useOwnStateClient } from '../../chain/ownRail';
import { Fact, Facts } from './Facts';
import { RoleLine, StatusLine } from './StatusLines';

/**
 * #4537 part F — a loan whose collateral is a basket (two or three assets,
 * each valued on its own), or whose collateral shape could not be read.
 *
 * Every other section of the position page reads the loan's single collateral
 * fields, which a basket leaves empty, so none of them is shown here: a basket
 * would read as "no collateral", and each step on it would send a call the
 * protocol refuses until that step carries baskets. What is shown is what the
 * chain states: the status, the reader's role, the terms, and each leg's
 * amount and limits. The basket's value and health factor are said to be not
 * shown, never computed here from one price or a sum this app does not
 * measure. An unknown shape shows no collateral figure at all.
 */
export function BasketLoanBody({ view: v, meta }: { view: LoanView; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const own = useOwnStateClient();
  const l = v.loan;
  const role = own ? roleOf(v.holders, own.account) : null;
  const unknown = text('receipt.unknown');
  const shape = v.collateral;

  return (
    <>
      <StatusLine status={l.status} />
      <RoleLine role={role} />
      {shape.kind === 'basket' ? (
        <div data-testid="position-basket" data-legs={shape.legs.length}>
          <Notice tone="info" tier="A">
            {format('position.basketNotice', { count: String(shape.legs.length) })}
          </Notice>
        </div>
      ) : (
        <div data-testid="position-collateral-unknown">
          <Notice tone="warn" tier="A">
            {text('position.basketUnknown')}
          </Notice>
        </div>
      )}

      <Facts title={text('position.termsTitle')} id="position-terms" lead={<p className="tier-b">{text('position.termsNow')}</p>}>
        <Fact label={text('position.rowPrincipal')} value={tokenAmount(l.principal, l.principalAsset, meta, format)} unknown={unknown} />
        <Fact label={text('position.rowRate')} value={format('position.rate', { rate: formatBps(l.interestRateBps) })} unknown={unknown} />
        <Fact label={text('position.rowTerm')} value={format('position.term', { days: l.durationDays.toString() })} unknown={unknown} />
      </Facts>

      {shape.kind === 'basket' && (
        <Facts title={text('position.collateralTitle')} id="position-collateral" testId="position-basket-legs">
          {shape.legs.map((g, i) => (
            <Fact
              key={g.asset}
              label={format('position.rowLeg', { n: String(i + 1) })}
              value={format('position.legCaps', {
                amount: tokenAmount(g.amount, g.asset, meta, format),
                opening: formatBps(BigInt(g.openingCapBps)),
                lender: g.lenderCapBps === 0 ? text('position.legLenderNone') : format('position.legLenderCap', { rate: formatBps(BigInt(g.lenderCapBps)) }),
              })}
              unknown={unknown}
            />
          ))}
        </Facts>
      )}

      {shape.kind === 'basket' && (
        <Facts title={text('position.healthTitle')} id="position-health">
          <Fact label={text('position.rowHf')} value={text('position.basketHealth')} unknown={unknown} />
        </Facts>
      )}
    </>
  );
}

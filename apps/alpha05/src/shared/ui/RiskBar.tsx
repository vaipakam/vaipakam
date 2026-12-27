import type { ReceiptRisk } from '../receipt/types';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { formatBps } from './format';

type Mark = 'now' | 'after' | 'limit' | 'line';

const LABEL: Readonly<Record<Mark, CopyKey>> = { now: 'riskBar.now', after: 'riskBar.after', limit: 'riskBar.limit', line: 'riskBar.line' };

/** Where each figure sits, in percent of the bar's width. The bar runs from
 *  0 to 100% loan-to-value, or further when a figure lies past that. */
export function barMarks(risk: ReceiptRisk): { mark: Mark; bps: bigint; at: number }[] {
  const all: [Mark, bigint | null][] = [
    ['now', risk.nowBps],
    ['after', risk.afterBps],
    ['limit', risk.limitBps],
    ['line', risk.lineBps],
  ];
  const known = all.filter((x): x is [Mark, bigint] => x[1] !== null);
  const end = known.reduce((max, [, v]) => (v > max ? v : max), 10_000n);
  return known.map(([mark, bps]) => ({ mark, bps, at: Number((bps * 10_000n) / end) / 100 }));
}

/**
 * #4531 — the loan-to-value now and after the step on one bar, with the
 * opening limit and the liquidation line. The receipt's rows state the same
 * figures, so a screen reader skips the picture; the key under it carries
 * each figure, so nothing is told by colour alone.
 */
export function RiskBar({ risk }: { risk: ReceiptRisk }) {
  const { text, format } = useCopy();
  const marks = barMarks(risk);
  const line = marks.find((m) => m.mark === 'line')!;
  return (
    <div className="risk-bar" aria-hidden="true" data-testid="risk-bar">
      <p>{risk.of === undefined ? text('riskBar.title') : format('riskBar.titleOf', { loan: risk.of })}</p>
      <div className="risk-track">
        <span className="risk-past" style={{ insetInlineStart: `${line.at}%` }} />
        {marks.map((m) => (
          <span key={m.mark} className="risk-mark" data-mark={m.mark} style={{ insetInlineStart: `${m.at}%` }} />
        ))}
      </div>
      <ul>
        {marks.map((m) => (
          <li key={m.mark}>
            <span className="risk-key" data-mark={m.mark} />
            {text(m.mark === 'after' && risk.nowBps === null ? 'riskBar.open' : LABEL[m.mark])} {format('riskBar.percent', { rate: formatBps(m.bps) })}
          </li>
        ))}
      </ul>
    </div>
  );
}

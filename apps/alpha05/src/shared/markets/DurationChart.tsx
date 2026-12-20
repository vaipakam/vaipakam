import { useCopy } from '../copy/useCopy';
import { tokenAmount, useTokenMeta } from '../reads/tokens';
import { formatBps } from '../ui/format';
import { ratesByDuration, type readHistory } from './history';

export function DurationChart({ loans, windowDays, lending }: {
  loans: Awaited<ReturnType<typeof readHistory>>['loans'];
  windowDays: number | null;
  lending: `0x${string}`;
}) {
  const { format, text } = useCopy();
  const meta = useTokenMeta([lending]).data;
  const rows = ratesByDuration(loans, windowDays);
  const max = rows.reduce((m, row) => row.apr > m ? row.apr : m, 1n);
  return <div className="market-durations" role="region" aria-label={text('markets.byDuration')} tabIndex={0}>
    {rows.map(row => <div className="market-duration" data-match={row.highlighted} key={row.term}>
      <strong>{row.term === 1 ? text('markets.oneDay') : format('markets.dayCount', { n: String(row.term) })}</strong>
      <span aria-hidden="true"><span style={{ width: Number(row.apr) / Number(max) * 100 + '%' }} /></span>
      <strong>{formatBps(row.apr)}%</strong>
      <small>{format('desk.chartTipFills', { count: String(row.count) })} · {tokenAmount(row.volume, lending, meta, format)}</small>
    </div>)}
  </div>;
}

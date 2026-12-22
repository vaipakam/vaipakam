/**
 * #4431 — the Rate Desk chart's figures as a table, in the chain-only copy.
 *
 * The chart library injects a style element at runtime, which the copy's
 * page policy refuses, so the copy carries no chart. It shows every figure
 * the chart shows instead (design, 2026-12-16), each with when it was read,
 * and says "unknown" for a figure it cannot read:
 *
 *   - the middle rate of the offers on the book, read from the chain the
 *     same way the hosted app reads it;
 *   - the last agreed rate, and the agreed rates over the chosen period,
 *     which come from our indexer: the copy reads no indexer, so it says
 *     so rather than show a figure it cannot back.
 */
import { copy } from '../../content/copy';
import { formatBpsAsPercent, formatDateTime } from '../../lib/format';

export function ChainOnlyRateFigures({
  quotedMidBps,
  midReadAtMs,
}: {
  /** The ladder's middle rate, or null when the book could not be read. */
  quotedMidBps: number | null;
  /** When the book the middle rate came from was read (ms), or 0 when never. */
  midReadAtMs: number;
}) {
  const unknown = copy.chainOnlyCopy.figureUnknown;
  const readAt = midReadAtMs > 0 ? formatDateTime(Math.floor(midReadAtMs / 1000)) : unknown;
  return (
    <div className="card desk-chart-card" data-testid="chain-only-rate-figures">
      <h2 className="card-title">{copy.desk.chart.title}</h2>
      <p className="muted">{copy.chainOnlyCopy.chartUnavailable}</p>
      <table className="rc-table">
        <thead>
          <tr>
            <th scope="col">{copy.chainOnlyCopy.figure}</th>
            <th scope="col">{copy.chainOnlyCopy.value}</th>
            <th scope="col">{copy.chainOnlyCopy.readAt}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{copy.desk.quotedMid}</th>
            <td>{quotedMidBps === null ? unknown : formatBpsAsPercent(quotedMidBps)}</td>
            <td>{quotedMidBps === null ? unknown : readAt}</td>
          </tr>
          <tr>
            <th scope="row">{copy.desk.lastFill}</th>
            <td>{unknown}</td>
            <td>{copy.chainOnlyCopy.needsIndexer}</td>
          </tr>
          <tr>
            <th scope="row">{copy.chainOnlyCopy.agreedRates}</th>
            <td>{unknown}</td>
            <td>{copy.chainOnlyCopy.needsIndexer}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

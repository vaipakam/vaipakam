import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { readTermAverage, type TermAverageView } from '../offers/termAverage';
import { useOwnRead } from '../reads/useOwnRead';
import { formatBps } from '../ui/format';

type Hex = `0x${string}`;

/**
 * #3715 — the average for this term, beside a fixed-rate field: the
 * figure the rate reference gives for the lending asset and the chosen
 * term, labelled as an average of outside variable rates, with the two
 * averages it was built from and their weights. When the reference is
 * missing, held, stale, unusual or without enough history, that is said and
 * no figure is shown. It is an average, never a guide or an expected rate,
 * and it never blocks.
 */
export function TermAverageLine({ diamond, lending, durationDays }: { diamond: Hex; lending: Hex; durationDays: bigint | null }) {
  const { text, format } = useCopy();
  const read = useOwnRead(['termAverage', diamond.toLowerCase(), lending.toLowerCase(), String(durationDays)], (c) => readTermAverage(c, diamond, lending, durationDays ?? 0n), {
    enabled: durationDays !== null && durationDays > 0n,
  });
  if (durationDays === null || durationDays <= 0n) return null;
  const why = <WhyLink summaryKey="termAverage.whySummary" detailKey="termAverage.why" />;
  // A refresh that failed behind a figure already read leaves that figure
  // unconfirmed (the reference may be held or stale now): none is shown.
  if (read.state === 'failed' || read.error !== null) {
    return (
      <div data-testid="term-average" data-state="failed">
        <p className="tier-b">{format('termAverage.failed', { reason: read.error ?? '' })}</p>
        {why}
      </div>
    );
  }
  if (read.data === null) {
    return (
      <p className="tier-b" data-testid="term-average" data-state="reading">
        {text('termAverage.reading')}
      </p>
    );
  }
  return (
    <div data-testid="term-average" data-state={read.data.kind}>
      {termAverageLines(read.data, text, format).map((line) => (
        <p key={line} className="tier-b">
          {line}
        </p>
      ))}
      {why}
    </div>
  );
}

/** The lines the view is stated in (pure, for tests). */
export function termAverageLines(
  v: TermAverageView,
  text: ReturnType<typeof useCopy>['text'],
  format: ReturnType<typeof useCopy>['format'],
): string[] {
  switch (v.kind) {
    case 'no-reference':
      return [text('termAverage.noReference')];
    case 'no-series':
      return [text('termAverage.noSeries')];
    case 'held':
      return [text('termAverage.held')];
    case 'stale':
      return [text('termAverage.stale')];
    case 'unusual':
      return [text('termAverage.unusual')];
    case 'unavailable':
      return [text('termAverage.unavailable')];
    case 'average': {
      const figure = format('termAverage.figure', { term: formatBps(v.termBps) });
      if (v.weightBps >= 10_000 || v.longBps === null || v.longWindowDays === null) return [figure, text('termAverage.builtFromDay')];
      return [
        figure,
        format('termAverage.builtFrom', {
          day: formatBps(v.dayBps),
          window: String(v.longWindowDays),
          long: formatBps(v.longBps),
          dayWeight: formatBps(BigInt(v.weightBps)),
          longWeight: formatBps(BigInt(10_000 - v.weightBps)),
        }),
      ];
    }
  }
}

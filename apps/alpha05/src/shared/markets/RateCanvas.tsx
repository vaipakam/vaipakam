import { useEffect, useRef, useState } from 'react';
import { CandlestickSeries, LineSeries, ColorType, HistogramSeries, createChart, type UTCTimestamp } from 'lightweight-charts';
import { useTheme } from '../../app/ThemeContext';
import { useCopy } from '../copy/useCopy';
import { tokenAmount, useTokenMeta } from '../reads/tokens';
import { DAY, HISTORY_DAYS, type RateDay } from './history';
import { formatBps, formatUtcDate } from '../ui/format';

export default function RateCanvas({ lending, days, today, candles }: { lending: `0x${string}`; days: RateDay[]; today: number; candles: boolean }) {
  const { resolved } = useTheme();
  const { text, format } = useCopy();
  const meta = useTokenMeta([lending]).data;
  const host = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<number | null>(null);
  const selected = hover ?? days[days.length - 1]!.t;
  const active = days.find(d => d.t === selected);
  const view = useRef<{ from: number; to: number } | null>(null);
  useEffect(() => {
    const el = host.current!;
    const style = getComputedStyle(el);
    const color = (name: string) => style.getPropertyValue('--' + name).trim();
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: color('surface-raised') }, textColor: color('text-body') },
      grid: { vertLines: { visible: false }, horzLines: { color: color('border') } },
      timeScale: { borderVisible: false, fixLeftEdge: true, fixRightEdge: true },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: .12, bottom: .31 } },
      handleScroll: { vertTouchDrag: false },
    });
    // Mark only observed days. Connecting sparse points would imply rates in gaps.
    const points = (ink: string, radius: number) => chart.addSeries(LineSeries, {
      color: ink, lineVisible: false, pointMarkersVisible: true, pointMarkersRadius: radius,
      priceLineVisible: false, lastValueVisible: false,
      priceFormat: { type: 'custom', minMove: .01, formatter: (n: number) => n.toFixed(2) + '%' },
    });
    const bars = candles ? chart.addSeries(CandlestickSeries, {
      upColor: color('brand-strong'), wickUpColor: color('brand-strong'),
      downColor: color('warn'), wickDownColor: color('warn'),
      borderVisible: false, priceLineVisible: false, lastValueVisible: false,
      priceFormat: { type: 'custom', minMove: .01, formatter: (n: number) => n.toFixed(2) + '%' },
    }) : null;
    const rate = points(color('text-body'), 2.5);
    const similar = points(color('brand-strong'), 4);
    const volume = chart.addSeries(HistogramSeries, {
      priceScaleId: 'loans', color: color('border-strong'), priceLineVisible: false, lastValueVisible: false,
      priceFormat: { type: 'volume' },
    });
    volume.priceScale().applyOptions({ scaleMargins: { top: .8, bottom: 0 } });
    const byTime = new Map(days.map((d) => [d.t, d]));
    // Fixed UTC day slots leave an actual gap on days with no originations.
    const timeline = Array.from({ length: HISTORY_DAYS }, (_, i) => (today - (HISTORY_DAYS - 1 - i) * DAY) as UTCTimestamp);
    bars?.setData(timeline.map(time => {
      const d = byTime.get(time);
      return d ? { time, open: Number(d.open) / 100, close: Number(d.close) / 100,
        high: Number(d.high) / 100, low: Number(d.low) / 100 } : { time };
    }));
    rate.setData(timeline.map(time => {
      const d = byTime.get(time);
      return d ? { time, value: Number(d.apr) / 100 } : { time };
    }));
    similar.setData(timeline.map(time => {
      const match = byTime.get(time)?.similar;
      return match ? { time, value: Number(match.apr) / 100 } : { time };
    }));
    // Raw token units can exceed the chart library’s safe numeric range.
    const peak = days.reduce((max, d) => d.volume > max ? d.volume : max, 1n);
    volume.setData(timeline.map(time => {
      const d = byTime.get(time);
      return d ? { time, value: Number(d.volume) / Number(peak) } : { time };
    }));
    const scale = chart.timeScale();
    if (view.current) scale.setVisibleLogicalRange(view.current);
    else scale.fitContent();
    chart.subscribeCrosshairMove(({ time }) => setHover(typeof time === 'number' ? time : null));
    return () => { view.current = scale.getVisibleLogicalRange(); chart.remove(); };
  }, [days, resolved, today, candles]);

  return <>
    <div className="market-tip">
      <strong>{formatUtcDate(selected)}{active && <> · {format('markets.allApr', { rate: formatBps(active.apr) })}</>}</strong>
      {!active ? <small>{text('markets.noDaily')}</small> : <>
        {candles && <small>{format('desk.chartTipRates', { open: formatBps(active.open), high: formatBps(active.high), low: formatBps(active.low), close: formatBps(active.close) })}</small>}
        {active.similar && <small className="market-comparison">{format('markets.matchApr', { rate: formatBps(active.similar.apr), n: String(active.similar.count) })}</small>}
        <small>{format('desk.chartTipFills', { count: String(active.count) })} · {tokenAmount(active.volume, lending, meta, format)}</small>
        <div className="market-loan-list">{active.loans.map(l => <small key={String(l.loanId)}>
          {format('markets.loanRate', { id: String(l.loanId), days: String(l.durationDays), rate: formatBps(l.rateBps),
            amount: tokenAmount(l.principal, lending, meta, format) })}
        </small>)}</div>
      </>}
    </div>
    <div className="market-canvas" aria-hidden="true" ref={host} />
    <small><a href="https://www.tradingview.com/" rel="noreferrer" target="_blank">{text('markets.credit')}</a></small>
  </>;
}

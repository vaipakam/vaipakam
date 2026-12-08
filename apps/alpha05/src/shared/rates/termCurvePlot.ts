/**
 * #3751 — where each term average sits on the page's small curve. Pure, so
 * the drawing and its tests agree. Terms are spaced evenly (7, 30, 90, 180
 * and 365 days read as steps, not as a time axis), the rate axis spans the
 * figures shown with a little room, and a term with no figure leaves a gap:
 * the line never runs through a point the reference did not give, and no
 * missing figure is drawn as zero.
 */
export interface PlotPoint {
  days: number;
  /** The figure in basis points, or null when the reference gave none. */
  bps: number | null;
}

export interface Plotted {
  days: number;
  x: number;
  /** Null for a term with no figure. */
  y: number | null;
  bps: number | null;
}

export interface CurvePlot {
  points: Plotted[];
  /** Runs of neighbouring terms that all have a figure, as SVG path data. */
  segments: string[];
  /** The lowest and highest figure on the rate axis, in basis points. */
  low: number;
  high: number;
  /** Whether any term has a figure; with none, nothing is drawn. */
  any: boolean;
}

export const PLOT = { width: 320, height: 140, left: 8, right: 8, top: 12, bottom: 12 } as const;

export function curvePlot(input: readonly PlotPoint[]): CurvePlot {
  const shown = input.map((p) => p.bps).filter((b): b is number => b !== null);
  const any = shown.length > 0;
  const min = any ? Math.min(...shown) : 0;
  const max = any ? Math.max(...shown) : 0;
  // Room above and below so a flat curve is still a visible line mid-way.
  const pad = Math.max(10, Math.round((max - min) * 0.15));
  const low = Math.max(0, min - pad);
  const high = max + pad;
  const innerW = PLOT.width - PLOT.left - PLOT.right;
  const innerH = PLOT.height - PLOT.top - PLOT.bottom;
  const step = input.length > 1 ? innerW / (input.length - 1) : 0;
  const points: Plotted[] = input.map((p, i) => ({
    days: p.days,
    bps: p.bps,
    x: PLOT.left + (input.length > 1 ? i * step : innerW / 2),
    y: p.bps === null ? null : PLOT.top + innerH - ((p.bps - low) / (high - low)) * innerH,
  }));
  const segments: string[] = [];
  let run: Plotted[] = [];
  const flush = () => {
    if (run.length > 1) segments.push(run.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y!.toFixed(1)}`).join(' '));
    run = [];
  };
  for (const p of points) {
    if (p.y === null) flush();
    else run.push(p);
  }
  flush();
  return { points, segments, low, high, any };
}

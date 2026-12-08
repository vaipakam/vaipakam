/** #3751 — the curve leaves a gap where a term has no figure, never a zero. */
import { describe, expect, it } from 'vitest';
import { curvePlot, PLOT } from './termCurvePlot';

describe('curvePlot', () => {
  it('spaces the terms evenly and puts a higher rate higher on the page', () => {
    const p = curvePlot([
      { days: 7, bps: 400 },
      { days: 30, bps: 450 },
      { days: 90, bps: 500 },
    ]);
    expect(p.any).toBe(true);
    expect(p.points.map((x) => x.x)).toEqual([PLOT.left, PLOT.width / 2, PLOT.width - PLOT.right]);
    expect(p.points[2]!.y!).toBeLessThan(p.points[0]!.y!);
    expect(p.segments).toHaveLength(1);
    expect(p.low).toBeLessThan(400);
    expect(p.high).toBeGreaterThan(500);
  });

  it('breaks the line at a term with no figure and draws no point for it', () => {
    const p = curvePlot([
      { days: 7, bps: 400 },
      { days: 30, bps: 410 },
      { days: 90, bps: null },
      { days: 180, bps: 430 },
      { days: 365, bps: 440 },
    ]);
    expect(p.points[2]!.y).toBeNull();
    expect(p.segments).toHaveLength(2);
    expect(p.segments.join(' ')).not.toContain('NaN');
  });

  it('draws nothing when no term has a figure', () => {
    const p = curvePlot([
      { days: 7, bps: null },
      { days: 30, bps: null },
    ]);
    expect(p.any).toBe(false);
    expect(p.segments).toEqual([]);
  });

  it('keeps a flat curve inside the box', () => {
    const p = curvePlot([
      { days: 7, bps: 500 },
      { days: 30, bps: 500 },
    ]);
    for (const x of p.points) {
      expect(x.y!).toBeGreaterThan(PLOT.top);
      expect(x.y!).toBeLessThan(PLOT.height - PLOT.bottom);
    }
  });
});

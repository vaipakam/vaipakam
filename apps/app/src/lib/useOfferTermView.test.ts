// @vitest-environment jsdom
/**
 * #4734 — the review's term view keeps a fresh clock: an offer switched in
 * a render is resolved at the clock of that render (Codex #4884 r5), in the
 * same commit, and the term re-resolves when the next whole day passes.
 */
import { act, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '../test/renderHook';
import type { TermFields } from '@vaipakam/lib/dueBy';
import { useOfferTermView } from './useOfferTermView';

const DAY = 86_400;
const T0 = 1_800_000_000;

function mount(initial: TermFields) {
  const commits: Array<{ dueBy: TermFields['dueBy']; termDays: number | null; asOf: bigint | null }> = [];
  return renderHook(
    ({ offer }: { offer: TermFields }) => {
      const view = useOfferTermView(offer);
      useLayoutEffect(() => {
        commits.push({ dueBy: offer.dueBy, termDays: view?.termDays ?? null, asOf: view?.asOf ?? null });
      });
      return view;
    },
    { initialProps: { offer: initial } },
  ).then((hook) => ({ hook, commits }));
}

describe('useOfferTermView', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0 * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('resolves a switched offer at the current clock in the same commit', async () => {
    const a = { durationDays: 0, dueBy: T0 + 10 * DAY + 12 * 3600 };
    const { hook, commits } = await mount(a);
    expect(hook.result.current?.termDays).toBe(10);

    // Time passes without any timer firing; then the user picks another offer.
    vi.setSystemTime((T0 + 3 * DAY) * 1000);
    const b = { durationDays: 0, dueBy: T0 + 20 * DAY + 12 * 3600 };
    await hook.rerender({ offer: b });

    // Every commit showing offer b reads the new clock: 17 days, never 20.
    const forB = commits.filter((c) => c.dueBy === b.dueBy);
    expect(forB.length).toBeGreaterThan(0);
    for (const c of forB) {
      expect(c.termDays).toBe(17);
      expect(c.asOf).toBe(BigInt(T0 + 3 * DAY));
    }
  });

  it('re-resolves when the next whole day passes', async () => {
    const { hook } = await mount({ durationDays: 0, dueBy: T0 + 10 * DAY + 12 * 3600 });
    expect(hook.result.current?.termDays).toBe(10);
    await act(async () => {
      await vi.advanceTimersByTimeAsync((12 * 3600 + 1) * 1000);
    });
    expect(hook.result.current?.termDays).toBe(9);
  });

  it('shows a stored term unchanged when the offer has no date', async () => {
    const { hook } = await mount({ durationDays: 30, dueBy: null });
    expect(hook.result.current?.termDays).toBe(30);
    expect(hook.result.current?.changesAt).toBeNull();
  });
});

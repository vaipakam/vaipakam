import { describe, expect, it } from 'vitest';
import { ItemTurns, TURN_MEMORY_MARGIN_MS, forgetTurns, turnMemoryMs, turnsOf } from '../src/itemTurns';

const id = (x: string) => x;

describe('item turns', () => {
  it('keeps the pass order for items not tried, then the least recently tried', () => {
    const t = new ItemTurns();
    t.tried('a', 2);
    t.tried('b', 1);
    expect(t.order(['a', 'b', 'c', 'd'], id, 3)).toEqual(['c', 'd', 'b', 'a']);
  });

  it('keeps the pass order between items tried at one moment', () => {
    const t = new ItemTurns();
    for (const x of ['b', 'a']) t.tried(x, 5);
    expect(t.order(['a', 'b'], id, 6)).toEqual(['a', 'b']);
  });

  it('forgets a finished item, and a try once its item has been off the list for its memory', () => {
    const memory = 5_000;
    const t = new ItemTurns(memory);
    t.tried('a', 0);
    t.tried('b', 0);
    t.done('b');
    expect(t.order(['a', 'b'], id, 1)).toEqual(['b', 'a']);
    // On the list all along: remembered however old the try is.
    for (let now = 1; now < 3 * memory; now += memory / 2) expect(t.order(['a', 'b'], id, now)).toEqual(['b', 'a']);
    // Off it that long: new when it comes back.
    const last = 1 + 2.5 * memory;
    t.order(['b'], id, last + memory - 1);
    expect(t.order(['a', 'b'], id, last + memory)).toEqual(['a', 'b']);
  });

  it('alternates between the pass order and the longest wait, on from run to run', () => {
    const t = new ItemTurns();
    expect(t.alternate(['z'], id, 0)).toEqual(['z']); // seen first, tried by no one
    expect(t.alternate(['a', 'b', 'z'], id, 1)).toEqual(['a', 'z', 'b']);
    t.tried('a', 2);
    expect(t.alternate(['a', 'b', 'c', 'z'], id, 3)).toEqual(['z', 'b', 'a', 'c']);
    t.tried('z', 4);
    expect(t.alternate(['a', 'b', 'c', 'z'], id, 5)).toEqual(['b', 'a', 'c', 'z']);
  });

  it('remembers through two full rounds of the pass and the margin', () => {
    const hour = 3_600_000;
    expect(turnMemoryMs({ everyMs: 60_000, windows: 1 })).toBe(120_000 + TURN_MEMORY_MARGIN_MS);
    expect(turnMemoryMs({ everyMs: hour, windows: 3 })).toBe(6 * hour + TURN_MEMORY_MARGIN_MS);
    // As the round stands this run: a list that grew into more windows is
    // remembered for longer from that run on.
    forgetTurns();
    turnsOf('p', 1, '0xaa', { everyMs: hour, windows: 1 }).tried('a', 0);
    const grown = turnsOf('p', 1, '0xaa', { everyMs: hour, windows: 4 });
    expect(grown.order(['a', 'b'], id, 8 * hour)).toEqual(['b', 'a']);
    expect(grown.memoryMs).toBe(9 * hour);
  });

  it('is kept per pass, network and Diamond', () => {
    forgetTurns();
    const round = { everyMs: 60_000, windows: 1 };
    turnsOf('p', 1, '0xAA', round).tried('a', Date.now());
    expect(turnsOf('p', 1, '0xaa', round).order(['a', 'b'], id)).toEqual(['b', 'a']);
    for (const other of [turnsOf('q', 1, '0xaa', round), turnsOf('p', 2, '0xaa', round), turnsOf('p', 1, '0xbb', round)]) expect(other.order(['a', 'b'], id)).toEqual(['a', 'b']);
  });
});

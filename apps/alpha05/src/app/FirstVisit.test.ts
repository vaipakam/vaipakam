import { expect, it } from 'vitest';
import { FIRST_VISIT_KEY, firstVisitOpen } from './FirstVisit';

it('the first-visit note shows until it is closed, and never where nothing can be kept (#4531)', () => {
  expect(firstVisitOpen(() => ({ getItem: () => null }))).toBe(true);
  expect(firstVisitOpen(() => ({ getItem: (k) => (k === FIRST_VISIT_KEY ? '1' : null) }))).toBe(false);
  expect(
    firstVisitOpen(() => {
      throw new Error('storage is off');
    }),
  ).toBe(false);
});

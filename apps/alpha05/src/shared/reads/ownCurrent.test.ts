import { describe, expect, it } from 'vitest';
import { currentAnswer } from './ownCurrent';

describe('currentAnswer', () => {
  it('gives the answer of a read that succeeded', () => {
    expect(currentAnswer({ data: 5n, error: null })).toBe(5n);
  });
  it('gives nothing while the first read runs', () => {
    expect(currentAnswer({ data: null, error: null })).toBeNull();
  });
  it('gives nothing once a re-read failed, though the earlier answer is kept', () => {
    expect(currentAnswer({ data: 5n, error: 'timeout' })).toBeNull();
  });
});

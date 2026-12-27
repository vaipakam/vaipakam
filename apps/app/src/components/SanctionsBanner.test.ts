/** What the banner says stays open to a flagged wallet. */
import { describe, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { restrictionLine } from './SanctionsBanner';

describe('restrictionLine', () => {
  it('says claims and withdrawals are open only when the bar answered so', () => {
    expect(restrictionLine(false, true)).toBe(copy.sanctions.line3OpeningOnly);
    expect(restrictionLine(false, false)).toBe(copy.sanctions.line3BarUnread);
    expect(restrictionLine(true, true)).toBe(copy.sanctions.line3);
  });
});

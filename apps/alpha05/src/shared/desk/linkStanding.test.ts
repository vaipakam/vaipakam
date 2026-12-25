import { describe, expect, it } from 'vitest';
import { linkStanding } from './linkStanding';

describe('#4811 — whether a private link’s order can still be taken', () => {
  it('is open only on the chain’s own answer', () => {
    expect(linkStanding('open', false)).toEqual({ kind: 'open' });
    expect(linkStanding('partly-filled', false)).toEqual({ kind: 'open' });
    expect(linkStanding(undefined, false)).toEqual({ kind: 'checking' });
  });

  it('says it does not know when the chain could not be asked, or not again', () => {
    expect(linkStanding(undefined, true)).toEqual({ kind: 'unknown' });
    expect(linkStanding('unread', false)).toEqual({ kind: 'unknown' });
    expect(linkStanding('open', true)).toEqual({ kind: 'unknown' });
  });

  it('is closed once taken, cancelled or lapsed, and stays closed through a failed refresh', () => {
    for (const [s, why] of [
      ['used', 'privateLink.closedUsed'],
      ['nonce-cancelled', 'privateLink.closedCancelled'],
      ['floor-cancelled', 'privateLink.closedCancelled'],
      ['lapsed', 'privateLink.closedLapsed'],
    ] as const) {
      expect(linkStanding(s, false)).toEqual({ kind: 'closed', why });
      expect(linkStanding(s, true)).toEqual({ kind: 'closed', why });
    }
  });
});

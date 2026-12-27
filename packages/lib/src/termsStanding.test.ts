import { describe, expect, it } from 'vitest';
import { termsStanding, termsVersionsToAsk, type TermsAnnounced, type TermsFacts } from './termsStanding';

const H1 = `0x${'11'.repeat(32)}` as const;
const H2 = `0x${'22'.repeat(32)}` as const;
const DATE = 5_000;
const facts = (over: Partial<TermsFacts> = {}): TermsFacts => ({
  latest: 1,
  latestHash: H1,
  minimum: 1,
  announced: null,
  accepted: [],
  neverInForce: [],
  ...over,
});
const announce = (version: number, hash: `0x${string}`, newVersion = true): TermsAnnounced => ({ version, hash, effectiveAt: DATE, minVersion: version, newVersion });

describe('termsStanding', () => {
  const none = { latest: 0, minimum: 0 };
  const first = announce(1, H1);
  const second = announce(2, H2);
  const raise = announce(2, H2, false);
  const V1 = { version: 1, hash: H1 };
  const V2 = { version: 2, hash: H2 };
  it.each([
    ['no version', facts(none), 0, { inForce: null, counting: 0, current: true, due: null }],
    ['the first one announced', facts({ ...none, announced: first }), DATE - 1, { inForce: null, current: true, announced: first, due: first }],
    ['the first one announced and accepted', facts({ ...none, announced: first, accepted: [1] }), DATE - 1, { inForce: null, current: true, due: null }],
    ['the first one, its date reached since the read', facts({ ...none, announced: first }), DATE, { inForce: V1, current: false, announced: null, due: null }],
    ['the first one in force, accepted early', facts({ ...none, announced: first, accepted: [1] }), DATE, { inForce: V1, current: true, counting: 1, latestAccepted: true }],
    ['the first one in force', facts(), 0, { inForce: V1, current: false, counting: 0, latestAccepted: false }],
    ['a second one announced', facts({ accepted: [1], announced: second }), DATE - 1, { inForce: V1, current: true, counting: 1, due: second }],
    ['a second one announced and accepted', facts({ accepted: [1, 2], announced: second }), DATE - 1, { counting: 1, due: null }],
    ['a small change', facts({ latest: 2, latestHash: H2, accepted: [1] }), 0, { inForce: V2, current: true, counting: 1, latestAccepted: false, due: null }],
    ['the least one raised to the latest', facts({ latest: 2, latestHash: H2, accepted: [1], announced: raise }), DATE - 1, { current: true, due: raise }],
    ['the least one raised, its date reached', facts({ latest: 2, latestHash: H2, accepted: [1], announced: raise }), DATE, { current: false, counting: 0 }],
    ['one accepted, then withdrawn', facts({ accepted: [1, 2] }), 0, { inForce: V1, counting: 1, current: true }],
    ['a withdrawn number below the latest', facts({ latest: 3, accepted: [2], neverInForce: [2] }), 0, { counting: 0, current: false }],
  ] as const)('%s', (_name, input, now, expected) => {
    expect(termsStanding(input, now)).toMatchObject(expected);
  });
});

describe('termsVersionsToAsk', () => {
  it('names the accepted versions between the least one and the latest', () => {
    expect(termsVersionsToAsk({ latest: 4, minimum: 2, accepted: [1, 2, 3, 4, 5] })).toEqual([2, 3]);
  });
});

/**
 * #2422 r12 — ONE watched-config snapshot. Every mutable governance value
 * the live drives read is in WATCHED_CONFIG; a driver reads none of
 * those getters directly (only through `readWatchedConfig`); and every other
 * Diamond read it makes is classified as per-loan/user/offer STATE. A new
 * read that is neither fails here, so it cannot silently bypass the snapshot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { bundleField, readWatchedConfig, screenParticipant, STATE_READS, WATCHED_CONFIG, WATCHED_GETTERS } from './watchedConfig.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const src = (f) => fs.readFileSync(path.join(HERE, f), 'utf8');
const ABI = JSON.parse(fs.readFileSync(path.join(HERE, '../../../../packages/contracts/src/diamondAbi.json'), 'utf8'));
const VIEWS = new Set(ABI.filter((e) => e.type === 'function' && ['view', 'pure'].includes(e.stateMutability)).map((e) => e.name));
/** Every Diamond getter named by a `read('<name>'` call in `text`. */
const readsIn = (text) => [...new Set([...text.matchAll(/\bread\(\s*'(\w+)'/g)].map((m) => m[1]))].sort();

describe('watchedConfig — the one snapshot', () => {
  it('has unique keys, and every getter is a real Diamond view', () => {
    const keys = WATCHED_CONFIG.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const fn of WATCHED_GETTERS) expect(VIEWS.has(fn), fn).toBe(true);
    for (const fn of Object.keys(STATE_READS)) expect(VIEWS.has(fn), fn).toBe(true);
  });

  it('covers the fees, grace, risk-terms epoch, posture and BOTH asset pauses', () => {
    const keys = new Set(WATCHED_CONFIG.map((e) => e.key));
    for (const k of [
      'paused',
      'autoRefinance',
      'partialFill',
      'treasuryFeeBps',
      'lifTerms',
      'graceBuckets',
      'riskTermsHash',
      'principalPaused',
      'collateralPaused',
    ]) {
      expect(keys.has(k), k).toBe(true);
    }
    const ctx = { principalAsset: '0xP', collateralAsset: '0xC' };
    const pause = WATCHED_CONFIG.filter((e) => e.fn === 'isAssetPaused').map((e) => [e.key, e.args(ctx)]);
    expect(pause).toEqual([
      ['principalPaused', ['0xP']],
      ['collateralPaused', ['0xC']],
    ]);
  });

  it('a getter is either watched config or classified state — never both', () => {
    for (const fn of WATCHED_GETTERS) expect(Object.hasOwn(STATE_READS, fn), fn).toBe(false);
  });

  // Every live drive that judges the page against chain config or writes on
  // it goes through the ONE snapshot — the refinance drive, the fixture
  // seeder that opens its loan, and the read-only review of a standing
  // request (#2695 r1: the two newer drives had re-read governance values
  // and screened sanctions on their own, and lost the tri-state and the
  // race rule on the way).
  for (const [driver, minReads] of [
    ['live-refinance.mjs', 10],
    ['live-seed-illiquid-loan.mjs', 3], // its ownerOf reads moved to positionHolder.mjs (#3205)
    ['live-refinance-lender-review.mjs', 4],
  ]) {
    it(`${driver} reads NO watched getter directly, and every other read it makes is classified`, () => {
      const reads = readsIn(src(driver));
      expect(reads.length).toBeGreaterThan(minReads); // the scan found the driver's reads at all
      const direct = reads.filter((fn) => WATCHED_GETTERS.includes(fn));
      expect(direct, 'governance values must come from readWatchedConfig').toEqual([]);
      const unclassified = reads.filter((fn) => !Object.hasOwn(STATE_READS, fn));
      expect(unclassified, 'classify each new read: watched config, or state with a reason').toEqual([]);
      expect(src(driver), 'the snapshot is read through readWatchedConfig').toMatch(/readWatchedConfig\(/);
    });
  }

  it('the expected-payload, outcome and review builders read nothing themselves — their config arrives from the snapshot', () => {
    for (const f of ['refinanceExpected.mjs', 'refinanceOutcome.mjs', 'reviewTerms.mjs']) {
      expect(readsIn(src(f)), f).toEqual([]);
      expect(src(f), f).not.toMatch(/readContract\(/);
    }
  });

  it('picks a bundle field by its ABI name, and refuses a name the ABI lacks (#2812)', () => {
    expect(bundleField('maxOfferDurationDays')(Array.from({ length: 13 }, (_, i) => i))).toBe(12);
    expect(() => bundleField('rangeAmountEnabled')).toThrow(/no output named rangeAmountEnabled/);
  });

  it('reads every key, sharing one call per (getter, args)', async () => {
    const calls = [];
    const read = async (fn, args, block) => {
      calls.push(`${fn}(${args.join(',')})@${block}`);
      if (fn === 'getPartialFillEnabled') return true;
      if (fn === 'getFeesConfig') return [200n, 20n];
      if (fn === 'getProtocolConfigBundle') return Array.from({ length: 13 }, (_, i) => BigInt(i));
      if (fn === 'isAssetPaused') return args[0] === '0xC';
      if (fn === 'getLoanInitiationFee') return [20n, 30n, 50n, 100n, 50n, 7n, 90n, 200n, 2000n];
      return `${fn}-value`;
    };
    const snap = await readWatchedConfig(read, { principalAsset: '0xP', collateralAsset: '0xC' }, 9n);
    expect(Object.keys(snap).sort()).toEqual(WATCHED_CONFIG.map((e) => e.key).sort());
    expect(snap).toMatchObject({ partialFill: true, treasuryFeeBps: 200n, maxOfferDurationDays: 12n, principalPaused: false, collateralPaused: true });
    // #3649: the four term-rule settings, named, never the base rate alone.
    expect(snap.lifTerms).toEqual({ firstPeriodBps: 20n, firstPeriodDays: 30n, yearlyBps: 50n, yearlyLimitBps: 100n });
    expect(calls.filter((c) => c.startsWith('getFeesConfig'))).toEqual(['getFeesConfig()@9']);
    expect(calls.every((c) => c.endsWith('@9'))).toBe(true);
  });
});

// #2422 r14 — every participant's sanctions screening is part of the snapshot.
describe('watchedConfig — participants are screened inside the snapshot', () => {
  const ORACLE = '0x00000000000000000000000000000000000000aa';
  const base = async (fn, args) => {
    if (fn === 'getSanctionsOracle') return ORACLE;
    if (fn === 'isSanctionedAddress') return false;
    if (fn === 'getPartialFillEnabled') return true;
    if (fn === 'getFeesConfig') return [200n, 20n];
    if (fn === 'getProtocolConfigBundle') return Array.from({ length: 13 }, (_, i) => BigInt(i));
    if (fn === 'getLoanInitiationFee') return [20n, 30n, 50n, 100n, 50n, 7n, 90n, 200n, 2000n];
    return 0n;
  };
  it('adds screen:<label> for each participant, tri-state, with the oracle asked directly', async () => {
    const snap = await readWatchedConfig(base, {
      principalAsset: '0xP',
      collateralAsset: '0xC',
      participants: { borrower: '0xB', lender: '0xL' },
      readOracle: async (oracle, who) => {
        expect(oracle).toBe(ORACLE);
        return who === '0xL';
      },
    });
    expect(snap['screen:borrower']).toEqual({ state: 'clean', oracleSays: false, diamondSays: false });
    expect(snap['screen:lender']).toEqual({ state: 'flagged', oracleSays: true, diamondSays: false });
  });
  it('unset oracle → unset; a failed oracle call → unavailable (never clean)', async () => {
    const r = (fn) => (fn === 'isSanctionedAddress' ? false : 0n);
    expect(await screenParticipant({ read: r, who: '0xB', oracle: `0x${'0'.repeat(40)}` })).toEqual({ state: 'unset', diamondSays: false });
    const down = await screenParticipant({ read: r, who: '0xB', oracle: ORACLE, readOracle: async () => { throw new Error('reverted'); } });
    expect(down).toEqual({ state: 'unavailable', diamondSays: false });
  });
});


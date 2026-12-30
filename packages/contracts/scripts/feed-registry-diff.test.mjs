import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  CATEGORY,
  KIND,
  batches,
  bindingsPath,
  changeLabel,
  checkAgainstDirectory,
  encodable,
  planFeedUpdate,
  wantedEntries,
} from './feed-registry-diff.mjs';

const USD = '0x0000000000000000000000000000000000000348';
const ETH = '0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE';
const ZERO = '0x0000000000000000000000000000000000000000';
const addr = (n) => `0x${n.toString(16).padStart(40, '0')}`;
const TOK = { A: addr(0xa1), B: addr(0xb1), C: addr(0xc1), D: addr(0xd1) };
const FEED = { a: addr(0xfa), a2: addr(0xfa2), b: addr(0xfb), c: addr(0xfc), d: addr(0xfd) };

const binding = (o = {}) => ({
  token: TOK.A,
  symbol: 'AAA',
  tokenDecimals: 18,
  quote: 'USD',
  quoteAddress: USD,
  feed: FEED.a,
  feedDecimals: 8,
  pair: 'AAA / USD',
  heartbeat: 86400,
  category: 'low',
  directoryPath: 'aaa-usd',
  ...o,
});
const file = (bindings, manual = []) => ({ schema: 1, bindings, manual });
const dirEntry = (o = {}) => ({ path: 'aaa-usd', name: 'AAA / USD', proxyAddress: FEED.a, decimals: 8, heartbeat: 86400, feedCategory: 'low', docs: {}, ...o });
const entry = (o = {}) => ({ base: TOK.A, quote: USD, kind: KIND.Price, feed: FEED.a, feedDecimals: 8, category: 'low', heartbeat: 86400, pair: 'AAA / USD', ...o });
const noLoans = (...tokens) => new Map(tokens.map((t) => [t.toLowerCase(), { pledged: 0n, lent: 0n }]));

const wantedOf = (bindings, directory, manual) => checkAgainstDirectory(wantedEntries(file(bindings, manual)), directory);

test('wantedEntries takes bindings and manual entries and refuses a pair bound twice', () => {
  const w = wantedEntries(file([binding()], [{ token: TOK.B, quote: 'ETH', feed: FEED.b, feedDecimals: 18, heartbeat: 86400, category: 'high', pair: 'BBB / ETH', source: 'issuer' }]));
  assert.equal(w.length, 2);
  assert.equal(w[1].quote, ETH);
  assert.equal(w[1].origin, 'manual');
  assert.throws(() => wantedEntries(file([binding(), binding({ feed: FEED.a2 })])), /bound twice/);
  assert.throws(() => wantedEntries(file([binding({ category: 'risky' })])), /unknown category/);
  assert.throws(() => wantedEntries({ schema: 2 }), /schema 1/);
});

test('every committed bindings file parses', () => {
  for (const slug of ['ethereum', 'base', 'optimism', 'arbitrum', 'polygon']) {
    const w = wantedEntries(JSON.parse(readFileSync(bindingsPath(slug), 'utf8')));
    assert.ok(w.length > 0, slug);
  }
});

test('the directory check names every way a binding went out of date', () => {
  const r = checkAgainstDirectory(
    wantedEntries(file([binding(), binding({ token: TOK.B, feed: FEED.b, pair: 'BBB / USD', directoryPath: 'bbb-usd' }), binding({ token: TOK.C, feed: FEED.c, pair: 'CCC / USD', directoryPath: 'ccc-usd' })])),
    [dirEntry({ proxyAddress: FEED.a2 }), dirEntry({ path: 'bbb-usd', proxyAddress: FEED.b, heartbeat: 3600, feedCategory: 'medium', docs: { shutdownDate: '2027-01-01' } })],
  );
  assert.equal(r.ok.length, 0);
  assert.match(r.stale[0].problems.join(), /proxy is now/);
  assert.match(r.stale[1].problems.join(), /3600s heartbeat.*category medium.*shutdown date/);
  assert.match(r.stale[2].problems.join(), /no longer in the directory/);
  assert.deepEqual(r.notices.map((n) => n.pair), ['BBB / USD']);
});

test('a manual entry without a directory path is taken as written', () => {
  const r = checkAgainstDirectory(wantedEntries(file([], [{ token: TOK.B, quote: 'USD', feed: FEED.b, feedDecimals: 8, heartbeat: 86400, category: 'low', pair: 'BBB / USD', source: 'issuer' }])), []);
  assert.equal(r.ok.length, 1);
});

test('adds a binding the registry lacks, changes one that differs, removes an entry no binding names', () => {
  const wanted = wantedOf(
    [binding(), binding({ token: TOK.B, feed: FEED.b, pair: 'BBB / USD', directoryPath: 'bbb-usd' })],
    [dirEntry(), dirEntry({ path: 'bbb-usd', proxyAddress: FEED.b })],
  );
  const plan = planFeedUpdate({
    wanted,
    entries: [entry({ feed: FEED.a2 }), entry({ base: TOK.C, feed: FEED.c, pair: 'CCC / USD' })],
    exposure: noLoans(TOK.A, TOK.B, TOK.C),
  });
  assert.deepEqual(plan.changes.map(changeLabel), ['BBB / USD', 'AAA / USD', 'CCC / USD']);
  const [add, change, removal] = plan.changes;
  assert.equal(add.expectedFeed, ZERO);
  assert.equal(add.category, CATEGORY.indexOf('low'));
  assert.equal(change.expectedFeed.toLowerCase(), FEED.a2);
  assert.equal(removal.feed, ZERO);
  assert.equal(removal.expectedFeed.toLowerCase(), FEED.c);
  assert.equal('label' in encodable(removal), false);
  assert.equal(plan.held.length, 0);
});

test('an entry the registry already holds as bound is left alone', () => {
  const plan = planFeedUpdate({ wanted: wantedOf([binding()], [dirEntry()]), entries: [entry()], exposure: noLoans(TOK.A) });
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.unchanged, 1);
});

test('a heartbeat change alone is a change', () => {
  const plan = planFeedUpdate({ wanted: wantedOf([binding({ heartbeat: 3600 })], [dirEntry({ heartbeat: 3600 })]), entries: [entry()], exposure: noLoans(TOK.A) });
  assert.equal(plan.changes.length, 1);
  assert.equal(plan.changes[0].heartbeat, 3600);
});

test('a change or removal of a token with open loans is held for the multisig; an add is not', () => {
  const wanted = wantedOf(
    [binding(), binding({ token: TOK.B, feed: FEED.b, pair: 'BBB / USD', directoryPath: 'bbb-usd' })],
    [dirEntry(), dirEntry({ path: 'bbb-usd', proxyAddress: FEED.b })],
  );
  const exposure = new Map([
    [TOK.A, { pledged: 5n, lent: 0n }],
    [TOK.B, { pledged: 0n, lent: 9n }],
    [TOK.C, { pledged: 0n, lent: 1n }],
  ]);
  const plan = planFeedUpdate({ wanted, entries: [entry({ feed: FEED.a2 }), entry({ base: TOK.C, feed: FEED.c, pair: 'CCC / USD' })], exposure });
  assert.deepEqual(plan.changes.map(changeLabel), ['BBB / USD']);
  assert.deepEqual(plan.held.map((h) => [h.pair, h.for]), [['AAA / USD', 'multisig'], ['CCC / USD', 'multisig']]);
  assert.match(plan.held[0].why, /5 pledged/);
});

test('a token whose open loans could not be read counts as having them', () => {
  const plan = planFeedUpdate({ wanted: wantedOf([], []), entries: [entry()], exposure: new Map() });
  assert.equal(plan.changes.length, 0);
  assert.match(plan.held[0].why, /could not be read/);
});

test('outside the proposer scope is held for the owner, and rate entries are left out', () => {
  const plan = planFeedUpdate({
    wanted: wantedOf([binding({ category: 'high' })], [dirEntry({ feedCategory: 'high' })]),
    entries: [entry({ base: TOK.B, category: 'custom', pair: 'BBB / USD' }), entry({ base: TOK.C, quote: TOK.D, kind: KIND.Rate, pair: 'CCC rate' })],
    exposure: noLoans(TOK.A, TOK.B, TOK.C),
  });
  assert.equal(plan.changes.length, 0);
  assert.deepEqual(plan.held.map((h) => h.for), ['owner', 'owner']);
  assert.equal(plan.ratesLeft, 1);

  const touch = planFeedUpdate({ wanted: wantedOf([binding()], [dirEntry()]), entries: [entry({ category: 'new', feed: FEED.a2 })], exposure: noLoans(TOK.A) });
  assert.match(touch.held[0].why, /registry has a category new entry/);
});

test("a token with an owner-only entry in any quote, or a rate entry, is held for the owner, and so is a renamed pair", () => {
  const wanted = wantedOf([binding()], [dirEntry()]);
  for (const [other, why] of [
    [entry({ quote: ETH, category: 'high', feed: FEED.b, pair: 'AAA / ETH' }), /category high entry \(AAA \/ ETH\)/],
    [entry({ quote: TOK.D, kind: KIND.Rate, feed: FEED.b, pair: 'AAA rate' }), /a rate entry/],
  ]) {
    const plan = planFeedUpdate({ wanted, entries: [other], exposure: noLoans(TOK.A) });
    assert.equal(plan.changes.length, 0);
    const h = plan.held.find((x) => x.pair === 'AAA / USD');
    assert.equal(h.for, 'owner');
    assert.match(h.why, why);
  }
  const low = planFeedUpdate({ wanted, entries: [entry({ quote: ETH, feed: FEED.b, pair: 'AAA / ETH', category: 'medium' })], exposure: noLoans(TOK.A) });
  assert.deepEqual(low.changes.map(changeLabel), ['AAA / USD', 'AAA / ETH']);

  const renamed = planFeedUpdate({ wanted, entries: [entry({ pair: 'OLD / USD' })], exposure: noLoans(TOK.A) });
  assert.equal(renamed.changes.length, 0);
  assert.match(renamed.held[0].why, /renames the entry OLD/);
});

test('a binding the directory no longer agrees with is not proposed, and its registry entry is not removed', () => {
  const plan = planFeedUpdate({ wanted: wantedOf([binding()], [dirEntry({ proxyAddress: FEED.a2 })]), entries: [entry()], exposure: noLoans(TOK.A) });
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.stale[0].inRegistry, true);
});

test('too many removals in one run are all held', () => {
  const entries = [TOK.A, TOK.B, TOK.C, TOK.D].map((t, i) => entry({ base: t, pair: `T${i} / USD` }));
  const plan = planFeedUpdate({ wanted: wantedOf([], []), entries, exposure: noLoans(TOK.A, TOK.B, TOK.C, TOK.D), maxRemove: 3 });
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.held.length, 4);
  assert.match(plan.held[0].why, /more than the 3/);
  assert.equal(planFeedUpdate({ wanted: wantedOf([], []), entries, exposure: noLoans(TOK.A, TOK.B, TOK.C, TOK.D), maxRemove: 4 }).changes.length, 4);
});

test('a pair a pending proposal covers is left to it', () => {
  const plan = planFeedUpdate({
    wanted: wantedOf([binding()], [dirEntry()]),
    entries: [],
    pending: [{ id: 7n, proposer: addr(1), changes: [{ base: TOK.A, quote: USD, kind: KIND.Price }] }],
    exposure: noLoans(TOK.A),
  });
  assert.equal(plan.changes.length, 0);
  assert.equal(plan.covered[0].proposal, 7n);
});

test('batches split at the registry limit', () => {
  assert.deepEqual(batches([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
});

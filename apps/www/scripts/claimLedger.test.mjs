/** The claim ledger's rule (#3886, ProjectKitDesign test 10). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkClaims, ledgerProblems, markersIn } from './claimLedger.mjs';

const ledger = {
  claims: [
    { id: 'rentals', feature: 'Renting', cards: [], switch: null, state: 'true' },
    { id: 'check-page', feature: 'The check page', cards: ['#3881'], switch: null, state: 'waiting' },
  ],
};

test('a claim marked on a page whose row is true passes', () => {
  const r = checkClaims(ledger, [{ path: 'a.en.md', text: 'Rent it. <!-- claim:rentals -->' }]);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.unused, ['check-page']);
});

test('a claim whose row is waiting fails, naming the card', () => {
  const r = checkClaims(ledger, [{ path: 'P.tsx', text: '<p data-claim="check-page">Check it</p>' }]);
  assert.equal(r.problems.length, 1);
  assert.match(r.problems[0], /P\.tsx:1: claim "check-page" is waiting \(#3881\)/);
});

test('a marker with no row fails', () => {
  const r = checkClaims(ledger, [{ path: 'b.ja.md', text: 'x\n<!-- claim:feed-x -->' }]);
  assert.match(r.problems[0], /b\.ja\.md:2: claim "feed-x" has no row/);
});

test('markers are found in both forms, several to a line', () => {
  assert.deepEqual(markersIn(`<!-- claim:a --> <span data-claim='b'></span>`), [
    { id: 'a', line: 1 },
    { id: 'b', line: 1 },
  ]);
});

test('a component marker is the same however the attribute is written', () => {
  for (const tsx of ['<p data-claim={"check-page"}>x</p>', '<p data-claim = "check-page">x</p>', "<p data-claim={'check-page'}>x</p>"]) {
    const r = checkClaims(ledger, [{ path: 'P.tsx', text: tsx }]);
    assert.equal(r.problems.length, 1, tsx);
    assert.match(r.problems[0], /claim "check-page" is waiting/);
  }
});

test('a marker the check cannot read is refused, not passed over', () => {
  const cases = [
    ['P.tsx', 'const id = "check-page";\nconst A = () => <p data-claim={id}>x</p>;'],
    ['P.tsx', 'const A = () => <p {...{ "data-claim": "check-page" }}>x</p>;'],
    ['a.en.md', 'Text <!-- claim: Check Page -->'],
    ['a.en.md', 'Text <span data-claim=check-page>x</span>'],
  ];
  for (const [path, text] of cases) {
    const r = checkClaims(ledger, [{ path, text }]);
    assert.ok(r.problems.some((p) => /cannot read as a fixed id/.test(p)), `${path}: ${text}`);
  }
});

test('the ledger refuses a repeated id, an unknown state and a waiting row with nothing to wait on', () => {
  const p = ledgerProblems({
    claims: [
      { id: 'a', feature: 'A', cards: [], switch: null, state: 'true' },
      { id: 'a', feature: 'A', cards: [], switch: null, state: 'maybe' },
      { id: 'b', feature: 'B', cards: [], switch: null, state: 'waiting' },
    ],
  });
  assert.ok(p.some((x) => /used twice/.test(x)));
  assert.ok(p.some((x) => /state must be/.test(x)));
  assert.ok(p.some((x) => /names the card or switch/.test(x)));
});

test('the committed ledger is well formed and carries the rows the design names', () => {
  const real = JSON.parse(readFileSync(new URL('../src/content/claims.json', import.meta.url), 'utf8'));
  assert.deepEqual(ledgerProblems(real), []);
  const ids = new Set(real.claims.map((r) => r.id));
  for (const id of ['rentals', 'check-page', 'link-offer-for-rent', 'feed-rentals-by-collection', 'feed-rentals-may-use', 'access-category', 'integrator-registry', 'access-wait-nonzero'])
    assert.ok(ids.has(id), id);
});

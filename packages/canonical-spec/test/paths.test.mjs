// The path runner's data (#3949, CanonicalSpecDesign §10.3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFile } from '../src/parse.mjs';
import { modelObligations, obligationId } from '../src/catalogue.mjs';
import { modelPaths, shortestPrefixes } from '../src/paths.mjs';
import { main as pathsMain } from '../bin/paths.mjs';

const MODEL = `### Model: a lien

**States:**

- None (start): nothing.
- Bound: bound.
- Released (end): ended.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| None | Bind | The owner | VLT-001 | Bound |
| Bound | Pay | A repayment | VLT-001 | Bound |
| Bound | Release | The owner | VLT-001 | Released |
`;

const model = () => parseFile('docs/CanonicalSpec/vault.md', MODEL).models[0];

test('every obligation the model owes has exactly one path, in the catalogue order', () => {
  const m = model();
  const ids = modelObligations(m).map(obligationId);
  assert.deepEqual(modelPaths(m).map((p) => p.id), ids);
});

test('a path reaches its start state by the shortest steps, marked as set-up', () => {
  const m = model();
  assert.deepEqual([...shortestPrefixes(m).get('Released')].map((r) => r.Step), ['Bind', 'Release']);
  const p = modelPaths(m).find((x) => x.id === 'model:lien step bound.release');
  assert.deepEqual(p.steps.map((s) => [s.step, !!s.setUp]), [['Bind', true], ['Release', false]]);
});

test('a refused step leaves the state where it was', () => {
  const p = modelPaths(model()).find((x) => x.id === 'model:lien refused none.release');
  assert.deepEqual(p.steps, [{ row: null, from: 'None', step: 'Release', to: 'None', refused: true }]);
});

test('every step of every path follows the one before it', () => {
  for (const p of modelPaths(model())) {
    let at = 'None';
    for (const s of p.steps) {
      assert.equal(s.from, at, p.id);
      at = s.to;
    }
  }
});

test('the generator prints a model by its key, and refuses an unknown one', () => {
  let text = '';
  assert.equal(pathsMain(['--print', 'allowance'], { out: { write: (t) => (text += t) } }), 0);
  const doc = JSON.parse(text);
  assert.equal(doc.model, 'allowance');
  assert.ok(doc.paths.length > 0);
  assert.equal(pathsMain(['--print', 'no-such-model'], { out: { write: () => {} } }), 2);
});

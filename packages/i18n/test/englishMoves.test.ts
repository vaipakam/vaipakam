/**
 * The rule for text that is not translated yet: it is absent, its readers
 * get the English, and it is on the list (`followEnglish`, sync-english,
 * untranslated).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { GUIDE_DIR } from '@vaipakam/user-guide/paths';
import { requiredLiteralProblems } from '../src/bundleOps.ts';
import { followEnglish } from '../src/followEnglish.ts';
import { lockDrift, lockOf } from '../scripts/sync-english.ts';
import { bundleGaps, guideGaps, readGaps, report } from '../scripts/untranslated.ts';

test('a changed or removed string leaves the translation; the rest stays', () => {
  const before = { a: { kept: 'Keep', changed: 'Old', gone: 'Gone' }, list: ['x', 'y'] };
  const after = { a: { kept: 'Keep', changed: 'New', added: 'Added' }, list: ['x', 'z'] };
  const de = { a: { kept: 'Behalten', changed: 'Alt', gone: 'Weg' }, list: ['ix', 'yps'] };
  assert.deepEqual(followEnglish(before, after, de), { a: { kept: 'Behalten' } });
  assert.deepEqual(followEnglish(after, after, de), { a: { kept: 'Behalten', changed: 'Alt' }, list: ['ix', 'yps'] });
});

test('the lock names what changed, what is gone and what is new', () => {
  const lock = lockOf([['a', 'One'], ['b', 'Two'], ['c', 'Three']]);
  assert.deepEqual(lockDrift(lock, lock), { outdated: [], added: [] });
  assert.deepEqual(lockDrift(lock, lockOf([['a', 'One'], ['b', 'Two, reworded'], ['d', 'Four']])), {
    outdated: ['b', 'c'],
    added: ['d'],
  });
});

test('the list names each missing piece and its languages', () => {
  const gaps = [
    bundleGaps('App', { a: { x: 'X', y: 'Y' } }, { de: { a: { x: 'X-de' } }, fr: {} }),
    guideGaps('Basic guide', '<a id="s"></a>\n\n## S\n', { de: '<a id="s"></a>\n\n## S-de\n' }),
  ];
  const text = report(gaps);
  assert.match(text, /\| App \| 2 \| fr, de \|/);
  assert.match(text, /- `a\.x`: fr\n- `a\.y`: all/);
  assert.match(text, /\| Basic guide \| 0 \| none \|/);
});

test('a language whose guide file is gone lacks every section', () => {
  const real = fs.existsSync;
  const gone = path.join(GUIDE_DIR, 'Basic.fr.md');
  fs.existsSync = (f) => f !== gone && real(f);
  try {
    const basic = readGaps().find((g) => g.name === 'Basic guide')!;
    assert.ok(basic.missing.size > 100);
    assert.ok([...basic.missing.values()].every((codes) => codes.includes('fr')));
  } finally {
    fs.existsSync = real;
  }
});

test('a typed literal is owed by a string that is present, and by a bundle that must be complete', () => {
  const required = { 'a.prompt': ['CONFIRM'] };
  assert.deepEqual(requiredLiteralProblems({}, required), []);
  assert.equal(requiredLiteralProblems({}, required, { complete: true }).length, 1);
  assert.equal(requiredLiteralProblems({ a: { prompt: 'Tapez OUI' } }, required).length, 1);
});

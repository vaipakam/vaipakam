import { test } from 'node:test';
import assert from 'node:assert/strict';
import { completeGuide, completeGuides, untranslatedKeys } from '../src/segments.mjs';

const piece = (anchor, text) => `<a id="${anchor}"></a>\n\n## ${text}\n`;
const EN = ['# Guide\n', piece('a', 'One'), piece('b', 'Two'), piece('c', 'Three')].join('\n');

test('a complete translation is returned as it is', () => {
  const de = ['# Buch\n', piece('a', 'Eins'), piece('b', 'Zwei'), piece('c', 'Drei')].join('\n');
  assert.deepEqual(untranslatedKeys(EN, de), []);
  assert.equal(completeGuide(EN, de), de);
});

test('what a translation lacks is the English section, in the English order', () => {
  const de = [piece('c', 'Drei'), piece('a', 'Eins')].join('\n');
  assert.deepEqual(untranslatedKeys(EN, de), ['', 'b']);
  assert.equal(completeGuide(EN, de), ['# Guide\n', piece('a', 'Eins'), piece('b', 'Two'), piece('c', 'Drei')].join('\n'));
});

test('an edition with nothing translated reads as the English guide', () => {
  assert.equal(completeGuide(EN, ''), EN);
});

test('every edition is completed from the English of its own mode', () => {
  const out = completeGuides({
    'x/Basic.en.md': EN,
    'x/Basic.de.md': piece('a', 'Eins'),
    'x/Advanced.en.md': piece('z', 'Last'),
    'x/Advanced.de.md': '',
  });
  assert.match(out['x/Basic.de.md'], /## Eins[\s\S]*## Two/);
  assert.equal(out['x/Advanced.de.md'], piece('z', 'Last'));
  assert.equal(out['x/Basic.en.md'], EN);
});

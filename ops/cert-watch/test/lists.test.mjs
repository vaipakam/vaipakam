import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseConfusables } from '../src/confusables.mjs';
import { parsePsl } from '../src/psl.mjs';

test('parseConfusables keeps non-ASCII sources whose look-alike is ASCII letters or digits', () => {
  const filler = Array.from({ length: 120 }, (_, i) => `${(0x2460 + i).toString(16).toUpperCase()} ;\t0031 ;\tMA\t# filler`).join('\n');
  const text = [
    '# comment line',
    '0430 ;\t0061 ;\tMA\t# CYRILLIC SMALL LETTER A -> a',
    '0410 ;\t0041 ;\tMA\t# CYRILLIC CAPITAL LETTER A -> A',
    '0031 ;\t006C ;\tMA\t# DIGIT ONE -> l (ASCII source: left to the rule)',
    '2016 ;\t006C 006C ;\tMA\t# double bar -> ll',
    '00E6 ;\t0061 0065 ;\tMA\t# ae',
    '2010 ;\t002D ;\tMA\t# hyphen -> - (not a letter: dropped)',
    filler,
  ].join('\n');
  const m = parseConfusables(text);
  assert.equal(m.get('а'), 'a');
  assert.equal(m.get('А'), 'a');
  assert.equal(m.get('‖'), 'll');
  assert.equal(m.get('æ'), 'ae');
  assert.equal(m.has('1'), false);
  assert.equal(m.has('‐'), false);
  assert.throws(() => parseConfusables('0430 ;\t0061 ;\tMA'), /too small/);
});

test('parsePsl: longest rule, wildcards, exceptions, private section, default rule', () => {
  const filler = Array.from({ length: 1000 }, (_, i) => `filler${i}`).join('\n');
  const psl = parsePsl(['// ICANN', 'com', 'uk', 'co.uk', 'jp', '*.kawasaki.jp', '!city.kawasaki.jp', '// PRIVATE', 'pages.dev', '公司.cn', filler].join('\n'));
  const len = (n) => psl.suffixLength(n.split('.'));
  assert.equal(len('a.b.example.com'), 1);
  assert.equal(len('example.co.uk'), 2);
  assert.equal(len('copy.pages.dev'), 2);
  assert.equal(len('www.foo.kawasaki.jp'), 3);
  assert.equal(len('www.city.kawasaki.jp'), 2);
  assert.equal(len('example.unknowntld'), 1);
  assert.equal(len('x.公司.cn'), 2);
  assert.equal(len('x.xn--55qx5d.cn'), 2);
  assert.equal(len('com'), 1);
  assert.throws(() => parsePsl('com\nnet'), /too small/);
});

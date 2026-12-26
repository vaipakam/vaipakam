import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkGuides } from '../src/check.mjs';
import { GUIDE_DIR } from '../src/paths.mjs';

const section = (anchor, { statements, summary } = {}) =>
  `<a id="${anchor}"></a>\n\n### ${anchor}\n\n` +
  (statements ? `<!-- statements: ${statements} -->\n\n` : '') +
  (summary ? `<!-- summary -->\n\n${summary}\n\n` : '') +
  'Body.\n\n';
const guide = (...parts) => `# G\n\n<a id="chapter.c"></a>\n\n## C\n\n${parts.join('')}`;

const records = new Map([
  ['PLT-001', 'aaaaaaaaaaaaaaaa'],
  ['PLT-002', ''],
]);
const run = (en, other = en, lock = { sections: {} }, opts = {}) =>
  checkGuides({
    files: [
      { name: 'Basic.en.md', text: en },
      { name: 'Basic.de.md', text: other },
    ],
    records,
    lock,
    ...opts,
  });
const texts = (r) => r.problems.map((p) => p.text).join('\n');

test('a locked statement whose hash matches passes, and unbound sections are counted', () => {
  const en = guide(section('s.a', { statements: 'PLT-001', summary: 'Short.' }), section('s.b'));
  const r = run(en, en, { sections: { 'Basic:s.a': { 'PLT-001': 'aaaaaaaaaaaaaaaa' } } });
  assert.deepEqual(r.problems, []);
  assert.ok(r.notes.some((n) => /3 sections, 2 name no statement/.test(n)));
});

test('a changed statement asks for a recheck', () => {
  const en = guide(section('s.a', { statements: 'PLT-001' }));
  const r = run(en, en, { sections: { 'Basic:s.a': { 'PLT-001': 'bbbbbbbbbbbbbbbb' } } });
  assert.match(texts(r), /changed since the section was checked/);
});

test('a missing lock entry names the line to add', () => {
  const en = guide(section('s.a', { statements: 'PLT-001' }));
  assert.match(texts(run(en)), /"Basic:s.a": \{ "PLT-001": "aaaaaaaaaaaaaaaa" \}/);
});

test('a recheck entry is a note, and refused before mainnet', () => {
  const en = guide(section('s.a', { statements: 'PLT-001' }));
  const lock = { sections: { 'Basic:s.a': { 'PLT-001': { recheck: 4516 } } } };
  const r = run(en, en, lock);
  assert.deepEqual(r.problems, []);
  assert.ok(r.notes.some((n) => /recheck pending \(#4516\)/.test(n)));
  assert.match(texts(run(en, en, lock, { preMainnet: true })), /recheck #4516 is still open/);
  const bad = { sections: { 'Basic:s.a': { 'PLT-001': { recheck: 'soon' } } } };
  assert.match(texts(run(en, en, bad)), /must be the approval hash/);
});

test('unknown, unapproved and held ids are refused', () => {
  const en = guide(section('s.a', { statements: 'PLT-777, PLT-002, PLT-950' }));
  const t = texts(run(en));
  assert.match(t, /PLT-777, which the canonical record does not list/);
  assert.match(t, /PLT-002, which the owner has not approved/);
  assert.match(t, /PLT-950, a held statement/);
});

test('a stale lock entry is refused', () => {
  const en = guide(section('s.a'));
  assert.match(texts(run(en, en, { sections: { 'Basic:s.a': { 'PLT-001': 'aaaaaaaaaaaaaaaa' } } })), /no section names it/);
});

test('markers must match English in every language', () => {
  const en = guide(section('s.a', { statements: 'PLT-001', summary: 'Short.' }));
  const de = guide(section('s.a'));
  const t = texts(run(en, de, { sections: { 'Basic:s.a': { 'PLT-001': 'aaaaaaaaaaaaaaaa' } } }));
  // Matched by text, not by the bracketed id, which the specification-tag scan reads as a tag.
  assert.ok(t.includes('#s.a names statements [], Basic.en.md names [' + 'PLT-001]'), t);
  assert.match(t, /has no summary; Basic.en.md has one/);
});

test('anchor and chapter parity, and unanchored chapters', () => {
  const en = guide(section('s.a'), section('s.b'));
  const de = guide(section('s.b'), section('s.x'), section('s.a')) + '## Extra\n\nText.\n';
  const t = texts(run(en, de));
  assert.match(t, /has anchor #s.x the English edition doesn't/);
  assert.match(t, /chapter "Extra" has no <a id> marker/);
  assert.match(t, /#s.a has headings of level \[3, 2\], Basic.en.md has \[3\]/);
});

test('a section with no translation yet is noted, not refused', () => {
  const en = guide(section('s.a', { summary: 'Short.' }), section('s.b'));
  const r = run(en, guide(section('s.b')));
  assert.deepEqual(r.problems, []);
  assert.ok(r.notes.some((n) => /Basic.de.md: 1 section\(s\) shown in English/.test(n)));
});

test('a damaged anchor is refused, not read as a missing translation', () => {
  const en = guide(section('s.a'), section('s.b'));
  const de = en.replace('<a id="s.b"></a>', '<a id="s.b"> </a>');
  assert.match(texts(run(en, de)), /#s.a has headings of level \[3, 3\], Basic.en.md has \[3\]/);
});

test('an English section that is not a section in a translation is refused', () => {
  const en = guide(section('s.a', { summary: 'Short.' }));
  const de = guide('<a id="s.a"></a>\n\n#### s.a\n\nBody.\n\n');
  assert.match(texts(run(en, de)), /Basic.de.md: #s.a is not a section here/);
});

test('a guide names what the wallet signs (`Accept`), never the call structure that carries it', () => {
  const names = readdirSync(GUIDE_DIR).filter((f) => f.endsWith('.md'));
  assert.ok(names.length > 0);
  for (const name of names) {
    const text = readFileSync(join(GUIDE_DIR, name), 'utf8');
    assert.doesNotMatch(text, /AcceptTerms/, name);
    if (name.startsWith('Advanced.')) assert.match(text, /`Accept`/, name);
  }
});

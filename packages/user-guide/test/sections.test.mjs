import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseGuide, sectionMarkdown, guideFileName, SUMMARY_MAX } from '../src/sections.mjs';

const GUIDE = `# Guide

Intro.

<a id="chapter.one"></a>

## One

<!-- summary -->

Chapter one in short.

Body of chapter one.

<a id="one.a"></a>

### A

<!-- statements: PLT-001, VLT-080 -->

<!-- summary -->

Section A in short.

Body of A.

\`\`\`
<!-- summary -->
\`\`\`

<a id="one.b"></a>

### B

Body of B.

<a id="chapter.two"></a>

## Two

Body of two.
`;

test('reads anchored chapters and sections with their markers', () => {
  const { sections, errors } = parseGuide(GUIDE);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    sections.map((s) => [s.anchor, s.depth, s.heading, s.summary, s.statements]),
    [
      ['chapter.one', 2, 'One', 'Chapter one in short.', []],
      ['one.a', 3, 'A', 'Section A in short.', ['PLT-001', 'VLT-080']],
      ['one.b', 3, 'B', null, []],
      ['chapter.two', 2, 'Two', null, []],
    ],
  );
});

test('a marker shown inside a code block is not a marker', () => {
  assert.equal(parseGuide(GUIDE).errors.length, 0);
});

test('sectionMarkdown slices a section, and a chapter with its sections', () => {
  const a = sectionMarkdown(GUIDE, 'one.a');
  assert.match(a, /^<a id="one.a"><\/a>/);
  assert.match(a, /Body of A/);
  assert.doesNotMatch(a, /Body of B/);
  const one = sectionMarkdown(GUIDE, 'chapter.one');
  assert.match(one, /Body of B/);
  assert.doesNotMatch(one, /Body of two/);
  assert.equal(sectionMarkdown(GUIDE, 'missing'), undefined);
});

test('refuses a summary that does not open its section', () => {
  const t = `<a id="x"></a>\n\n### X\n\nFirst.\n\n<!-- summary -->\n\nLate.\n`;
  assert.match(parseGuide(t).errors[0].message, /must open its section/);
});

test('refuses a summary over the limit, counted in characters', () => {
  const long = 'é'.repeat(SUMMARY_MAX + 1);
  const t = `<a id="x"></a>\n\n### X\n\n<!-- summary -->\n\n${long}\n`;
  assert.match(parseGuide(t).errors[0].message, /281 characters/);
  const ok = `<a id="x"></a>\n\n### X\n\n<!-- summary -->\n\n${'é'.repeat(SUMMARY_MAX)}\n`;
  assert.deepEqual(parseGuide(ok).errors, []);
});

test('refuses a malformed or misplaced statements marker', () => {
  const bad = `<a id="x"></a>\n\n### X\n\n<!-- statements: PLT-1, PLT-001, PLT-001 -->\n\nBody.\n`;
  const msgs = parseGuide(bad).errors.map((e) => e.message).join('\n');
  assert.match(msgs, /"PLT-1" is not a statement id/);
  assert.match(msgs, /PLT-001 is named twice/);
  const late = `<a id="x"></a>\n\n### X\n\nBody.\n\n<!-- statements: PLT-001 -->\n`;
  assert.match(parseGuide(late).errors[0].message, /right after the heading/);
  const loose = `<a id="x"></a>\n\n### X\n\n<!-- statements PLT-001 -->\n`;
  assert.match(parseGuide(loose).errors[0].message, /right after the heading/);
});

test('refuses an anchor used twice, and a marker outside any section', () => {
  const t = `<!-- summary -->\n\nStray.\n\n<a id="x"></a>\n\n### X\n\n<a id="x"></a>\n\n### Y\n`;
  const msgs = parseGuide(t).errors.map((e) => e.message).join('\n');
  assert.match(msgs, /#x is used twice/);
  assert.match(msgs, /outside any anchored section/);
});

test('guideFileName', () => {
  assert.deepEqual(guideFileName('Advanced.ta.md'), { mode: 'Advanced', locale: 'ta' });
  assert.equal(guideFileName('README.md'), null);
});

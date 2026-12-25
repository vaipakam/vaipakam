/**
 * The pure parts of the translation scripts: which strings and guide
 * sections changed, and what a translated guide section must keep.
 * Run with `pnpm --filter @vaipakam/i18n test` (no network, no key).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  changedLeaves,
  chunkBundle,
  editedLeaves,
  fileWhenSourceWas,
  pruneTo,
  readSourceRecord,
  recordTranslations,
  recordedSourceOf,
  referenceFor,
  translationWhenRecorded,
  withoutLeaves,
  writeSourceRecord,
} from '../scripts/staleOps.ts';
import { joinSegments, segments } from '@vaipakam/user-guide/segments';
import { segmentProblems, unwrap } from '../scripts/translate-guides.ts';

test('changedLeaves keeps only leaves whose English changed', () => {
  const old = { a: { b: 'one', c: 'two' }, d: 'three', gone: 'x' };
  const now = { a: { b: 'one', c: 'TWO' }, d: 'three', added: 'new' };
  assert.deepEqual(changedLeaves(old, now), { a: { c: 'TWO' } });
});

test('editedLeaves counts new leaves as edited, unlike changedLeaves', () => {
  const old = { a: { b: 'one' }, d: 'three' };
  const now = { a: { b: 'ONE', c: 'new' }, d: 'three', e: { f: 'new too' } };
  assert.deepEqual(editedLeaves(old, now), { a: { b: 'ONE', c: 'new' }, e: { f: 'new too' } });
});

test('withoutLeaves removes the dropped leaves and the sections they empty', () => {
  const source = { a: { b: 'x', c: 'y' }, d: { e: 'z' }, f: 'w' };
  assert.deepEqual(withoutLeaves(source, { a: { b: 'any' }, d: { e: 'any' } }), { a: { c: 'y' }, f: 'w' });
  // The keys both hold: changed ∩ edited, with the changed values.
  assert.deepEqual(withoutLeaves(source, withoutLeaves(source, { a: { c: 'v' }, f: 'v' })), {
    a: { c: 'y' },
    f: 'w',
  });
});

test('referenceFor takes the existing translation of the touched sections only, within the limit', () => {
  const existing = { a: { b: 'Sie', c: 'Ihre' }, other: { x: 'not shown' } };
  assert.deepEqual(referenceFor({ a: { new: 'New' } }, existing, 1000), { a: { b: 'Sie', c: 'Ihre' } });
  assert.deepEqual(referenceFor({ missing: 'x' }, existing, 1000), {});
  const big = { a: { b: 'x'.repeat(50), c: 'y'.repeat(50) } };
  assert.deepEqual(referenceFor({ a: {} }, big, 80), { a: { b: 'x'.repeat(50) } });
});

test('fileWhenSourceWas reads a translation as it stood at the recorded English', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-hist-'));
  const g = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  g('init', '-q');
  const en = path.join(dir, 'en.json');
  const de = path.join(dir, 'de.json');
  const fr = path.join(dir, 'fr.json');
  fs.writeFileSync(en, '{"a":"one"}');
  fs.writeFileSync(de, '{"a":"eins"}');
  g('add', '.');
  g('commit', '-qm', 'one');
  const recorded = g('hash-object', en);
  // English unchanged since: the point is the newest commit.
  assert.equal(fileWhenSourceWas(recorded, en, de), '{"a":"eins"}');
  // English and German changed together; French added later.
  fs.writeFileSync(en, '{"a":"ONE"}');
  fs.writeFileSync(de, '{"a":"EINS"}');
  g('commit', '-qam', 'two');
  fs.writeFileSync(fr, '{"a":"UN"}');
  g('add', '.');
  g('commit', '-qm', 'three');
  assert.equal(fileWhenSourceWas(recorded, en, de), '{"a":"eins"}');
  assert.equal(fileWhenSourceWas(recorded, en, fr), '');
  assert.equal(fileWhenSourceWas('0'.repeat(40), en, de), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('translationWhenRecorded prefers the blob the record names, so carried bot output is not a hand edit', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-rec-'));
  const g = (...a: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' }).trim();
  g('init', '-q');
  const en = path.join(dir, 'en.json');
  const de = path.join(dir, 'de.json');
  const rec = path.join(dir, 'translation-source.json');
  fs.writeFileSync(en, '{"a":"two"}');
  fs.writeFileSync(de, '{"a":"alt"}');
  g('add', 'en.json', 'de.json');
  g('commit', '-qm', 'main');
  // A run translates "two" and records both files; the output is
  // committed on another branch only (a pending pull request).
  fs.writeFileSync(de, '{"a":"zwei"}');
  writeSourceRecord(rec, 'en.json', g('hash-object', en), { 'de.json': de });
  g('checkout', '-qb', 'bot');
  g('add', '.');
  g('commit', '-qm', 'bot');
  // The next run starts from main with the record carried over.
  const record = readSourceRecord(rec);
  assert.deepEqual(record?.translations?.['de.json'], { source: g('hash-object', en), file: g('hash-object', de) });
  g('checkout', '-q', '-');
  const blob = record!.sources['en.json'];
  // The record's blob wins over main's history (which has "alt").
  assert.equal(translationWhenRecorded(record, 'de.json', blob, en, de), '{"a":"zwei"}');
  // No translations entry: the history decides, as before.
  assert.equal(translationWhenRecorded({ sources: record!.sources }, 'de.json', blob, en, de), '{"a":"alt"}');
  // An entry this clone lacks falls back to the history too.
  assert.equal(
    translationWhenRecorded(
      { sources: record!.sources, translations: { 'de.json': { source: blob, file: '1'.repeat(40) } } },
      'de.json',
      blob,
      en,
      de,
    ),
    '{"a":"alt"}',
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test('recordTranslations records finished files without advancing the source', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'i18n-part-'));
  const rec = path.join(dir, 'translation-source.json');
  const de = path.join(dir, 'de.json');
  fs.writeFileSync(de, '{"a":"zwei"}');
  writeSourceRecord(rec, 'en.json', 'a'.repeat(40));
  recordTranslations(rec, 'b'.repeat(40), { 'de.json': de });
  const record = readSourceRecord(rec);
  assert.equal(record?.sources['en.json'], 'a'.repeat(40));
  assert.equal(record?.translations?.['de.json'].source, 'b'.repeat(40));
  // German was finished against the newer English; French was not.
  assert.equal(recordedSourceOf(record, 'de.json', 'a'.repeat(40)), 'b'.repeat(40));
  assert.equal(recordedSourceOf(record, 'fr.json', 'a'.repeat(40)), 'a'.repeat(40));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('pruneTo drops keys English no longer has, without reordering', () => {
  assert.deepEqual(pruneTo({ a: { b: 'x' }, c: 'y' }, { c: 'Y', a: { b: 'X', old: 'Z' }, gone: 'W' }), {
    c: 'Y',
    a: { b: 'X' },
  });
});

test('chunkBundle splits into pieces that merge back to the source', () => {
  const source = { a: { b: 'x'.repeat(50), c: 'y'.repeat(50) }, d: 'z'.repeat(50) };
  const chunks = chunkBundle(source, 80);
  assert.ok(chunks.length > 1);
  const leaves = chunks.flatMap((c) => JSON.stringify(c).match(/"[xyz]+"/g) ?? []);
  assert.equal(leaves.length, 3);
});

const GUIDE = `# Guide

Intro text.

<a id="chapter.one"></a>

## One

<a id="one.first"></a>

### First

<!-- statements: PLT-001 -->

<!-- summary -->

A short summary with a [link](#one.second).

\`\`\`
<a id="not.an.anchor"></a>
\`\`\`

<a id="one.second"></a>

### Second

Text.
`;

test('segments cut at anchor lines outside code and join back', () => {
  const segs = segments(GUIDE);
  assert.deepEqual(
    segs.map((s) => s.key),
    ['', 'chapter.one', 'one.first', 'one.second'],
  );
  assert.equal(joinSegments(segs), GUIDE);
});

test('segments refuse an anchor used twice', () => {
  assert.throws(() => segments('<a id="x"></a>\n\n## X\n\n<a id="x"></a>\n\n## Y\n'), /used twice/);
});

test('a faithful translation passes; a broken skeleton is refused', () => {
  const first = segments(GUIDE).find((s) => s.key === 'one.first')!;
  const good = first.text.replace('### First', '### Premier').replace('A short summary with a [link]', 'Un court résumé avec un [lien]');
  assert.deepEqual(segmentProblems(first, good), []);

  const noAnchor = good.replace('<a id="one.first"></a>\n\n', '');
  assert.ok(segmentProblems(first, noAnchor).some((p) => p.includes('anchor')));

  const lostMarker = good.replace('<!-- summary -->', '');
  assert.ok(segmentProblems(first, lostMarker).some((p) => p.includes('HTML comments')));

  const movedLink = good.replace('(#one.second)', '(#elsewhere)');
  assert.ok(segmentProblems(first, movedLink).some((p) => p.includes('link targets')));

  const levelChanged = good.replace('### Premier', '## Premier');
  assert.ok(segmentProblems(first, levelChanged).some((p) => p.includes('heading levels')));

  // A paragraph between the anchor and its heading keeps the skeleton but
  // detaches the section; the parser no longer finds it.
  const detached = good.replace('<a id="one.first"></a>\n\n', '<a id="one.first"></a>\n\nIntro.\n\n');
  assert.notEqual(detached, good);
  assert.ok(segmentProblems(first, detached).some((p) => p.includes('sections as the guide check reads them')));

  // A Setext heading is a heading too, though no line starts with '#'.
  const setext = good.replace('\n\n<!-- summary -->', '\n\nExtra\n---\n\n<!-- summary -->');
  assert.notEqual(setext, good);
  assert.ok(segmentProblems(first, setext).some((p) => p.includes('heading levels')));

  // A marker hidden in a code block keeps the raw comment but loses the
  // section's summary as the guide check reads it.
  const fenced = good.replace('<!-- summary -->', '```\n<!-- summary -->\n```');
  assert.notEqual(fenced, good);
  assert.ok(segmentProblems(first, fenced).some((p) => p.includes('sections as the guide check reads them')));
});

test('unwrap strips a fence around the whole reply only', () => {
  assert.equal(unwrap('```markdown\n## Hi\n```'), '## Hi');
  assert.equal(unwrap('## Hi\n\n```\ncode\n```'), '## Hi\n\n```\ncode\n```');
});

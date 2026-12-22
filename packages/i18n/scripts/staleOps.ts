/**
 * What the `--stale` modes need beyond `bundleOps`: which English text
 * changed since the translations were last made, a record of that point,
 * and a way to cut a request into pieces a reply can hold.
 *
 * WHERE "LAST TRANSLATED" IS KEPT. A small committed record,
 * `translation-source.json`, holds the git blob id of each English source
 * at the last run that translated every target. The English text of that
 * moment is read back from git (`git cat-file`), so the record stays a few
 * lines however large the source is, and nothing about it can drift from
 * what was actually committed. A blob the clone cannot find (a shallow
 * clone, or a record written from an uncommitted file) is an error that
 * says so, never a silent "nothing changed".
 *
 * No record yet means no English text is known to have changed: only the
 * keys a locale lacks are translated, and the run writes the first record.
 *
 * Script-only (node:fs, git), like `writeFileAtomic`.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Bundle } from '../src/bundleOps.ts';
import { writeFileAtomic } from './writeFileAtomic.ts';

const isBranch = (v: unknown): v is Bundle =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export interface SourceRecord {
  /** What the record is, for a reader who finds the file. */
  readonly $comment?: string;
  /** Source file name (relative to the record's folder) → git blob id. */
  readonly sources: Record<string, string>;
  /**
   * Translated file name (relative to the record's folder) → the English
   * it was last completed against and the file as that run left it. A
   * file is retranslated for what changed since ITS English (a run that
   * failed elsewhere still records the files it finished), and a later
   * change to the file itself is a hand edit, told apart from the run's
   * own output even while a pending pull request carries that output.
   */
  readonly translations?: Record<string, TranslationEntry>;
}

export interface TranslationEntry {
  /** Git blob of the English source the file was completed against. */
  readonly source: string;
  /** Git blob of the translated file as that run left it. */
  readonly file: string;
}

const COMMENT =
  'Written by the translation scripts (--stale). Each entry is the git blob of an English source ' +
  'at the last run that translated every target language; the next run retranslates what changed ' +
  'since. Each translations entry names the English a translated file was last completed against ' +
  'and the file as that run left it, so a later change to it is known as a hand edit. ' +
  'Do not edit by hand.';

export function readSourceRecord(file: string): SourceRecord | null {
  if (!fs.existsSync(file)) return null;
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as SourceRecord;
  if (!raw || typeof raw !== 'object' || !isBranch(raw.sources as unknown as Bundle)) {
    throw new Error(`${file}: not a translation source record`);
  }
  return raw;
}

/**
 * Record `blob` for `name`, keeping the other entries, and each translated
 * file in `translations` (name → path on disk) as complete against `blob`.
 */
export function writeSourceRecord(
  file: string,
  name: string,
  blob: string,
  translations: Record<string, string> = {},
): void {
  writeRecord(file, { [name]: blob }, blob, translations);
}

/**
 * Record only the translated files in `translations` (name → path) as
 * complete against the English `sourceBlob`, leaving the sources as they
 * are: for a run that finished these files but failed others.
 */
export function recordTranslations(file: string, sourceBlob: string, translations: Record<string, string>): void {
  writeRecord(file, {}, sourceBlob, translations);
}

function writeRecord(
  file: string,
  sources: Record<string, string>,
  sourceBlob: string,
  translations: Record<string, string>,
): void {
  const prior = readSourceRecord(file);
  const sorted = <T>(r: Record<string, T>) =>
    Object.fromEntries(Object.entries(r).sort(([a], [b]) => a.localeCompare(b)));
  const allSources = sorted({ ...(prior?.sources ?? {}), ...sources });
  const written = Object.fromEntries(
    Object.entries(translations).map(([n, f]) => [n, { source: sourceBlob, file: gitBlobOf(f) }]),
  );
  const entries = sorted({ ...(prior?.translations ?? {}), ...written });
  const body: Record<string, unknown> = { $comment: COMMENT, sources: allSources };
  if (Object.keys(entries).length > 0) body.translations = entries;
  writeFileAtomic(file, JSON.stringify(body, null, 2) + '\n');
}

/**
 * The English a translated file was last completed against: its own
 * entry's, else the source's last complete run (`sourceBlob`).
 */
export function recordedSourceOf(record: SourceRecord | null, name: string, sourceBlob: string | undefined) {
  return record?.translations?.[name]?.source ?? sourceBlob;
}

/** The git blob id of a file's current content (`git hash-object`). */
export function gitBlobOf(file: string): string {
  return execFileSync('git', ['hash-object', file], { cwd: path.dirname(file), encoding: 'utf8' }).trim();
}

/** The text of a git blob, or an error saying why it cannot be read. */
export function gitBlobText(blob: string, cwd: string): string {
  if (!/^[0-9a-f]{40,64}$/.test(blob)) throw new Error(`"${blob}" is not a git blob id`);
  try {
    return execFileSync('git', ['cat-file', 'blob', blob], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    throw new Error(
      `The English text last translated (git blob ${blob}) is not in this clone. ` +
        'Fetch the full history (a shallow clone lacks it). If the record was written from ' +
        'an uncommitted file, check every translation by hand and re-record with --record-only.',
    );
  }
}

/**
 * The leaves of `now` whose value differs from the same leaf in `old`,
 * keeping the nesting. A leaf `old` lacks is not "changed" (a locale that
 * lacks it is caught as missing); an array is one leaf.
 */
export function changedLeaves(old: Bundle, now: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(now)) {
    if (!Object.hasOwn(old, key)) continue;
    const before = old[key];
    if (isBranch(value)) {
      if (!isBranch(before)) {
        out[key] = value; // a leaf became a section: all of it is new text
        continue;
      }
      const sub = changedLeaves(before, value);
      if (Object.keys(sub).length > 0) out[key] = sub;
    } else if (JSON.stringify(before) !== JSON.stringify(value)) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * `subject` less every key `source` does not have, in `subject`'s own
 * order (unlike `orderLike`, it reorders nothing, so the diff shows only
 * the removals).
 */
export function pruneTo(source: Bundle, subject: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(subject)) {
    if (!Object.hasOwn(source, key)) continue;
    const counterpart = source[key];
    out[key] = isBranch(value) && isBranch(counterpart) ? pruneTo(counterpart, value) : value;
  }
  return out;
}

/** A leaf's path as keys (keys may contain dots). */
function* leaves(b: Bundle, prefix: string[] = []): Generator<[string[], string | string[]]> {
  for (const [key, value] of Object.entries(b)) {
    if (isBranch(value)) yield* leaves(value, [...prefix, key]);
    else yield [[...prefix, key], value];
  }
}

function setIn(b: Bundle, keys: string[], value: string | string[]): void {
  let node = b;
  for (const k of keys.slice(0, -1)) {
    if (!isBranch(node[k])) node[k] = {};
    node = node[k] as Bundle;
  }
  node[keys[keys.length - 1]] = value;
}

/**
 * Cut `source` into pieces of at most about `maxChars` characters of JSON,
 * each keeping the nesting of its leaves, so each piece's reply fits in one
 * response. A single leaf larger than the limit is a piece of its own.
 */
export function chunkBundle(source: Bundle, maxChars: number): Bundle[] {
  const chunks: Bundle[] = [];
  let current: Bundle = {};
  let size = 0;
  for (const [keys, value] of leaves(source)) {
    const cost = JSON.stringify(value).length + keys.join('.').length + 8;
    if (size > 0 && size + cost > maxChars) {
      chunks.push(current);
      current = {};
      size = 0;
    }
    setIn(current, keys, value);
    size += cost;
  }
  if (size > 0) chunks.push(current);
  return chunks;
}

/**
 * The leaves of `now` that are new since `old` or whose value differs from
 * it. Unlike `changedLeaves`, a leaf `old` lacks counts: it is how a locale
 * shows that someone translated a new key by hand.
 */
export function editedLeaves(old: Bundle, now: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(now)) {
    const before = Object.hasOwn(old, key) ? old[key] : undefined;
    if (isBranch(value)) {
      const sub = editedLeaves(isBranch(before) ? before : {}, value);
      if (Object.keys(sub).length > 0) out[key] = sub;
    } else if (JSON.stringify(before) !== JSON.stringify(value)) {
      out[key] = value;
    }
  }
  return out;
}

/** `source` less every leaf `drop` holds (by path), with empty sections removed. */
export function withoutLeaves(source: Bundle, drop: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(source)) {
    const d = Object.hasOwn(drop, key) ? drop[key] : undefined;
    if (d === undefined) {
      out[key] = value;
    } else if (isBranch(value) && isBranch(d)) {
      const sub = withoutLeaves(value, d);
      if (Object.keys(sub).length > 0) out[key] = sub;
    }
    // A leaf in `drop`, or a section `drop` holds as a leaf: removed.
  }
  return out;
}

/**
 * The existing translation of the sections `chunk` touches, cut to about
 * `maxChars`: the reference a request carries so a new or changed string
 * keeps the locale's form of address, tone and terms.
 */
export function referenceFor(chunk: Bundle, existing: Bundle, maxChars: number): Bundle {
  const picked: Bundle = {};
  for (const key of Object.keys(chunk)) {
    if (Object.hasOwn(existing, key)) picked[key] = existing[key];
  }
  return chunkBundle(picked, maxChars)[0] ?? {};
}

const git = (args: string[], cwd: string): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * The text of `file` as it stood when its sibling `sourceFile` (the English
 * edition) was last the git blob `blob` on the current branch: the point
 * the record says every translation was made from. `''` when `file` did
 * not exist then; null when the history does not show the blob (a shallow
 * clone, or a blob never committed on this branch).
 *
 * A translation that differs from this text was edited after that point,
 * by hand, usually in the same change that edited the English, so a run
 * keeps it rather than translating that string again.
 */
export function fileWhenSourceWas(blob: string, sourceFile: string, file: string): string | null {
  if (!/^[0-9a-f]{40,64}$/.test(blob)) return null;
  const cwd = path.dirname(sourceFile);
  try {
    const top = git(['rev-parse', '--show-toplevel'], cwd).trim();
    const rel = (f: string) => path.relative(top, f).split(path.sep).join('/');
    const commits = git(['log', '--format=%H', `--find-object=${blob}`, 'HEAD', '--', rel(sourceFile)], top)
      .split('\n')
      .filter(Boolean);
    if (commits.length === 0) return null;
    // Newest commit that added or removed the blob: if the source still
    // is the blob there, that commit is the point; otherwise the commit
    // removed it, and the point is its parent.
    let point = commits[0];
    let there = '';
    try {
      there = git(['rev-parse', `${point}:${rel(sourceFile)}`], top).trim();
    } catch {
      there = '';
    }
    if (there !== blob) point = `${point}^`;
    try {
      git(['cat-file', '-e', `${point}:${rel(file)}`], top);
    } catch {
      return ''; // the translation did not exist then
    }
    return git(['show', `${point}:${rel(file)}`], top);
  } catch {
    return null;
  }
}

/**
 * A translated file as the last recording run left it: the blob its
 * record entry names when this clone has that blob, else the file as it
 * stood in the history where the source was the English it was completed
 * against (`fileWhenSourceWas`). '' when the file did not exist then;
 * null when neither can be read.
 */
export function translationWhenRecorded(
  record: SourceRecord | null,
  name: string,
  sourceBlob: string,
  sourceFile: string,
  file: string,
): string | null {
  const entry = record?.translations?.[name];
  if (entry) {
    try {
      return gitBlobText(entry.file, path.dirname(file));
    } catch {
      // Not in this clone: fall back to the history.
    }
  }
  return fileWhenSourceWas(entry?.source ?? sourceBlob, sourceFile, file);
}

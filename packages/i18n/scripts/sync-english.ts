#!/usr/bin/env tsx
/**
 * After an English edit, take out the translations it made out of date, so
 * readers get the English there until it is translated again. The rule:
 * a language's file holds only translations of the English as it stands;
 * what is not translated yet is absent, and every reader falls back to the
 * English for it.
 *
 *   pnpm --filter @vaipakam/i18n sync-english            # after editing English
 *   pnpm --filter @vaipakam/i18n sync-english --check    # refuse a forgotten run
 *
 * Covers the user guides (by section) and the site's strings (by key). Each
 * has a lock, `english.lock.json`, with a hash of every English piece as
 * the present translations were made from; the check refuses a lock that is
 * behind the English. The app needs no lock: its `en.json` is generated,
 * and `pnpm --filter @vaipakam/app i18n:template` applies the same rule
 * between the old template and the new one.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { guideFileName } from '@vaipakam/user-guide/sections';
import { joinSegments, segments } from '@vaipakam/user-guide/segments';
import { GUIDE_DIR, PACKAGE_ROOT } from '@vaipakam/user-guide/paths';
import { leafAt, leafPaths, type Bundle } from '../src/bundleOps.ts';
import { writeFileAtomic } from './writeFileAtomic.ts';

/** A piece of English (a section's anchor, a string's key) → its hash. */
export type EnglishLock = Record<string, string>;

export const englishHash = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);

export function lockOf(pieces: Iterable<readonly [string, string]>): EnglishLock {
  return Object.fromEntries([...pieces].map(([key, text]) => [key, englishHash(text)]));
}

/** What moved between `lock` and the English now: `outdated` pieces changed
 *  or left the English, so no translation of them may stay; `added` ones
 *  are new to the lock. */
export function lockDrift(lock: EnglishLock, now: EnglishLock): { outdated: string[]; added: string[] } {
  return {
    outdated: Object.keys(lock).filter((key) => now[key] !== lock[key]),
    added: Object.keys(now).filter((key) => !Object.hasOwn(lock, key)),
  };
}

const REPO_ROOT = path.resolve(PACKAGE_ROOT, '../..');
const WWW_I18N = path.join(REPO_ROOT, 'apps/www/src/i18n');

/** One English source: its pieces, its lock, and how to drop pieces from
 *  the files that translate it. */
interface Surface {
  readonly name: string;
  readonly lockFile: string;
  readonly now: EnglishLock;
  /** Drops `keys` from every translation; the files it changed. */
  drop(keys: ReadonlySet<string>): string[];
}

function guideSurface(mode: string): Surface {
  const files = fs.readdirSync(GUIDE_DIR).filter((f) => guideFileName(f)?.mode === mode);
  const read = (f: string) => fs.readFileSync(path.join(GUIDE_DIR, f), 'utf8');
  return {
    name: `${mode} guide`,
    lockFile: path.join(PACKAGE_ROOT, `${mode.toLowerCase()}.english.lock.json`),
    now: lockOf(segments(read(`${mode}.en.md`)).map((s) => [s.key, s.text] as const)),
    drop(keys) {
      return files
        .filter((f) => f !== `${mode}.en.md`)
        .filter((f) => {
          const own = segments(read(f));
          const kept = own.filter((s) => !keys.has(s.key));
          if (kept.length === own.length) return false;
          writeFileAtomic(path.join(GUIDE_DIR, f), joinSegments(kept));
          return true;
        });
    },
  };
}

/** `bundle` less the leaves at `keys`, with empty sections removed. */
function withoutKeys(bundle: Bundle, keys: ReadonlySet<string>, prefix = ''): Bundle {
  const out: Bundle = {};
  for (const [name, value] of Object.entries(bundle)) {
    const key = `${prefix}${name}`;
    if (keys.has(key)) continue;
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const sub = withoutKeys(value as Bundle, keys, `${key}.`);
      if (Object.keys(sub).length > 0) out[name] = sub;
    } else out[name] = value;
  }
  return out;
}

function siteSurface(): Surface {
  const dir = path.join(WWW_I18N, 'locales');
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as Bundle;
  const en = read('en.json');
  return {
    name: 'site strings',
    lockFile: path.join(WWW_I18N, 'english.lock.json'),
    now: lockOf(leafPaths(en).map((key) => [key, JSON.stringify(leafAt(en, key))] as const)),
    drop(keys) {
      return fs
        .readdirSync(dir)
        .filter((f) => f.endsWith('.json') && f !== 'en.json')
        .filter((f) => {
          const before = read(f);
          const after = withoutKeys(before, keys);
          if (JSON.stringify(after) === JSON.stringify(before)) return false;
          writeFileAtomic(path.join(dir, f), JSON.stringify(after, null, 2) + '\n');
          return true;
        });
    },
  };
}

function main(): void {
  const args = process.argv.slice(2).filter((a) => a !== '--');
  const check = args.includes('--check');
  if (args.some((a) => a !== '--check')) {
    console.error(`Unknown argument: ${args.find((a) => a !== '--check')}`);
    process.exit(1);
  }
  let behind = 0;
  for (const surface of [guideSurface('Basic'), guideSurface('Advanced'), siteSurface()]) {
    const lock = fs.existsSync(surface.lockFile)
      ? (JSON.parse(fs.readFileSync(surface.lockFile, 'utf8')) as EnglishLock)
      : {};
    const { outdated, added } = lockDrift(lock, surface.now);
    if (outdated.length === 0 && added.length === 0) {
      console.log(`[sync-english] ${surface.name}: up to date`);
      continue;
    }
    if (check) {
      behind += 1;
      const some = [...outdated, ...added].map((k) => k || '(opening text)');
      console.error(
        `[sync-english] ${surface.name}: ${outdated.length} English piece(s) changed or removed, ` +
          `${added.length} added since the last run: ${some.slice(0, 8).join(', ')}${some.length > 8 ? ', …' : ''}`,
      );
      continue;
    }
    const changed = surface.drop(new Set(outdated));
    writeFileAtomic(surface.lockFile, JSON.stringify(surface.now, null, 2) + '\n');
    console.log(
      `[sync-english] ${surface.name}: ${outdated.length} changed or removed, ${added.length} added; ` +
        `translations taken out of ${changed.length} file(s)`,
    );
  }
  if (behind > 0) {
    console.error('\nRun `pnpm --filter @vaipakam/i18n sync-english` and commit the result. No translation is needed.');
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();

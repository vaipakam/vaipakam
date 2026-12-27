#!/usr/bin/env tsx
/**
 * What is not translated yet: every English string or guide section a
 * language does not have, which readers of that language see in English.
 *
 *   pnpm --filter @vaipakam/i18n untranslated                 # the list, as Markdown
 *   pnpm --filter @vaipakam/i18n untranslated --require-all   # also refuse any gap
 *
 * CI writes the list to the workspaces job's summary. `--require-all` is
 * the mainnet gate: the languages must be complete again before launch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { segments, untranslatedKeys } from '@vaipakam/user-guide/segments';
import { GUIDE_DIR, PACKAGE_ROOT } from '@vaipakam/user-guide/paths';
import { leafPaths, missingSubtree, type Bundle } from '../src/bundleOps.ts';

/** One place text lives: English piece → the languages that lack it. */
export interface Gaps {
  readonly name: string;
  readonly languages: readonly string[];
  readonly missing: ReadonlyMap<string, readonly string[]>;
}

/** `english`: every piece, in the English order, which the list keeps. */
function collect(name: string, english: readonly string[], byLanguage: Record<string, readonly string[]>): Gaps {
  const missing = new Map<string, string[]>();
  for (const key of english) {
    const codes = Object.keys(byLanguage).filter((code) => byLanguage[code].includes(key));
    if (codes.length > 0) missing.set(key, codes);
  }
  return { name, languages: Object.keys(byLanguage), missing };
}

export function bundleGaps(name: string, en: Bundle, bundles: Record<string, Bundle>): Gaps {
  return collect(
    name,
    leafPaths(en),
    Object.fromEntries(
      Object.entries(bundles).map(([code, bundle]) => {
        const gap = missingSubtree(en, bundle);
        return [code, gap ? leafPaths(gap) : []];
      }),
    ),
  );
}

export function guideGaps(name: string, en: string, editions: Record<string, string>): Gaps {
  return collect(
    name,
    segments(en).map((s) => s.key),
    Object.fromEntries(Object.entries(editions).map(([code, text]) => [code, untranslatedKeys(en, text)])),
  );
}

export function report(all: readonly Gaps[]): string {
  const lines = ['# Not translated yet', '', 'Readers of these languages see the English text here.', ''];
  lines.push('| Where | Pieces | Languages affected |', '| --- | --- | --- |');
  for (const g of all) {
    const codes = new Set([...g.missing.values()].flat());
    lines.push(`| ${g.name} | ${g.missing.size} | ${codes.size === 0 ? 'none' : [...codes].join(', ')} |`);
  }
  for (const g of all) {
    if (g.missing.size === 0) continue;
    lines.push('', `## ${g.name}`, '');
    for (const [key, codes] of g.missing) {
      lines.push(`- \`${key || '(opening text)'}\`: ${codes.length === g.languages.length ? 'all' : codes.join(', ')}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function readGaps(): Gaps[] {
  const root = path.resolve(PACKAGE_ROOT, '../..');
  const json = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
  // The languages offered to readers, from the one list, never from the
  // files found: a language whose file is gone lacks everything.
  const codes: string[] = json(path.join(root, 'apps/app/src/i18n/translatedLocales.json')).filter(
    (c: string) => c !== 'en',
  );
  const perLanguage = <T>(read: (file: string) => T, name: (code: string) => string, empty: T) =>
    Object.fromEntries(codes.map((c) => [c, fs.existsSync(name(c)) ? read(name(c)) : empty]));
  const strings = (name: string, app: string): Gaps => {
    const file = (c: string) => path.join(root, 'apps', app, 'src/i18n/locales', `${c}.json`);
    return bundleGaps(name, json(file('en')), perLanguage<Bundle>(json, file, {}));
  };
  const guide = (mode: string): Gaps => {
    const file = (c: string) => path.join(GUIDE_DIR, `${mode}.${c}.md`);
    const text = (f: string) => fs.readFileSync(f, 'utf8');
    return guideGaps(`${mode} guide`, text(file('en')), perLanguage<string>(text, file, ''));
  };
  return [strings('App', 'app'), strings('Site', 'www'), guide('Basic'), guide('Advanced')];
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const gaps = readGaps();
  console.log(report(gaps));
  if (process.argv.includes('--require-all') && gaps.some((g) => g.missing.size > 0)) {
    console.error('Some text is not translated yet, and --require-all refuses that.');
    process.exit(1);
  }
}

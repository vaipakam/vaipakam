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
import { guideFileName } from '@vaipakam/user-guide/sections';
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

function readGaps(): Gaps[] {
  const root = path.resolve(PACKAGE_ROOT, '../..');
  const json = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const strings = (name: string, app: string, listFile?: string): Gaps => {
    const dir = path.join(root, 'apps', app, 'src/i18n/locales');
    // The languages the app offers as translated; else every bundle.
    const codes: string[] = listFile
      ? json(path.join(root, 'apps', app, listFile)).filter((c: string) => c !== 'en')
      : fs.readdirSync(dir).map((f) => f.replace(/\.json$/, '')).filter((c) => c !== 'en');
    return bundleGaps(
      name,
      json(path.join(dir, 'en.json')),
      Object.fromEntries(codes.map((c) => [c, json(path.join(dir, `${c}.json`))])),
    );
  };
  const guide = (mode: string): Gaps => {
    const read = (f: string) => fs.readFileSync(path.join(GUIDE_DIR, f), 'utf8');
    const files = fs.readdirSync(GUIDE_DIR).filter((f) => guideFileName(f)?.mode === mode);
    return guideGaps(
      `${mode} guide`,
      read(`${mode}.en.md`),
      Object.fromEntries(
        files.map((f) => [guideFileName(f)!.locale, f] as const).filter(([c]) => c !== 'en').map(([c, f]) => [c, read(f)]),
      ),
    );
  };
  return [strings('App', 'app', 'src/i18n/translatedLocales.json'), strings('Site', 'www'), guide('Basic'), guide('Advanced')];
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const gaps = readGaps();
  console.log(report(gaps));
  if (process.argv.includes('--require-all') && gaps.some((g) => g.missing.size > 0)) {
    console.error('Some text is not translated yet, and --require-all refuses that.');
    process.exit(1);
  }
}

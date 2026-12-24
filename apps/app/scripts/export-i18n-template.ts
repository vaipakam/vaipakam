/**
 * Regenerate `src/i18n/locales/en.json` — the translators' template —
 * from the English catalog in `src/content/copy.ts`.
 *
 *     pnpm --filter @vaipakam/app i18n:template
 *
 * en.json is NOT loaded at runtime (copy.ts itself is the English
 * source of truth, reaching i18next as per-key `defaultValue`s). It
 * exists so translators — human or the @vaipakam/i18n translate
 * script — have the exact key structure to mirror in
 * `locales/<code>.json`. A vitest drift check
 * (`src/i18n/enTemplate.test.ts`) fails when copy.ts strings change
 * without re-running this, so the template can't go stale.
 *
 * It also keeps the translations honest when the English moves: a string
 * whose English changed, or that the English no longer has, is taken out of
 * every translated bundle (`followEnglish`), so its readers get the English
 * until it is translated again. No translation by hand is needed.
 *
 * Function-valued entries (parametrized strings) are skipped — they
 * are not yet translatable; see the note in src/i18n/reactiveCopy.ts.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { contractErrorCatalog } from '@vaipakam/lib';
import { copySource } from '../src/content/copy.ts';
import { buildTemplate } from '../src/i18n/template.ts';
import { changedLeaves, followEnglish, leafPaths, type Bundle } from '@vaipakam/i18n';
import { TRANSLATED_LOCALES } from '../src/i18n/localeConfig.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_PATH = path.resolve(
  __dirname,
  '..',
  'src',
  'i18n',
  'locales',
  'en.json',
);

// `copy.*` comes from copy.ts; `contractError.*` is the shared revert-copy
// catalog owned by @vaipakam/lib (English source), seeded here so translators
// localize it per key — the app's decode path resolves `contractError.<key>`
// at runtime with the lib English as the defaultValue.
const template: Bundle = {
  copy: buildTemplate(copySource),
  contractError: contractErrorCatalog(),
};

/** The template as it stood: the English the bundles translate. */
let before: Bundle;
try {
  before = JSON.parse(fs.readFileSync(OUT_PATH, 'utf8')) as Bundle;
} catch (error) {
  throw new Error(
    'locales/en.json is not valid JSON (an unresolved merge?). Take either side of it, then run this again: ' +
      (error as Error).message,
  );
}

const changed = new Set(leafPaths(changedLeaves(before, template)));
for (const code of TRANSLATED_LOCALES) {
  if (code === 'en') continue;
  const file = path.join(path.dirname(OUT_PATH), `${code}.json`);
  const text = fs.readFileSync(file, 'utf8');
  const next = JSON.stringify(followEnglish(before, template, JSON.parse(text) as Bundle), null, 2) + '\n';
  if (next === text) continue;
  fs.writeFileSync(file, next);
  console.log(`[i18n:template] ${code}.json: took out the strings whose English changed or is gone`);
}

// A record of a string still shown in English is about the English it was
// made against; that string is untranslated now, not English-valued.
const RECORD = path.resolve(path.dirname(OUT_PATH), '..', 'english-valued-baseline.json');
const record = JSON.parse(fs.readFileSync(RECORD, 'utf8')) as Record<string, unknown>;
const live = new Set(leafPaths(template));
const leafOf = (key: string): string => key.replace(/\[\d+\]$/, '');
const kept = Object.fromEntries(
  Object.entries(record).filter(([key]) => live.has(leafOf(key)) && !changed.has(leafOf(key))),
);
if (Object.keys(kept).length < Object.keys(record).length) {
  fs.writeFileSync(RECORD, JSON.stringify(kept, null, 2) + '\n');
}

// LAST: this file is the record of the English the bundles were made from.
// Written first, a run that stopped at a broken bundle would leave the next
// run nothing to compare, and the old translations would stay.
fs.writeFileSync(OUT_PATH, JSON.stringify(template, null, 2) + '\n');
console.log(`[i18n:template] wrote ${OUT_PATH}`);

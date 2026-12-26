import { completeGuide } from './segments.mjs';

/**
 * The guide files as one lazy chunk each (#4518), for a surface that needs
 * one language at a time (the app's info-icon sheet). A Vite module.
 */
const LOADERS = import.meta.glob<string>('../content/userguide/*.md', {
  query: '?raw',
  import: 'default',
});

export type GuideMode = 'Basic' | 'Advanced';

/** The guide text for `mode` in `locale`, or `undefined` when that language
 *  has no copy (the caller decides whether to fall back to English). A
 *  section the language has no translation of yet is the English one. */
export async function loadGuide(mode: GuideMode, locale: string): Promise<string | undefined> {
  const load = LOADERS[`../content/userguide/${mode}.${locale}.md`];
  if (load === undefined) return undefined;
  if (locale === 'en') return load();
  const [text, english] = await Promise.all([load(), LOADERS[`../content/userguide/${mode}.en.md`]()]);
  return completeGuide(english, text);
}

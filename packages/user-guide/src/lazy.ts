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
 *  has no copy (the caller decides whether to fall back to English). */
export async function loadGuide(mode: GuideMode, locale: string): Promise<string | undefined> {
  const load = LOADERS[`../content/userguide/${mode}.${locale}.md`];
  return load === undefined ? undefined : load();
}

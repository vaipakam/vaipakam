/**
 * Every guide file, bundled eagerly, keyed by its path relative to this
 * module (`../content/userguide/Basic.en.md`). For a page that renders or
 * searches the whole guide (#4518). A Vite module: `import.meta.glob` is
 * resolved by the consumer's build.
 */
export const GUIDE_FILES: Readonly<Record<string, string>> = import.meta.glob(
  '../content/userguide/*.md',
  { eager: true, query: '?raw', import: 'default' },
);

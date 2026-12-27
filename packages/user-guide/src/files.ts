import { completeGuides } from './segments.mjs';

/**
 * Every guide file as a reader gets it (a section with no translation yet is
 * the English one), bundled eagerly, keyed by its path relative to this
 * module (`../content/userguide/Basic.en.md`). For a page that renders or
 * searches the whole guide (#4518). A Vite module: `import.meta.glob` is
 * resolved by the consumer's build.
 */
export const GUIDE_FILES: Readonly<Record<string, string>> = completeGuides(
  import.meta.glob<string>('../content/userguide/*.md', {
    eager: true,
    query: '?raw',
    import: 'default',
  }),
);

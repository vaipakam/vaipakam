import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The app's own pages. `view/` is the separate view-only page. */
const SRC = fileURLToPath(new URL('..', import.meta.url));
const CSS = ['global.css', 'workspace.css'].map((f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8')).join('\n');

const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.startsWith('view'));

describe('fact lists', () => {
  /** A `<dl>` with no style falls back to the browser's: the value indented
   *  under its label, outside the app's table. */
  it('every list of facts carries a class the app styles', () => {
    const lists = files.flatMap((f) => [...readFileSync(join(SRC, f), 'utf8').matchAll(/<dl\b([^>]*)>/g)].map((m) => ({ f, attrs: m[1] ?? '' })));
    expect(lists.length).toBeGreaterThan(10);
    const plain = lists.filter(({ attrs }) => {
      const classes = /className="([^"]+)"/.exec(attrs)?.[1]?.split(/\s+/) ?? [];
      return !classes.some((c) => new RegExp(`\\.${c}(?![\\w-])`).test(CSS));
    });
    expect(plain).toEqual([]);
  });
});

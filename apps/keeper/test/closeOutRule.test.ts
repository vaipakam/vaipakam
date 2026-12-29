import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

/** The apps' own cards, until they ask `judgeCloseOut` too. Remove a line when
 *  its file does; add none. */
const UNTIL_THEY_ASK_THE_RULE = [
  'apps/alpha05/src/shared/runYourself/review.ts',
];

describe('one rule decides what a failed close-out may be sent as', () => {
  it('no program decides on a trial run ending in the fallback by itself', () => {
    const files = execFileSync('git', ['ls-files', 'apps/*/src/*.ts', 'apps/*/src/*.tsx'], { cwd: ROOT, encoding: 'utf8' })
      .split('\n')
      .filter((f) => f !== '' && !/\.test\.tsx?$/.test(f));
    expect(files.length).toBeGreaterThan(100);
    const deciding = files.filter((f) => {
      const text = readFileSync(`${ROOT}/${f}`, 'utf8');
      return /previewCloseOut/.test(text) && /['"]fallback['"]/.test(text);
    });
    expect(deciding).toEqual(UNTIL_THEY_ASK_THE_RULE);
  });
});

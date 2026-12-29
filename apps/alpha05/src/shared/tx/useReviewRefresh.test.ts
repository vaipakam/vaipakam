import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));

/** What each caller of the hook gives it, by file. */
const calls = files(join(__dirname, '../..')).flatMap((f) => {
  const source = readFileSync(f, 'utf8');
  return [...source.matchAll(/useReviewRefresh<[^(]*\(\{([\s\S]*?)\n\s*\}\);/g)].map((m) => ({ file: f, body: m[1]! }));
});

describe('a review read again while it is open', () => {
  it('always takes back what the reader said to the old figures: the consent, or the next press of Confirm', () => {
    expect(calls.length).toBeGreaterThan(40);
    const names = (body: string) => /^\s*tx(,|:)/m.test(body) || /^\s*clearConsent: (set[A-Z]\w*,|\(none\) => \{\s*set[A-Z]\w*\(none\))/m.test(body);
    expect(calls.filter((c) => !names(c.body)).map((c) => c.file)).toEqual([]);
  });

  it('names its tracker wherever Confirm can open without a consent', () => {
    const optional = calls.filter((c) => !/^\s*tx(,|:)/m.test(c.body));
    const always = /const consented = review !== null && consentFor === review\.readAt;/;
    expect(optional.filter((c) => !always.test(readFileSync(c.file, 'utf8'))).map((c) => c.file)).toEqual([]);
  });
});

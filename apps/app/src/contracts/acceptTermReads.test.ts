/**
 * #4734 (Codex #4884 r2) — every accept path reads an offer's term at the
 * fill through one rule (`termAtFill` / the review's `useOfferTermView`),
 * never the stored `durationDays`: a due-by request's stored figure is its
 * term at creation or the last fill, so a direct read prices, quotes or
 * signs a term the fill does not bind. This test holds that across the
 * accept files, so a new read of the stored term fails here rather than in
 * review.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = resolve(__dirname, '..');

/** The files that review, quote or sign an accept of a stored or signed
 *  offer. */
const ACCEPT_FILES = [
  'contracts/useAcceptTerms.ts',
  'contracts/useBasketAcceptTerms.ts',
  'contracts/acceptReview.ts',
  'data/basketAcceptReview.ts',
  'components/OfferFlow.tsx',
];

/** The names an offer read goes by in those files. A sale's linked loan
 *  (`loan.`, `saleLoan.`, `saleReviewed.`) carries the loan's own term and
 *  is not an offer. */
const STORED_READ = /\b(o|offer|raw|selected|order)\.durationDays\b/g;

function strip(text: string): string {
  // Comments say "durationDays" freely; only code is held to the rule.
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
}

describe('accept paths read the term at the fill, never the stored term', () => {
  for (const file of ACCEPT_FILES) {
    it(file, () => {
      const code = strip(readFileSync(resolve(src, file), 'utf8'));
      const bad: string[] = [];
      for (const m of code.matchAll(STORED_READ)) {
        const at = m.index ?? 0;
        // Allowed only as the first argument of `termAtFill(`.
        const before = code.slice(Math.max(0, at - 60), at);
        const call = before.lastIndexOf('termAtFill(');
        if (call === -1 || /[,;)]/.test(before.slice(call + 'termAtFill('.length))) {
          bad.push(`${file}:${code.slice(0, at).split('\n').length}: ${m[0]}`);
        }
      }
      expect(bad).toEqual([]);
    });
  }

  it('the offer review resolves the selected offer term once, through useOfferTermView', () => {
    const code = strip(readFileSync(resolve(src, 'components/OfferFlow.tsx'), 'utf8'));
    expect(code).not.toMatch(/offerTermNow\(\s*selected\b/);
    expect(code).toMatch(/useOfferTermView\(selected\)/);
  });
});

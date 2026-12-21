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
 *  offer, and (Codex #4884 r3) the desk's market checks, row adapters and
 *  signed fill card, which place, show and quote an offer by its term. */
const ACCEPT_FILES = [
  'contracts/useAcceptTerms.ts',
  'contracts/useBasketAcceptTerms.ts',
  'contracts/acceptReview.ts',
  'data/basketAcceptReview.ts',
  'components/OfferFlow.tsx',
  'data/desk.ts',
  'components/desk/DeskHeader.tsx',
  'components/desk/RateLadder.tsx',
  'components/desk/SignedFillConfirm.tsx',
  'components/desk/OpenOrdersPanel.tsx',
];

/** The term rule's entry points: a stored read is allowed only as an
 *  argument of one of them. */
const TERM_CALL = /(termAtFill|offerTermNow|offerTermView)\(/g;

/** The names an offer read goes by in those files. A sale's linked loan
 *  (`loan.`, `saleLoan.`, `saleReviewed.`) carries the loan's own term and
 *  is not an offer. */
const STORED_READ = /\b(o|offer|raw|selected|order|row)\.durationDays\b/g;

function strip(text: string): string {
  // Comments say "durationDays" freely; only code is held to the rule.
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
}

/** Each stored read in `code` that is not inside a term-rule call. */
function storedReads(code: string, label: string): string[] {
  const bad: string[] = [];
  for (const m of code.matchAll(STORED_READ)) {
    const at = m.index ?? 0;
    // Inside a term-rule call: the nearest call opened before the read and
    // not yet closed (no `;` between, parentheses still open).
    const before = code.slice(Math.max(0, at - 160), at);
    let inside = false;
    for (const c of before.matchAll(TERM_CALL)) {
      const rest = before.slice((c.index ?? 0) + c[0].length);
      const open = (rest.match(/\(/g) ?? []).length + 1 - (rest.match(/\)/g) ?? []).length;
      if (open > 0 && !rest.includes(';')) inside = true;
    }
    if (!inside) bad.push(`${label}:${code.slice(0, at).split('\n').length}: ${m[0]}`);
  }
  return bad;
}

/** The body of `export function name(` in `code`, up to the next top-level
 *  export. */
function fnBody(code: string, name: string): string {
  const at = code.indexOf(`export function ${name}(`);
  if (at === -1) throw new Error(`${name} not found`);
  const next = code.indexOf('\nexport ', at + 1);
  return code.slice(at, next === -1 ? undefined : next);
}

describe('accept paths read the term at the fill, never the stored term', () => {
  for (const file of ACCEPT_FILES) {
    it(file, () => {
      const code = strip(readFileSync(resolve(src, file), 'utf8'));
      expect(storedReads(code, file)).toEqual([]);
    });
  }

  it('the signed row adapter and the taker refusal read the term through the rule', () => {
    const code = strip(readFileSync(resolve(src, 'lib/signedOffer.ts'), 'utf8'));
    for (const fn of ['signedRowToDeskRow', 'signedOrderTakerRefusal']) {
      expect(storedReads(fnBody(code, fn), fn)).toEqual([]);
    }
  });

  it('the desk market check reads the row term through deskRowTerm', () => {
    const code = strip(readFileSync(resolve(src, 'data/desk.ts'), 'utf8'));
    expect(fnBody(code, 'isLiveMarketRow')).toMatch(/deskRowTerm\(o, nowSec\) === durationDays/);
  });

  it('the offer review resolves the selected offer term once, through useOfferTermView', () => {
    const code = strip(readFileSync(resolve(src, 'components/OfferFlow.tsx'), 'utf8'));
    expect(code).not.toMatch(/offerTermNow\(\s*selected\b/);
    expect(code).toMatch(/useOfferTermView\(selected\)/);
  });
});

// @vitest-environment node
/**
 * #4734 — every read of an offer's term goes through one rule
 * (`termAtFill` / `offerTermNow` / `offerTermView`), never the stored
 * `durationDays`: a due-by request's stored figure is its term at creation
 * or the last fill, so a direct read prices, quotes, filters or signs a term
 * the fill does not bind.
 *
 * Codex #4884 r2-r3 held this over a list of accept and desk files, and r5
 * found a read outside the list (/marketplace). So the guard is no longer a
 * file list: `packages/lib/scripts/check-offer-term-reads.mjs` asks the
 * TypeScript checker for the type of every value whose `durationDays` is
 * read, across the whole app, and refuses any read of a possibly dated
 * offer outside the rule. The app's, alpha05's and the indexer's typecheck
 * run it too; this test keeps it in the app's own suite.
 */
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { check } from '../../../../packages/lib/scripts/check-offer-term-reads.mjs';

describe('offer term reads (#4734)', () => {
  it('reads every offer term in the app through the due-by rule', () => {
    expect(check(resolve(__dirname, '../../tsconfig.app.json'))).toEqual([]);
  }, 180_000);
});

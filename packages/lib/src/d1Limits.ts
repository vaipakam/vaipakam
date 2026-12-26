/**
 * Limits Cloudflare's SQLite (D1 and Durable Object storage) sets below
 * stock SQLite's. The test runners use Node's SQLite, which has the stock
 * limits, so a statement over one of these passes every test and fails on
 * the deployed service. `test-setup/hostedSqliteLimits.ts` therefore calls
 * `assertCompoundTerms` on every statement a test database prepares.
 */

/** The most SELECTs one compound SELECT may join with UNION, UNION ALL,
 *  INTERSECT or EXCEPT. Stock SQLite allows 500. */
export const D1_MAX_COMPOUND_TERMS = 5;

/** Comments, quoted text and names (skipped), brackets, statement ends and
 *  words. */
const TOKEN = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[();]|[A-Za-z_][A-Za-z0-9_$]*/g;

/** The most terms of any one compound SELECT in `sql` (1 when none). A
 *  SELECT in brackets is its own; each statement starts again. */
export function widestCompoundSelect(sql: string): number {
  let widest = 1;
  const terms = [1];
  for (const [token] of sql.matchAll(TOKEN)) {
    const word = token.toUpperCase();
    if (word === '(') terms.push(1);
    else if (word === ')') {
      if (terms.length > 1) terms.pop();
    } else if (word === ';') terms.splice(0, terms.length, 1);
    else if (word === 'UNION' || word === 'INTERSECT' || word === 'EXCEPT') {
      terms[terms.length - 1]! += 1;
      widest = Math.max(widest, terms[terms.length - 1]!);
    }
  }
  return widest;
}

/** Refuse, in the service's own words, a statement it would refuse. */
export function assertCompoundTerms(sql: string): void {
  if (widestCompoundSelect(sql) > D1_MAX_COMPOUND_TERMS) {
    throw new Error('too many terms in compound SELECT');
  }
}

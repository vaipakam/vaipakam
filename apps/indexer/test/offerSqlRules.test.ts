/**
 * Codex #4884 r5 — the offer-book SQL rules (`scripts/check-offer-sql.mjs`):
 * a read of `signed_offers` applies the one publication rule (#4810), and a
 * read of an offer's stored `duration_days` goes through the term rule
 * (#4734). Each refusal is shown on a fixture, and the live tree is clean.
 */
import { describe, expect, it } from 'vitest';
import { ROOTS, scanSource, scanTree } from '../scripts/check-offer-sql.mjs';

const scan = (body: string): string[] => scanSource('fixture.ts', body) as string[];

describe('offer-book SQL rules', () => {
  it('refuses a public read of signed_offers without the publication rule', () => {
    const bad = scan("db.prepare(`SELECT amount FROM signed_offers WHERE signer = ?`);");
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/without signedOfferPublicSql/);
  });

  it('accepts the read once it applies the rule, or states why it may not', () => {
    expect(scan("db.prepare(`SELECT amount FROM signed_offers s WHERE ${signedOfferPublicSql('s')}`);")).toEqual([]);
    expect(
      scan(`// signed-offer-read: the indexer's own ingest, never served.
db.prepare(\`SELECT status FROM signed_offers WHERE order_hash = ?\`);`),
    ).toEqual([]);
  });

  it('sees a join, and ignores a DELETE that only names the table', () => {
    expect(scan("db.prepare(`SELECT 1 FROM loans l JOIN signed_offers s ON s.chain_id = l.chain_id`);")).toHaveLength(1);
    expect(scan("db.prepare(`DELETE FROM signed_offers WHERE order_hash = ?`);")).toEqual([]);
  });

  it('judges each query of a statement on its own', () => {
    const read = (latest: string) =>
      `// takeable-term: lender orders only.
db.prepare(\`SELECT (SELECT MAX(x.last_event_block) FROM signed_offers x WHERE x.chain_id = ?1 ${latest}) AS latest,
  (SELECT COUNT(*) FROM signed_offers r WHERE r.chain_id = ?1 AND \${signedOfferPublicSql('r')}) AS n\`);`;
    expect(scan(read(''))).toHaveLength(1);
    // The rule named with another query's alias filters nothing here.
    expect(scan(read("AND ${signedOfferPublicSql('r')}"))).toHaveLength(1);
    expect(scan(read("AND ${signedOfferPublicSql('x')}"))).toEqual([]);
  });

  it('refuses an offer read of duration_days outside the term rule', () => {
    const bad = scan("db.prepare(`SELECT offer_id FROM offers ORDER BY ABS(duration_days - ?)`);");
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/stored duration_days/);
  });

  it('accepts the term rule, a stated stored read, and other tables', () => {
    expect(
      scan("db.prepare(`SELECT offer_id FROM offers WHERE ${storedTermAtSql('', '?')} = ? AND ${storedTakeableSql('', '?')}`);"),
    ).toEqual([]);
    expect(
      scan(`// stored-term: lender offers only, never dated.
db.prepare(\`SELECT duration_days FROM offers WHERE offer_type = 0\`);`),
    ).toEqual([]);
    expect(scan('db.prepare(`SELECT duration_days FROM loans`);')).toEqual([]);
    expect(scan('db.prepare(`SELECT max_duration_days FROM auto_lend_slot`);')).toEqual([]);
  });

  it('refuses a read placed by term that would rank an order nobody can take', () => {
    const sql = "db.prepare(`SELECT offer_id FROM offers WHERE ${storedTermAtSql('', '?')} = ?`);";
    expect(scan(sql)[0]).toMatch(/without storedTakeableSql/);
    expect(scan(`// takeable-term: which pairs to recompute, never served.\n${sql}`)).toEqual([]);
  });

  it('refuses active signed orders counted as live without the takeable rule (#4944 r3)', () => {
    const read = (extra: string) =>
      `// signed-offer-read: the maker's own notice, never served.
db.prepare(\`SELECT DISTINCT signer FROM signed_offers WHERE status = 'active' ${extra}\`);`;
    expect(scan(read(''))[0]).toMatch(/without signedTakeableSql/);
    expect(scan(read("AND ${signedTakeableSql('', '?')}"))).toEqual([]);
    expect(scan(`// takeable-term: every order the event ends.\n${read('')}`)).toEqual([]);
    // A status read says nothing about what can fill.
    expect(scan("// signed-offer-read: ingest.\ndb.prepare(`SELECT status FROM signed_offers WHERE order_hash = ?`);")).toEqual([]);
  });

  it('refuses a signed-order read that compares the deadline itself (#4944 r6)', () => {
    const read = (where: string) =>
      `// signed-offer-read: the maker's own orders.\ndb.prepare(\`SELECT order_hash FROM signed_offers WHERE chain_id = ? AND ${where}\`);`;
    for (const own of ['(deadline = 0 OR deadline > ?)', 's.deadline >= ?', 'deadline <= ?']) {
      expect(scan(read(own)).join()).toMatch(/deadline/);
    }
    expect(scan(read("${signedUnexpiredSql('', '?')}"))).toEqual([]);
  });

  it('covers the indexer, the agent and the keeper, its host included', () => {
    expect(ROOTS.map((r) => r.split('/').slice(-2).join('/'))).toEqual(['indexer/src', 'agent/src', 'keeper/src', 'keeper/host']);
  });

  it('holds on every one of them', () => {
    expect(scanTree()).toEqual([]);
  });
});

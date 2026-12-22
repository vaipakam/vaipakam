/**
 * Codex #4884 r5 — the offer-book SQL rules (`scripts/check-offer-sql.mjs`):
 * a read of `signed_offers` applies the one publication rule (#4810), and a
 * read of an offer's stored `duration_days` goes through the term rule
 * (#4734). Each refusal is shown on a fixture, and the live tree is clean.
 */
import { describe, expect, it } from 'vitest';
import { scanSource, scanTree } from '../scripts/check-offer-sql.mjs';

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

  it('holds on the live indexer and agent', () => {
    expect(scanTree()).toEqual([]);
  });
});

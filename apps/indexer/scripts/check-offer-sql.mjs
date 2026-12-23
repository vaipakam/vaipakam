#!/usr/bin/env node
/**
 * Codex #4884 r5 — three rules every SQL statement that reads the offer books
 * keeps, checked over the source of every service that reads them from D1: the
 * indexer, the agent and the keeper (its passes and its always-on host).
 *
 * 1. Publication (#4810). A signed order may be held for a named wallet or a
 *    list until a stated time. Until anyone may take it, no public read may
 *    show it: anyone can call any route for any address. So a statement that
 *    reads `signed_offers` applies the one publication rule,
 *    `signedOfferPublicSql` (`src/signedOfferPublic.ts`), in EACH query of the
 *    statement that reads the table, or says why it may
 *    read held orders in a `signed-offer-read: <reason>` comment (the
 *    indexer's own ingest, the signer's own authenticated route, a figure
 *    that applies the hold in code).
 *
 * 2. Term (#4734). A dated borrower request's stored `duration_days` is not
 *    its term. A statement that reads `duration_days` from `offers` or
 *    `signed_offers` reads it through `storedTermAtSql` / `signedTermAtSql`
 *    (`@vaipakam/lib/offerTermSql`), or says why the stored figure is the one meant
 *    in a `stored-term: <reason>` comment (lender offers only, a figure
 *    returned with its date for the reader to resolve).
 *
 * 3. Takeable term. A dated request can stop being takeable while it is still
 *    active: its term falls to its interest schedule's interval. A statement
 *    that ranks or counts offers by their term now, or that reads the ACTIVE
 *    signed orders as ones that can still fill (`status = 'active'`), also
 *    applies `storedTakeableSql` / `signedTakeableSql`, or says why it does
 *    not in a `takeable-term: <reason>` comment. The signed rule also leaves
 *    out an order in an older release's shape, which has no figure to compare.
 *
 * 4. End (#4944 r6). A signed order's signature deadline is still valid during
 *    its own second, and its expiry is not. A statement that reads
 *    `signed_offers` compares neither by hand: it applies `signedUnexpiredSql`
 *    (`@vaipakam/lib/offerTermSql`).
 *
 * A statement is an outermost string or template literal; a marker counts in
 * the literal itself (an SQL `--` comment) or in the six lines above it.
 * `SELECT *` is outside rule 2's sight; the row types those reads return are
 * held by `packages/lib/scripts/check-offer-term-reads.mjs` (`duration_days`
 * beside `due_by`).
 *
 * Usage: node scripts/check-offer-sql.mjs  (exit 1 naming each statement)
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const HERE = dirname(fileURLToPath(import.meta.url));
/** The D1 readers whose statements are checked. */
export const ROOTS = [resolve(HERE, '../src'), resolve(HERE, '../../agent/src'), resolve(HERE, '../../keeper/src'), resolve(HERE, '../../keeper/host')];

const READS_SIGNED = /\b(?:FROM|JOIN)\s+signed_offers\b/i;
const READS_BOOK = /\b(?:FROM|JOIN)\s+(?:offers|signed_offers)\b/i;
const STORED_TERM = /(?<![a-z_])duration_days\b/;
const ACTIVE = /\bstatus\s*=\s*'active'/i;
const TAKEABLE_RULE = /\b(?:storedTakeableSql|signedTakeableSql)\(/;
export const TAKEABLE_MARKER = /takeable-term:\s*\S/;
const RAW_DEADLINE = /\bdeadline\s*(?:=|<|>)/i;
const TERM_RULE = /\b(?:storedTermAtSql|signedTermAtSql)\(/;
export const PUBLIC_MARKER = /signed-offer-read:\s*\S/;
export const TERM_MARKER = /stored-term:\s*\S/;

/** Words that can follow the table name and are not its alias. */
const NOT_ALIAS = new Set(['WHERE', 'ON', 'JOIN', 'LEFT', 'INNER', 'CROSS', 'ORDER', 'GROUP', 'LIMIT', 'UNION', 'INDEXED', 'NOT', 'SET', 'AND']);

/**
 * The reads of `signed_offers` in one statement that do not apply the
 * publication rule THEMSELVES. A statement can hold several (a subquery for a
 * count beside one for a latest block), and the rule on one filters nothing
 * in another, so each read is judged in its own query: the innermost
 * parentheses around it, and the rule named with that read's own alias.
 */
export function readsWithoutPublicRule(sql) {
  const out = [];
  for (const m of sql.matchAll(/\b(?:FROM|JOIN)\s+signed_offers\b(?:\s+(?:AS\s+)?([A-Za-z_]\w*))?/gi)) {
    const alias = m[1] && !NOT_ALIAS.has(m[1].toUpperCase()) ? m[1] : '';
    let depth = 0;
    let start = m.index;
    for (; start > 0; start--) {
      const c = sql[start - 1];
      if (c === ')') depth++;
      else if (c === '(' && depth-- === 0) break;
    }
    depth = 0;
    let end = m.index;
    for (; end < sql.length; end++) {
      if (sql[end] === '(') depth++;
      else if (sql[end] === ')' && depth-- === 0) break;
    }
    if (!sql.slice(start, end).includes(`signedOfferPublicSql('${alias}')`)) out.push(m[0].replace(/\s+/g, ' '));
  }
  return out;
}

/** Every statement in `text` (file `name`) that breaks a rule. */
export function scanSource(name, text) {
  const sf = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const lines = text.split('\n');
  const bad = [];
  const visit = (node, inLiteral) => {
    const literal = ts.isTemplateExpression(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isStringLiteral(node);
    if (literal && !inLiteral) {
      const sql = node.getText(sf);
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line;
      const near = [sql, ...lines.slice(Math.max(0, line - 6), line + 1)].join('\n');
      const at = `${name}:${line + 1}`;
      // A DELETE names the table it writes, which reads nothing.
      const reads = sql.replace(/\bDELETE\s+FROM\s+signed_offers\b/gi, '');
      const open = PUBLIC_MARKER.test(near) ? [] : readsWithoutPublicRule(reads);
      if (open.length > 0) {
        bad.push(`${at}: reads signed_offers without signedOfferPublicSql (a held order would show before it opens)`);
      }
      if (READS_BOOK.test(sql) && STORED_TERM.test(sql) && !TERM_RULE.test(sql) && !TERM_MARKER.test(near)) {
        bad.push(`${at}: reads an offer's stored duration_days outside storedTermAtSql / signedTermAtSql`);
      }
      if (READS_BOOK.test(sql) && TERM_RULE.test(sql) && !TAKEABLE_RULE.test(sql) && !TAKEABLE_MARKER.test(near)) {
        bad.push(`${at}: places offers by their term now without storedTakeableSql / signedTakeableSql (a request nobody can take would rank)`);
      }
      if (READS_SIGNED.test(reads) && ACTIVE.test(sql) && !TERM_RULE.test(sql) && !TAKEABLE_RULE.test(sql) && !TAKEABLE_MARKER.test(near)) {
        bad.push(`${at}: reads active signed_offers as live without signedTakeableSql (an order nobody can take would count)`);
      }
      if (READS_SIGNED.test(reads) && RAW_DEADLINE.test(sql)) {
        bad.push(`${at}: compares a signed order's deadline by hand instead of with signedUnexpiredSql`);
      }
    }
    ts.forEachChild(node, (c) => visit(c, inLiteral || literal));
  };
  visit(sf, false);
  return bad;
}

function sources(dir) {
  const out = [];
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) out.push(...sources(p));
    else if (/\.ts$/.test(e) && !/\.test\.ts$|\.d\.ts$/.test(e)) out.push(p);
  }
  return out;
}

/** Every breach in the tree. */
export function scanTree(roots = ROOTS) {
  return roots.flatMap((r) => sources(r).map((f) => scanSource(relative(process.cwd(), f), readFileSync(f, 'utf8')))).flat();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const bad = scanTree();
  if (bad.length) {
    console.error(`check-offer-sql: ${bad.length} statement(s) break the offer-book rules:`);
    for (const b of bad) console.error(`  ${b}`);
    console.error('Apply the shared rule, or say why not in a `signed-offer-read:` / `stored-term:` / `takeable-term:` comment.');
    process.exit(1);
  }
  console.log('check-offer-sql: every offer-book read applies the publication, term and end rules');
}

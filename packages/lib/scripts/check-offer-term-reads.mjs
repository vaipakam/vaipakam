#!/usr/bin/env node
/**
 * #4734 (Codex #4884 r5) — every read of an offer's stored `durationDays`
 * goes through the term rule in `@vaipakam/lib/dueBy`.
 *
 * A dated borrower request ("Due by") keeps in `durationDays` only the term
 * as of creation or its latest fill; the term a fill binds is the whole days
 * left to its date. So a surface that shows, filters, groups, prices or
 * signs an offer by its term reads it through `termAtFill`, `offerTermNow`
 * or `offerTermView`, never the stored figure.
 *
 * The check is by TYPE, not by variable name or file list: it asks the
 * TypeScript checker for the type of every value whose `durationDays` is
 * read, and a value whose type also carries `dueBy` is an offer that may be
 * dated. Such a read must be an argument of one of the rule's entry points,
 * a write, a copy into an object that carries the date too, a read of a
 * field whose declaration says `term-at-fill:` (it already holds the
 * resolved term, as an acceptance's signed terms do), or carry a
 * `stored-term:` comment on its line saying why the stored figure is the
 * one meant. A shape the app builds only undated types its date as the
 * literal zero (`dueBy: 0n`), and its stored term is its term. A second rule keeps the first honest: a type
 * that describes an offer (it carries `offerType` and `durationDays`) must
 * carry `dueBy` too, or the rule above could never see it.
 *
 * Usage: node check-offer-term-reads.mjs <tsconfig> [<tsconfig> ...]
 * Exit 1 with each offending read named by file and line.
 */
import { createRequire } from 'node:module';
import { dirname, relative, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const ts = require('typescript');

/** The offer's stored-term field, its date and its side, in the two
 *  spellings an offer travels in: the app's and the wire's camelCase, and a
 *  database row's snake_case (the indexer's `offers` / `signed_offers`). */
export const FIELDS = [
  { term: 'durationDays', date: 'dueBy', side: 'offerType' },
  { term: 'duration_days', date: 'due_by', side: 'offer_type' },
];

/** The term rule's entry points. A stored read inside a call to one of
 *  these is the rule reading it. */
export const TERM_RULE = new Set(['termAtFill', 'offerTermNow', 'offerTermView']);

/** The marker that names a deliberate read of the stored figure. */
export const MARKER = /stored-term:\s*\S/;

/** The marker on a `durationDays` FIELD DECLARATION that holds the term
 *  already resolved at the fill (an acceptance's signed terms, a review
 *  that resolved it through the rule): reads of that field are the term. */
export const RESOLVED = /term-at-fill:\s*\S/;

/** Whether `decl` (a property declaration) says it holds the resolved term,
 *  in a comment on its own line or in the comment block right above it. */
function declaresResolved(decl) {
  const sf = decl.getSourceFile();
  const ranges = ts.getLeadingCommentRanges(sf.text, decl.getFullStart()) ?? [];
  if (ranges.some((r) => RESOLVED.test(sf.text.slice(r.pos, r.end)))) return true;
  const { line } = sf.getLineAndCharacterOfPosition(decl.getStart(sf));
  return RESOLVED.test(sf.text.split('\n')[line] ?? '');
}

/** Whether the `durationDays` field `node` reads is declared resolved. */
function readsResolved(checker, nameNode) {
  const sym = checker.getSymbolAtLocation(nameNode);
  const decls = sym?.declarations ?? [];
  return decls.length > 0 && decls.every(declaresResolved);
}

function hasProp(checker, type, name) {
  const t = checker.getNonNullableType(type);
  const parts = t.isUnion() ? t.types : [t];
  return parts.some((p) => checker.getPropertyOfType(checker.getApparentType(p), name) !== undefined);
}

/** Whether a value of `type` may be a dated offer: it carries `dueBy`, and
 *  that field is not typed as the literal zero. A shape the app builds only
 *  undated (its own new offer, for instance) says so in its type with
 *  `dueBy: 0n` (or `0`), and its stored term is its term. */
function mayBeDated(checker, type, date = 'dueBy') {
  const t = checker.getNonNullableType(type);
  const parts = t.isUnion() ? t.types : [t];
  return parts.some((p) => {
    const prop = checker.getPropertyOfType(checker.getApparentType(p), date);
    if (!prop) return false;
    const pt = checker.getNonNullableType(checker.getTypeOfSymbol(prop));
    const lits = pt.isUnion() ? pt.types : [pt];
    return !lits.every((l) => l.isLiteral() && String(l.value?.base10Value ?? l.value) === '0');
  });
}

/** A read copied unchanged into an object that carries `dueBy` too: the
 *  stored figure travels WITH its date (to the chain, the wire or another
 *  shape the rule reads later), so nothing is concluded from it here. */
function forwardedWithDate(checker, node, date = 'dueBy') {
  // Through a plain conversion of the figure (String, Number, BigInt).
  while (ts.isParenthesizedExpression(node.parent) || ts.isAsExpression(node.parent) ||
      (ts.isCallExpression(node.parent) && ts.isIdentifier(node.parent.expression) &&
        ['String', 'Number', 'BigInt'].includes(node.parent.expression.text))) node = node.parent;
  const p = node.parent;
  if (!ts.isPropertyAssignment(p) || p.initializer !== node) return false;
  const lit = p.parent;
  if (!ts.isObjectLiteralExpression(lit)) return false;
  const ctx = checker.getContextualType(lit) ?? checker.getTypeAtLocation(lit);
  return hasProp(checker, ctx, 'dueBy') || hasProp(checker, ctx, date) ||
    lit.properties.some((q) => q.name && ts.isIdentifier(q.name) && (q.name.text === 'dueBy' || q.name.text === date));
}

function insideTermRule(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee) ? callee.text
        : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
      if (name && TERM_RULE.has(name)) return true;
    }
    if (ts.isFunctionLike(n) || ts.isSourceFile(n)) return false;
  }
  return false;
}

function isWrite(node) {
  const p = node.parent;
  return ts.isBinaryExpression(p) && p.left === node &&
    p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    p.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
}

function marked(sf, node) {
  // A declaration may carry the marker in its own comment block.
  const ranges = ts.getLeadingCommentRanges(sf.text, node.getFullStart()) ?? [];
  if (ranges.some((r) => MARKER.test(sf.text.slice(r.pos, r.end)))) return true;
  const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  const lines = sf.text.split('\n');
  // The marker on the read's own line or the line above it.
  return MARKER.test(lines[line] ?? '') || MARKER.test(lines[line - 1] ?? '');
}

/** Every offending read and offer shape in the program built from `tsconfig`. */
export function check(tsconfig) {
  const parsed = ts.getParsedCommandLineOfConfigFile(resolve(tsconfig), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, '\n')); },
  });
  const program = ts.createProgram({ rootNames: parsed.fileNames, options: { ...parsed.options, noEmit: true } });
  const checker = program.getTypeChecker();
  const root = dirname(resolve(tsconfig));
  const bad = [];
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || sf.fileName.includes('/node_modules/')) continue;
    if (!sf.fileName.startsWith(root + '/')) continue;
    if (/\.test\.tsx?$|\/test\/|\/e2e\//.test(sf.fileName)) continue;
    const where = (node) => `${relative(process.cwd(), sf.fileName)}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`;
    const visit = (node) => {
      for (const f of FIELDS) {
        // `x.durationDays` and `x['durationDays']` on a value that may be dated.
        let receiver = null;
        if (ts.isPropertyAccessExpression(node) && node.name.text === f.term) receiver = node.expression;
        if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) &&
            node.argumentExpression.text === f.term) receiver = node.expression;
        if (receiver && mayBeDated(checker, checker.getTypeAtLocation(receiver), f.date) &&
            !insideTermRule(node) && !isWrite(node) && !forwardedWithDate(checker, node, f.date) &&
            !(ts.isPropertyAccessExpression(node) && readsResolved(checker, node.name)) && !marked(sf, node)) {
          bad.push(`${where(node)}: ${node.getText(sf)} reads a possibly dated offer's stored term`);
        }
        // `const { durationDays } = offer` on a value that may be dated.
        if (ts.isObjectBindingPattern(node)) {
          const el = node.elements.find((e) => (e.propertyName ?? e.name).getText(sf) === f.term);
          if (el && mayBeDated(checker, checker.getTypeAtLocation(node), f.date) && !marked(sf, el)) {
            bad.push(`${where(el)}: destructures a possibly dated offer's stored term`);
          }
        }
        // An offer shape that cannot say whether it is dated.
        if ((ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) && node.members) {
          const named = (n) => node.members.find((m) => m.name && (ts.isIdentifier(m.name) || ts.isStringLiteral(m.name)) && m.name.text === n);
          const dd = named(f.term);
          if (named(f.side) && dd && !named(f.date) && !declaresResolved(dd) && !marked(sf, node)) {
            bad.push(`${where(node)}: an offer shape with ${f.term} but no ${f.date}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return bad;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const configs = process.argv.slice(2);
  if (configs.length === 0) {
    console.error('usage: check-offer-term-reads.mjs <tsconfig> [...]');
    process.exit(2);
  }
  const bad = configs.flatMap(check);
  if (bad.length) {
    console.error(`check-offer-term-reads: ${bad.length} stored-term read(s) outside the term rule (#4734):`);
    for (const b of bad) console.error(`  ${b}`);
    console.error('Read the term through termAtFill / offerTermNow / offerTermView (@vaipakam/lib/dueBy),\n' +
      'or, where the stored figure is the one meant, say why in a `stored-term:` comment on the line.');
    process.exit(1);
  }
  console.log(`check-offer-term-reads: every offer term read goes through the rule (${configs.join(', ')})`);
}

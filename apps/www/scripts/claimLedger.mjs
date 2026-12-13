/**
 * The site's claim ledger (#3886, ProjectKitDesign section 13 and test 10).
 * Every claim a page makes about a feature carries a marker naming its row in
 * `src/content/claims.json`, which is one file for every language. A marked
 * claim whose row is not true fails the build, and so does a marker that
 * names no row. A row no page marks yet is reported, not refused: the rows
 * are written before the pages that will make the claims.
 *
 * Markers: `<!-- claim:ID -->` in a content page, `data-claim="ID"` in a
 * component. A component's markers are read with the TypeScript parser, so
 * every way of writing the attribute (`data-claim={"ID"}`, spaces around the
 * `=`) is the same marker. Any mention of a marker the check cannot read as a
 * fixed id (a value computed at run time, a malformed comment) is refused,
 * never passed over: an unread marker would let a claim through unchecked.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const STATES = new Set(['true', 'waiting']);
const ID = /^[a-z0-9-]+$/;
const MD_MARKER = /<!--\s*claim:([^\s>]*)\s*-->|data-claim\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
/** Every mention of a marker, read or not, so none can be skipped. */
const MENTION = /data-claim|<!--\s*claim:/g;

/** The ledger's own problems: a malformed or repeated row. */
export function ledgerProblems(ledger) {
  const out = [];
  const seen = new Set();
  if (!Array.isArray(ledger?.claims)) return ['the ledger has no "claims" list'];
  for (const [i, row] of ledger.claims.entries()) {
    const name = row?.id ? `row "${row.id}"` : `row ${i + 1}`;
    if (typeof row?.id !== 'string' || !/^[a-z0-9-]+$/.test(row.id)) out.push(`${name}: id must be lower-case words joined by "-"`);
    else if (seen.has(row.id)) out.push(`${name}: the id is used twice`);
    else seen.add(row.id);
    if (typeof row?.feature !== 'string' || !row.feature.trim()) out.push(`${name}: no feature named`);
    if (!STATES.has(row?.state)) out.push(`${name}: state must be "true" or "waiting"`);
    if (!Array.isArray(row?.cards) || row.cards.some((c) => !/^#\d+$/.test(c))) out.push(`${name}: cards must be a list of "#N"`);
    if (row?.switch !== null && typeof row?.switch !== 'string') out.push(`${name}: switch must be a setting name or null`);
    if (row?.state === 'waiting' && !row.cards?.length && !row.switch) out.push(`${name}: a waiting row names the card or switch it waits on`);
  }
  return out;
}

/** Line number (1-based) of a character offset. */
const lineAt = (text, at) => text.slice(0, at).split('\n').length;

/** A component's data-claim attributes, read with the TypeScript parser. */
function tsxMarkers(text, path) {
  const ts = require('typescript');
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'data-claim') {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      const init = node.initializer;
      const lit = !init ? null : ts.isStringLiteral(init) ? init : ts.isJsxExpression(init) && init.expression && ts.isStringLiteralLike(init.expression) ? init.expression : null;
      out.push(lit ? { id: lit.text, line } : { id: null, line });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/**
 * The markers in one file, with their line numbers. A marker whose id cannot
 * be read as a fixed, well-formed id comes back with `id: null`, and so does
 * any other mention of a marker in the file, so the caller can refuse it.
 */
export function markersIn(text, path = 'page.md') {
  const found = path.endsWith('.tsx')
    ? tsxMarkers(text, path)
    : [...text.matchAll(MD_MARKER)].map((m) => ({ id: m[1] ?? m[2] ?? m[3], line: lineAt(text, m.index), at: m.index, end: m.index + m[0].length }));
  const markers = found.map(({ id, line }) => ({ id: id !== null && ID.test(id) ? id : null, line }));
  // Every mention must belong to a marker read above; any other is refused.
  const readLines = new Map();
  for (const f of found) readLines.set(f.line, (readLines.get(f.line) ?? 0) + 1);
  const mentionLines = new Map();
  for (const m of text.matchAll(MENTION)) {
    if (!path.endsWith('.tsx') && found.some((f) => m.index >= f.at && m.index < f.end)) continue;
    const line = lineAt(text, m.index);
    mentionLines.set(line, (mentionLines.get(line) ?? 0) + 1);
  }
  for (const [line, n] of mentionLines) {
    const extra = path.endsWith('.tsx') ? n - (readLines.get(line) ?? 0) : n;
    for (let i = 0; i < extra; i++) markers.push({ id: null, line });
  }
  return markers.sort((a, b) => a.line - b.line);
}

/**
 * Checks the markers of the given files against the ledger. `files` is a
 * list of { path, text }.
 */
export function checkClaims(ledger, files) {
  const problems = ledgerProblems(ledger);
  const rows = new Map((ledger.claims ?? []).map((r) => [r.id, r]));
  const used = new Set();
  for (const f of files) {
    for (const m of markersIn(f.text, f.path)) {
      if (m.id === null) {
        problems.push(`${f.path}:${m.line}: a claim marker the check cannot read as a fixed id (write data-claim="ID" or <!-- claim:ID -->)`);
        continue;
      }
      const row = rows.get(m.id);
      used.add(m.id);
      if (!row) problems.push(`${f.path}:${m.line}: claim "${m.id}" has no row in the ledger`);
      else if (row.state !== 'true')
        problems.push(`${f.path}:${m.line}: claim "${m.id}" is ${row.state} (${[...(row.cards ?? []), row.switch].filter(Boolean).join(', ')}): the page cannot make it yet`);
    }
  }
  const unused = [...rows.keys()].filter((id) => !used.has(id));
  return { problems, unused };
}

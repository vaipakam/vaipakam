/**
 * The site's claim ledger (#3886, ProjectKitDesign section 13 and test 10).
 * Every claim a page makes about a feature carries a marker naming its row in
 * `src/content/claims.json`, which is one file for every language. A marked
 * claim whose row is not true fails the build, and so does a marker that
 * names no row. A row no page marks yet is reported, not refused: the rows
 * are written before the pages that will make the claims.
 *
 * Markers: `<!-- claim:ID -->` in a content page, `data-claim="ID"` in a
 * component.
 */

export const STATES = new Set(['true', 'waiting']);
const MARKER = /<!--\s*claim:([a-z0-9-]+)\s*-->|data-claim=["']([a-z0-9-]+)["']/g;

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

/** The markers in one file, with their line numbers. */
export function markersIn(text) {
  const out = [];
  text.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(MARKER)) out.push({ id: m[1] ?? m[2], line: i + 1 });
  });
  return out;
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
    for (const m of markersIn(f.text)) {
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

/**
 * The canonical specification's parser (#3948, CanonicalSpecDesign §3, §4).
 *
 * It reads the blocks of `docs/CanonicalSpec/` (and of a draft) into plain
 * data: statements, lifecycle models, record entries, parameters, mistakes and
 * the glossary. It FAILS CLOSED: anything under a statement or model heading
 * that it cannot read is returned as a parse error with its file and line, and
 * never skipped, because a skipped statement would owe no tests and nobody
 * would see it missing (§4 item 13).
 *
 * The grammar is written out in `packages/canonical-spec/README.md`.
 */

export const KINDS = ['rule', 'refusal', 'fund movement', 'authority', 'setting', 'never', 'always possible'];

/** Parts every statement carries, and parts each kind adds (§3.1). */
export const REQUIRED_PARTS = {
  common: ['Tests owed'],
  rule: [],
  refusal: ['Refused as'],
  'fund movement': ['From', 'To', 'Comes to rest in', 'Amount', 'Rounding'],
  authority: ['Held by', 'Changed by'],
  setting: ['Parameter'],
  never: ['Against', 'Watch'],
  'always possible': ['From', 'By', 'Except under'],
};
/** Optional parts, by the kinds that may carry them (`*` for any kind). */
export const OPTIONAL_PARTS_BY_KIND = { 'For the mistake': '*', 'Refused for': 'refusal', 'Holds through': 'always possible' };
export const OPTIONAL_PARTS = Object.keys(OPTIONAL_PARTS_BY_KIND);
export const KNOWN_PARTS = new Set([
  ...REQUIRED_PARTS.common,
  ...Object.values(REQUIRED_PARTS).flat(),
  ...OPTIONAL_PARTS,
]);

export const ID_RE = /\b([A-Z]{3})-(\d{3})\b/g;
export const MISTAKE_ID_RE = /\b([A-Z]{3})-M(\d{2,3})\b/g;
export const THREAT_ID_RE = /\b([A-Z]{3})-T(\d{2,3})\b/g;
export const PARAM_ID_RE = /\bPRM-(\d{3})\b/g;
/** The owed form of a reference to a domain not yet drafted: "(DPL owed: where the treasury is)". */
export const OWED_RE = /\(([A-Z]{3}) owed: ([^)]+)\)/g;

const STATEMENT_HEADING = /^### ([A-Z]{3})-(\d{3}) · ([a-z ]+?)( · held)?$/;
/** A heading that LOOKS like a statement's: an id at its start. Anything so shaped must parse. */
const STATEMENT_SHAPED = /^### [A-Z]{2,4}-\d+\b/;
const MISTAKE_HEADING = /^### ([A-Z]{3})-M(\d{2,3}) · (.+)$/;
const MODEL_HEADING = /^### Model: (.+)$/;
const PART_LINE = /^- \*\*([A-Za-z ]+):\*\*\s*(.*)$/;
const LEAD_LINE = /^\*\*(Who|When):\*\*\s*(.*)$/;

/** Split a file into lines with 1-based numbers. */
const linesOf = (text) => text.split('\n').map((t, i) => ({ t, n: i + 1 }));

/** A Markdown table starting at `i` (header, separator, rows). Returns {header, rows, end}. */
/** A table cell, empty when the row is short (the short row itself is a parse error). */
const cell = (r, i) => r.cells[i] ?? '';

export function readTable(lines, i) {
  const cells = (t) => t.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
  const header = cells(lines[i].t);
  if (!lines[i + 1] || !/^\|\s*:?-{3,}/.test(lines[i + 1].t.trim())) return null;
  const rows = [];
  let j = i + 2;
  for (; j < lines.length && lines[j].t.trim().startsWith('|'); j++) rows.push({ cells: cells(lines[j].t), line: lines[j].n });
  return { header, rows, end: j };
}

/**
 * Parse one statement block, from its heading to the next heading. Returns
 * {statement, errors}. The block's shape (§3.1):
 *
 *   ### VLT-014 · refusal          (optionally " · held")
 *   **Who:** …                     (one line, may continue)
 *   **When:** …
 *   <body: one or more lines>
 *   - **Part:** …                  (continuation lines indented by two spaces)
 */
function parseStatement(file, lines, start, end) {
  const errors = [];
  const h = STATEMENT_HEADING.exec(lines[start].t);
  const err = (line, message) => errors.push({ file, line, message });
  if (!h || !KINDS.includes(h[3])) {
    err(lines[start].n, `a heading shaped like a statement's that is not one: "${lines[start].t}" (kinds: ${KINDS.join(', ')})`);
    return { errors };
  }
  const s = { id: `${h[1]}-${h[2]}`, code: h[1], number: Number(h[2]), kind: h[3], held: !!h[4], file, line: lines[start].n, who: null, when: null, body: [], parts: {}, partLines: {}, lines: [] };
  let phase = 'lead'; // lead → body → parts
  let lastField = null; // where a continuation line goes
  for (let i = start + 1; i < end; i++) {
    const { t, n } = lines[i];
    s.lines.push({ t, n });
    if (!t.trim()) {
      lastField = phase === 'parts' ? lastField : null;
      continue;
    }
    if (/^```/.test(t.trim())) {
      err(n, `${s.id}: a code block in a statement; a statement names no code`);
      continue;
    }
    const lead = LEAD_LINE.exec(t);
    if (lead) {
      if (phase !== 'lead') err(n, `${s.id}: **${lead[1]}:** after the body; Who and When come first`);
      const key = lead[1].toLowerCase();
      if (s[key] != null) err(n, `${s.id}: **${lead[1]}:** given twice`);
      s[key] = lead[2];
      lastField = key;
      continue;
    }
    const part = PART_LINE.exec(t);
    if (part) {
      phase = 'parts';
      const name = part[1];
      if (!KNOWN_PARTS.has(name)) err(n, `${s.id}: unknown part "${name}" (known: ${[...KNOWN_PARTS].join(', ')})`);
      else if (OPTIONAL_PARTS_BY_KIND[name] && OPTIONAL_PARTS_BY_KIND[name] !== '*' && OPTIONAL_PARTS_BY_KIND[name] !== s.kind) err(n, `${s.id}: **${name}:** belongs on a ${OPTIONAL_PARTS_BY_KIND[name]}, not a ${s.kind}`);
      if (s.parts[name] != null) err(n, `${s.id}: part "${name}" given twice`);
      s.parts[name] = part[2];
      s.partLines[name] = n;
      lastField = `part:${name}`;
      continue;
    }
    if (phase === 'parts') {
      // Only an indented continuation of the part above may follow a part.
      if (/^ {2,}\S/.test(t) && lastField?.startsWith('part:')) {
        const name = lastField.slice(5);
        s.parts[name] = `${s.parts[name]} ${t.trim()}`;
        continue;
      }
      err(n, `${s.id}: cannot read this line as a part of the statement (a part is "- **Name:** text", continued by lines indented two spaces): "${t}"`);
      continue;
    }
    if (phase === 'lead' && lastField && (lastField === 'who' || lastField === 'when') && !/^[-*|#>]/.test(t)) {
      // A line straight after Who/When with no blank line continues it.
      s[lastField] = `${s[lastField]} ${t.trim()}`;
      continue;
    }
    if (/^[-*] |^\d+\. |^\||^>/.test(t)) {
      err(n, `${s.id}: a list, table or quote in the body; the body is plain sentences, and parts are "- **Name:** text"`);
      continue;
    }
    phase = 'body';
    lastField = null;
    s.body.push({ t, n });
  }
  return { statement: s, errors };
}

/** Parse a `### Model: <thing>` block (§3.3). */
function parseModel(file, lines, start, end) {
  const errors = [];
  const name = MODEL_HEADING.exec(lines[start].t)[1].trim();
  const m = { name, file, line: lines[start].n, states: [], start: null, ends: [], steps: [], refusals: [], dimensions: [], accounts: [], texts: [] };
  const err = (line, message) => errors.push({ file, line, message: `model "${name}": ${message}` });
  let section = null;
  for (let i = start + 1; i < end; i++) {
    const { t, n } = lines[i];
    if (!t.trim()) continue;
    const sec = /^\*\*(States|Steps|Refusals out of state|Dimensions|Accounts):\*\*\s*$/.exec(t);
    if (sec) {
      section = sec[1];
      continue;
    }
    if (section === 'States' || section === 'Accounts') {
      const item = /^- (.+)$/.exec(t);
      if (!item) {
        err(n, `cannot read "${t}" under ${section} (a list item "- …")`);
        continue;
      }
      m.texts.push({ line: n, text: item[1] });
      if (section === 'Accounts') m.accounts.push(item[1].trim());
      else {
        const st = /^([^:(]+?)(?: \((start|end)\))?:\s*(.+)$/.exec(item[1]);
        if (!st) {
          err(n, `cannot read the state "${item[1]}" (write "Name: definition", with "(start)" or "(end)" after the name where it applies)`);
          continue;
        }
        const state = st[1].trim();
        // Two states sharing a name would merge in the route check.
        if (m.states.includes(state)) err(n, `the state "${state}" is defined twice`);
        m.states.push(state);
        if (st[2] === 'start') {
          if (m.start) err(n, `two start states, ${m.start} and ${state}`);
          m.start = state;
        }
        if (st[2] === 'end') m.ends.push(state);
      }
      continue;
    }
    if (section === 'Steps' || section === 'Refusals out of state' || section === 'Dimensions') {
      if (!t.trim().startsWith('|')) {
        err(n, `cannot read "${t}" under ${section} (a table)`);
        continue;
      }
      const table = readTable(lines, i);
      if (!table) {
        err(n, `the ${section} table has no header separator`);
        continue;
      }
      const want = { Steps: ['From', 'Step', 'Who', 'Guarded by', 'To'], 'Refusals out of state': ['Step', 'Refused by'], Dimensions: ['Dimension', 'Values', 'Named by'] }[section];
      if (want.join('|') !== table.header.join('|')) err(n, `the ${section} table's columns must be ${want.join(' | ')}`);
      for (const r of table.rows) {
        const row = Object.fromEntries(want.map((k, j) => [k, cell(r, j)]));
        // Every cell of a model row says something: a step names its party
        // ("nobody" for a step no one takes), its guard and both states.
        for (const k of want) if (!row[k].trim()) err(r.line, `the ${section} row's ${k} cell is empty`);
        row.line = r.line;
        // Every cell is text the figure, parameter and reference checks read,
        // citation cells included: a citation cell may carry a short prose
        // reason beside its ids, and a condition written there must not escape.
        const prose = want.map((k) => row[k]).join(' ');
        m.texts.push({ line: r.line, text: prose });
        if (section === 'Steps') m.steps.push(row);
        else if (section === 'Refusals out of state') m.refusals.push(row);
        else m.dimensions.push(row);
      }
      i = table.end - 1;
      continue;
    }
    err(n, `cannot read "${t}" (a model has **States:**, **Steps:**, **Refusals out of state:**, **Dimensions:** and **Accounts:**)`);
  }
  if (!m.start) err(m.line, 'no state is marked (start)');
  if (!m.ends.length) err(m.line, 'no state is marked (end)');
  return { model: m, errors };
}

/** Parse a mistake block (§8.2): `### VLT-M04 · title`, then `**Field:** …` lines. */
function parseMistake(file, lines, start, end) {
  const h = MISTAKE_HEADING.exec(lines[start].t);
  const fields = {};
  let last = null;
  for (let i = start + 1; i < end; i++) {
    const f = /^\*\*([A-Za-z ]+):\*\*\s*(.*)$/.exec(lines[i].t);
    if (f) {
      fields[f[1]] = f[2];
      last = f[1];
    } else if (last && lines[i].t.trim()) fields[last] += ` ${lines[i].t.trim()}`;
  }
  return { mistake: { id: `${h[1]}-M${h[2]}`, code: h[1], title: h[3], file, line: lines[start].n, fields } };
}

/**
 * Parse one Markdown file. Returns everything found in it and every parse
 * error. A heading shaped like a statement's that is not one is an error;
 * a block of a recognised kind that does not read is an error.
 */
export function parseFile(file, text) {
  const lines = linesOf(text);
  const out = { file, lines, statements: [], models: [], mistakes: [], tables: [], errors: [] };
  // Lines inside a fenced code region (``` or ~~~) are an example, not a
  // block: no heading, wrong-level heading or table is discovered there.
  const fenced = [];
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i].t);
    if (fence === null && f) {
      fence = f[1];
      fenced[i] = true;
    } else if (fence !== null) {
      fenced[i] = true;
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !lines[i].t.trim().slice(f[1].length).trim()) fence = null;
    } else fenced[i] = false;
  }
  const headingAt = [];
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    if (/^#{1,3} /.test(lines[i].t)) headingAt.push(i);
    // One rule for every heading shaped like a statement, mistake or model, at
    // any level, indented or not, however its punctuation slipped: it is read
    // only in the exact form "### <id> · …" or "### Model: <name>" at the first
    // column. Anything else so shaped is an error, never prose a block vanishes into.
    const t = lines[i].t;
    if (/^ {0,3}#{1,6}[ \t]*(?:[A-Z]{2,4}-[MT]?\d+\b|[Mm]odel\b)/.test(t) && !(MISTAKE_HEADING.test(t) || STATEMENT_SHAPED.test(t) || MODEL_HEADING.test(t))) {
      out.errors.push({ file, line: lines[i].n, message: `cannot read the heading "${t.trim()}"; a statement, mistake or model is a level-3 heading at the first column ("### VLT-012 · rule", "### VLT-M04 · …", "### Model: a vault")` });
    }
  }
  headingAt.push(lines.length);
  for (let k = 0; k < headingAt.length - 1; k++) {
    const i = headingAt[k];
    const end = headingAt[k + 1];
    const t = lines[i].t;
    if (MISTAKE_HEADING.test(t)) {
      out.mistakes.push(parseMistake(file, lines, i, end).mistake);
    } else if (STATEMENT_SHAPED.test(t)) {
      const r = parseStatement(file, lines, i, end);
      out.errors.push(...r.errors);
      if (r.statement) out.statements.push(r.statement);
    } else if (MODEL_HEADING.test(t)) {
      const r = parseModel(file, lines, i, end);
      out.errors.push(...r.errors);
      out.models.push(r.model);
    }
  }
  for (let i = 0; i < lines.length; i++) {
    if (fenced[i]) continue;
    if (lines[i].t.trim().startsWith('|') && (i === 0 || fenced[i - 1] || !lines[i - 1].t.trim().startsWith('|'))) {
      const table = readTable(lines, i);
      if (table) {
        out.tables.push({ ...table, line: lines[i].n });
        // A row with more or fewer cells than its header drops or shifts a
        // value silently; every table read is held to its header.
        for (const r of table.rows) if (r.cells.length !== table.header.length) out.errors.push({ file, line: r.line, message: `a table row has ${r.cells.length} cells; its header has ${table.header.length}` });
      }
    }
  }
  return out;
}

/** Record tables: header "Id | Mark | Sources | …" (§3.4). Retired ids: header "Id | Retired by". */
export function recordEntries(parsed) {
  const entries = [];
  const retired = [];
  const owed = [];
  for (const tbl of parsed.tables) {
    const hdr = tbl.header.map((h) => h.toLowerCase());
    if (hdr[0] === 'id' && hdr[1] === 'mark' && hdr[2] === 'sources') {
      const approvedCol = hdr.indexOf('approved');
      for (const r of tbl.rows) {
        entries.push({ id: cell(r, 0), mark: cell(r, 1), sources: cell(r, 2), approved: approvedCol >= 0 ? cell(r, approvedCol) : '', file: parsed.file, line: r.line });
      }
    } else if (hdr[0] === 'id' && hdr[1] === 'retired by') {
      for (const r of tbl.rows) retired.push({ id: cell(r, 0), by: cell(r, 1), file: parsed.file, line: r.line });
    } else if (hdr[0] === 'owed' && hdr[1] === 'cited by') {
      for (const r of tbl.rows) owed.push({ ref: cell(r, 0), by: cell(r, 1), file: parsed.file, line: r.line });
    }
  }
  return { entries, retired, owed };
}

/** Parameters table: header "Id | Name | Value | …" (§3.2). */
export function parameterRows(parsed) {
  const out = [];
  for (const tbl of parsed.tables) {
    const hdr = tbl.header.map((h) => h.toLowerCase());
    if (hdr[0] === 'id' && hdr[1] === 'name' && hdr[2] === 'value') {
      for (const r of tbl.rows) out.push({ id: cell(r, 0), name: cell(r, 1), value: cell(r, 2), file: parsed.file, line: r.line });
    }
  }
  return out;
}

/** Glossary table: header "Term | Meaning | Instead of" — the words not to use in its place. */
export function glossaryRows(parsed) {
  const out = [];
  for (const tbl of parsed.tables) {
    const hdr = tbl.header.map((h) => h.toLowerCase());
    if (hdr[0] === 'term' && hdr[1] === 'meaning') {
      const insteadCol = hdr.indexOf('instead of');
      for (const r of tbl.rows) {
        const instead = insteadCol >= 0 ? (cell(r, insteadCol)).split(/[,;]/).map((x) => x.trim().toLowerCase()).filter(Boolean) : [];
        out.push({ term: cell(r, 0), instead, file: parsed.file, line: r.line });
      }
    }
  }
  return out;
}

/**
 * The glossary's parties and qualifiers: a "Short name | Party | Means" table
 * and a "Qualifier | Means" table. Returns { parties: [{short, party, file,
 * line}], qualifiers: [{qualifier, file, line}] }.
 */
export function partyRows(parsed) {
  const parties = [];
  const qualifiers = [];
  const conditions = [];
  for (const tbl of parsed.tables) {
    const hdr = tbl.header.map((h) => h.toLowerCase());
    if (hdr[0] === 'short name' && hdr[1] === 'party') {
      // "Role on": what the party's role is held on (account, loan, price guard …; any).
      const role = hdr.indexOf('role on');
      for (const r of tbl.rows) parties.push({ short: cell(r, 0).toLowerCase(), party: cell(r, 1), roleOn: role === -1 ? null : cell(r, role).toLowerCase(), file: parsed.file, line: r.line });
    }
    if (hdr[0] === 'short name' && hdr[1] === 'condition') for (const r of tbl.rows) conditions.push({ short: cell(r, 0).toLowerCase(), condition: cell(r, 1), file: parsed.file, line: r.line });
    if (hdr[0] === 'qualifier' && hdr.includes('means')) {
      // "Used with": the parties a qualifier may qualify; "any party", or no column, for all.
      const used = hdr.indexOf('used with');
      for (const r of tbl.rows) {
        const u = used === -1 ? '' : cell(r, used).toLowerCase();
        qualifiers.push({ qualifier: cell(r, 0).toLowerCase(), usedWith: !u || u === 'any party' ? null : u.split(',').map((x) => x.trim()).filter(Boolean), file: parsed.file, line: r.line });
      }
    }
  }
  return { parties, qualifiers, conditions };
}

/**
 * The domain a model belongs to: that of the statements in its file, or, in a
 * file of its own (§3.5 lets a domain split its files), the domain most of its
 * guards come from, whatever their order, ties by code.
 */
export function modelDomain(m, statements) {
  const beside = statements.find((s) => s.file === m.file);
  if (beside) return beside.code;
  const tally = new Map();
  for (const r of m.steps) for (const [, code] of String(r['Guarded by'] ?? '').matchAll(ID_RE)) if (code !== 'PRM') tally.set(code, (tally.get(code) ?? 0) + 1);
  return [...tally].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
}

/**
 * The statement ids a text cites, in the order the text cites them, a range
 * "VLT-302 to VLT-306" expanded in place to every id in it (same domain,
 * ascending; anything else is the two ids alone). Each id appears once, where
 * it is first cited. Parameter ids are not statements and are left out.
 */
export function citedIds(text) {
  const t = String(text ?? '');
  const out = [];
  const put = (id) => !out.includes(id) && out.push(id);
  for (const m of t.matchAll(ID_RE)) {
    if (m[1] === 'PRM') continue;
    const r = /^([A-Z]{3})-(\d{3}) to ([A-Z]{3})-(\d{3})\b/.exec(t.slice(m.index));
    const [a, b] = r ? [Number(r[2]), Number(r[4])] : [];
    if (r && r[1] === r[3] && b >= a) for (let n = a; n <= b; n++) put(`${r[1]}-${String(n).padStart(3, '0')}`);
    else put(m[0]);
  }
  return out;
}

/**
 * The glossary's places where a role cannot exist (owner decision
 * 2026-12-09): a "Where | Cannot be | Ruled out by" table. "Where" is a
 * model's state ("a vault: Locked"), a state and one step from it ("a
 * recovery address: In force, Clear"), or a refusal no model cites, by its id
 * ("VLT-458"). "Cannot be" lists parties as **Refused for:** does. "Ruled out
 * by" says why, citing the statements that make it so. Returns [{where,
 * cannot, by, file, line}].
 */
export function impossibleRows(parsed) {
  const out = [];
  for (const tbl of parsed.tables) {
    const hdr = tbl.header.map((h) => h.toLowerCase());
    if (hdr[0] === 'where' && hdr[1] === 'cannot be' && hdr[2] === 'ruled out by')
      for (const r of tbl.rows) out.push({ where: cell(r, 0), cannot: cell(r, 1), by: cell(r, 2), file: parsed.file, line: r.line });
  }
  return out;
}

/**
 * The glossary's parties, qualifiers and conditions across the folder's
 * files, and the places where a role cannot exist.
 */
export function glossaryOf(parsed) {
  const g = { parties: [], qualifiers: [], conditions: [], impossible: [] };
  for (const p of parsed) {
    const r = partyRows(p);
    for (const k of ['parties', 'qualifiers', 'conditions']) g[k].push(...r[k]);
    g.impossible.push(...impossibleRows(p));
  }
  return g;
}

/**
 * Parties the glossary lets a statement name only with a qualifier: "a caller"
 * is whoever sends the step, whatever else it holds, so it names a case only
 * as, say, "flagged caller".
 */
export const QUALIFIER_ONLY = new Set(['caller']);

/** The role of a party whose role is on anything (a caller, a sender, a stranger). */
export const ANY_ROLE = 'any';
export const STRANGER = 'stranger';
/** The forms of a role an "anyone but" entry also stands for. */
const ROLE_FORMS = ['waiting', 'former'];

/**
 * One **Refused for:** entry read against the glossary: "<short name>" or
 * "<qualifier> <short name>". Returns { short, qualifiers, key } or { error }.
 */
export function readPartyEntry(entry, { parties, qualifiers }) {
  const words = entry.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const short = words.pop() ?? '';
  const known = new Set(parties.map((p) => p.short));
  const quals = new Map(qualifiers.map((q) => [q.qualifier, q]));
  if (!known.has(short)) return { error: `"${short}" is not a party in the glossary` };
  const bad = words.find((w) => !quals.has(w));
  if (bad) return { error: `"${bad}" is not a party qualifier in the glossary` };
  const misused = words.find((w) => quals.get(w).usedWith && !quals.get(w).usedWith.includes(short));
  if (misused) return { error: `"${misused}" is not used with ${short} (used with ${quals.get(misused).usedWith.join(', ')})` };
  if (QUALIFIER_ONLY.has(short) && !words.length) return { error: `"${short}" is named only with a qualifier, such as "flagged ${short}"` };
  return { short, qualifiers: words, key: [...words, short].join('-') };
}

/**
 * The state a refusal out of state names as the one it is refused from:
 * "From Open: while one is open, VLT-062". A refusal that is the state itself
 * ("while one is open") is refused from that state, where a refusal of a
 * condition (an amount, a party) is refused from the states its step runs
 * from. Null where the row names no state.
 */
export function refusedFrom(cell) {
  const m = /^From ([^:,;]+?):\s/.exec(String(cell ?? '').trim());
  return m ? m[1] : null;
}

/**
 * The parties a model's refusal row scopes a cited refusal to, on that step:
 * "…, PLT-060 for flagged owner; flagged destination". A statement that many
 * models cite lists the parties of all its steps, and only some of them are
 * parties to one step. Returns the raw entries, or null where the row names
 * none and the statement's whole list stands.
 */
export function rowParties(cell, id) {
  const entry = '[a-z][a-z-]*(?: [a-z][a-z-]*)*';
  const m = new RegExp(`\\b${id} for (${entry}(?:; ${entry})*)`).exec(String(cell ?? ''));
  return m ? m[1].split(';').map((e) => e.trim()).filter(Boolean) : null;
}

/**
 * An always possible statement's **Holds through:** read against the
 * glossary's conditions: condition short names separated by semicolons, each
 * with an optional bracket naming the step that holds through it.
 * Returns { keys, steps (condition → that step), errors }; before the glossary lists conditions, each entry's
 * slug, unchecked.
 */
export function readHoldsThrough(text, glossary, slugger = (e) => e.toLowerCase().replace(/\s+/g, '-')) {
  const entries = String(text ?? '').split(';').map((e) => e.trim().replace(/\.$/, '').replace(/^(?:and|or) /, '')).filter(Boolean);
  const keys = [];
  const errors = [];
  if (text != null && !entries.length) errors.push('names no condition');
  const known = new Set((glossary.conditions ?? []).map((c) => c.short));
  const steps = {};
  for (const raw of entries) {
    // "paused (a repayment)": the bracket names the step that holds through it;
    // the key is the condition alone.
    const [, e, step] = raw.match(/^(.*?)\s*(?:\(([^()]*)\))?$/);
    const k = known.size ? e.toLowerCase() : slugger(e);
    if (known.size && !known.has(k)) errors.push(`"${e}" is not a condition in the glossary`);
    else if (!keys.includes(k)) {
      keys.push(k);
      if (step) steps[k] = step.trim();
    }
  }
  return { keys, steps, errors };
}

/**
 * A refusal's **Refused for:** read against the glossary, the one rule the
 * catalogue and the check share. Entries are separated by semicolons:
 *
 * - "anyone" alone: a refusal that does not turn on who asks (no party keys);
 * - "anyone but A, B": every party whose "Role on" is that of A, the first
 *   party named, with each one's waiting and former forms (where the
 *   qualifier is used with it), and a stranger, less the parties it names;
 * - "<short name>" or "<qualifier> <short name>": that party.
 *
 * Returns { anyone, keys, errors }; keys in order, each once.
 */
export function readRefusedFor(text, glossary, slugger = (e) => e.toLowerCase().replace(/\s+/g, '-')) {
  const entries = String(text ?? '').split(';').map((e) => e.trim().replace(/\.$/, '').replace(/^(?:and|or) /, '')).filter(Boolean);
  const errors = [];
  const keys = [];
  const put = (k) => !keys.includes(k) && keys.push(k);
  if (!entries.length) return { anyone: false, keys, errors: text == null ? [] : ['names no party'] };
  const isAnyone = (e) => e.toLowerCase() === 'anyone';
  if (entries.some(isAnyone)) {
    if (entries.length > 1) errors.push('"anyone" is the sole entry of a refusal that does not turn on who asks');
    return { anyone: entries.length === 1, keys, errors };
  }
  const byShort = new Map(glossary.parties.map((p) => [p.short, p]));
  const quals = new Map(glossary.qualifiers.map((q) => [q.qualifier, q]));
  for (const e of entries) {
    const but = e.match(/^anyone but (.+)$/i);
    if (!but) {
      if (!glossary.parties.length) { put(slugger(e)); continue; }
      const r = readPartyEntry(e, glossary);
      if (r.error) errors.push(r.error);
      else put(r.key);
      continue;
    }
    const named = but[1].split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    const unknown = named.filter((n) => !byShort.has(n));
    if (!glossary.parties.length || unknown.length) {
      errors.push(glossary.parties.length ? `"anyone but" names ${unknown.map((n) => `"${n}"`).join(', ')}, not a party in the glossary` : '"anyone but" needs the glossary\'s party list');
      continue;
    }
    // The first party named is the one whose role the step acts on: its "Role
    // on" sets the group; the parties named after it are only left out.
    const first = byShort.get(named[0]).roleOn;
    if (!first || first === ANY_ROLE) {
      errors.push(`"anyone but ${named.join(', ')}": its first party, ${named[0]}, has no role on something`);
      continue;
    }
    const roles = new Set([first]);
    const ofRole = glossary.parties.filter((p) => roles.has(p.roleOn));
    for (const p of ofRole) if (!named.includes(p.short)) put(p.short);
    for (const p of ofRole) for (const f of ROLE_FORMS) {
      const q = quals.get(f);
      if (q && (!q.usedWith || q.usedWith.includes(p.short))) put(`${f}-${p.short}`);
    }
    if (byShort.has(STRANGER)) put(STRANGER);
  }
  return { anyone: false, keys, errors };
}

/** The text a statement says, every part included, for the wording and code checks. */
export function statementText(s) {
  return [s.who ?? '', s.when ?? '', ...s.body.map((b) => b.t), ...Object.values(s.parts)].join('\n');
}

/** The normalised text the owner approves: who, when, body and parts, whitespace collapsed. */
export function approvalText(s) {
  const parts = Object.keys(s.parts).sort().map((k) => `${k}: ${s.parts[k]}`);
  return [`${s.id} · ${s.kind}`, `Who: ${s.who ?? ''}`, `When: ${s.when ?? ''}`, ...s.body.map((b) => b.t), ...parts].join('\n').replace(/\s+/g, ' ').trim();
}

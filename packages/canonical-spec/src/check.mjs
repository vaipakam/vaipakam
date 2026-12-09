/**
 * The folder check (#3948, CanonicalSpecDesign §4).
 *
 * `checkSpec(files, opts)` takes parsed files (from parse.mjs) and returns
 * every finding as {file, line, rule, message}. A finding is a refusal: the
 * command exits non-zero on any. The two modes differ twice. In §4 item 10,
 * `draft` lets a record entry marked new name what raised it in place of a
 * source; `folder` does not. A mistake marked `**Waits for:** <section>` is
 * accepted while nothing answers it, in both modes, until its domain is
 * marked complete.
 *
 * What a machine cannot judge (two statements in different words that
 * contradict each other) is left to the conflict read; `neighbours()` prints
 * what could conflict, side by side.
 */
import { createHash } from 'node:crypto';
import {
  ID_RE,
  OWED_RE,
  PARAM_ID_RE,
  REQUIRED_PARTS,
  THREAT_ID_RE,
  approvalText,
  citedIds,
  glossaryRows,
  glossaryOf,
  modelDomain,
  readHoldsThrough,
  readPartyEntry,
  readRefusedFor,
  refusedFrom,
  rowParties,
  parameterRows,
  recordEntries,
  statementText,
} from './parse.mjs';
import { impossibleFindings } from './catalogue.mjs';

export const MAX_LINE = 100;
export const MAX_BODY_LINES = 8;
export const HELD_RANGE = [900, 999];

/**
 * Words of history (§3.1 "No history"): words that place the RULE in time.
 * Whole words, case-insensitive. "Now", "since" and "no longer" are left out
 * on purpose: a statement uses them for the thing's own time ("whoever holds
 * the token now", "interest since that change", "a source no longer
 * flagged"), and a word list cannot tell the two uses apart. The conflict
 * read reads for the rest.
 */
export const HISTORY_WORDS = ['previously', 'formerly', 'used to', 'originally', 'legacy', 'nowadays', 'henceforth', 'until now', 'from now on', 'going forward', 'no more than before', 'as before', 'was changed', 'has been changed', 'changed from'];
const MONTHS = 'January|February|March|April|May|June|July|August|September|October|November|December';

export const approvalHash = (s) => createHash('sha256').update(approvalText(s)).digest('hex').slice(0, 16);

/** An owed phrase as compared: whitespace collapsed, trailing full stop dropped. */
const normaliseOwed = (t) => t.replace(/\s+/g, ' ').trim().replace(/\.$/, '');

const wordRe = (w) => new RegExp(`(^|[^A-Za-z])${w.replace(/ /g, '\\s+')}(?=$|[^A-Za-z])`, 'i');

/** Strip what a statement may legitimately contain that looks like a figure or code: ids and section numbers. */
function scrub(text) {
  return text
    .replace(/\b[A-Z]{3}-[MT]?\d{2,3}\b/g, ' ID ')
    .replace(/\bPRM-\d{3}\b/g, ' ID ')
    .replace(/\bsections? \d+(\.\d+)*((,| and| to) \d+(\.\d+)*)*/gi, ' section ');
}

/**
 * §4 item 4 on any text: a date, or a figure other than zero and one (ids and
 * section numbers aside). Used on statements and on lifecycle models, whose
 * states, step names and dimension values could otherwise carry a limit.
 */
export function figureFindings(text) {
  const out = [];
  if (/\b\d{4}-\d{2}-\d{2}\b|\b(19|20)\d{2}\b/.test(text) || new RegExp(`\\b(${MONTHS})\\b\\s+\\d`).test(text)) out.push({ rule: 'date', message: 'a date; keep it in the record' });
  const fig = /(^|[^A-Za-z0-9_])(\d+(?:[.,]\d+)*)(?=$|[^A-Za-z0-9_])/g;
  for (const m of scrub(text).matchAll(fig)) {
    if (m[2] !== '0' && m[2] !== '1') {
      out.push({ rule: 'figure', message: `a figure, "${m[2]}"; name the parameter (PRM-…), whose value is in the parameters table` });
      break;
    }
  }
  return out;
}

/** The text checks of §4 items 3–6, on one statement. Returns [{rule, message}]. */
export function textFindings(s, { glossary = [], refused = null } = {}) {
  const out = [];
  const text = statementText(s);
  for (const w of HISTORY_WORDS) if (wordRe(w).test(text)) out.push({ rule: 'history', message: `a word of history, "${w}"; where a statement came from is kept in the record` });
  if (/#\d+|\bissues? \d+|\bpull requests?\b|\bPR \d/i.test(text)) out.push({ rule: 'issue', message: 'an issue or pull request reference; keep it in the record' });
  const scrubbed = scrub(text);
  out.push(...figureFindings(text));
  if (/`/.test(text)) out.push({ rule: 'code', message: 'text in code type; a statement names no code' });
  const ident = scrubbed.match(/\b[a-z]+[A-Z][A-Za-z0-9]*\b|\b[A-Za-z]+_[A-Za-z0-9_]+\b|\b[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*\b|\b\w+\(\)|\b0x[0-9a-fA-F]+\b|\b\w+\.(sol|ts|tsx|mjs|js|json|md)\b/);
  if (ident) out.push({ rule: 'code', message: `a word shaped like code, "${ident[0]}"; a statement names no function, contract, error, event or file` });
  const lower = text.toLowerCase();
  for (const g of glossary) {
    for (const w of g.instead) if (wordRe(w).test(lower)) out.push({ rule: 'glossary', message: `"${w}": the glossary's word for it is "${g.term}"` });
  }
  if (refused) {
    const hit = refused.find(lower);
    if (hit) out.push({ rule: 'wording', message: `a word or phrase the wording list refuses (${hit.words} word${hit.words > 1 ? 's' : ''} at "${hit.at}")` });
  }
  return out;
}

/**
 * The refused words of `wording.json`, stored as salted hashes of the
 * normalised word or phrase of one to three words (§15). `find(text)` hashes
 * every run of one, two and three words and reports the first hit.
 */
export function refusedList(wording, code) {
  if (!wording) return null;
  const salt = wording.salt ?? '';
  const hashes = new Set([...(wording.refused?.['*'] ?? []), ...(wording.refused?.[code] ?? [])]);
  if (!hashes.size) return null;
  return {
    find(text) {
      const words = text.toLowerCase().replace(/[^a-z0-9' -]+/g, ' ').split(/\s+/).filter(Boolean);
      for (let i = 0; i < words.length; i++) {
        for (let k = 1; k <= 3 && i + k <= words.length; k++) {
          const phrase = words.slice(i, i + k).join(' ');
          if (hashes.has(hashWord(salt, phrase))) return { words: k, at: words.slice(Math.max(0, i - 1), i + k + 1).join(' ') };
        }
      }
      return null;
    },
  };
}

export const normaliseWord = (w) => w.toLowerCase().replace(/[^a-z0-9' -]+/g, ' ').replace(/\s+/g, ' ').trim();
export const hashWord = (salt, phrase) => createHash('sha256').update(`${salt}:${normaliseWord(phrase)}`).digest('hex');

/**
 * Check a whole set of parsed files. `opts`: {mode: 'folder'|'draft',
 * wording, readme: {completeDomains: Set}}. Returns findings.
 */
/** The statement ids a text cites: every <CODE>-<nnn> but a parameter's (PRM-…). */
const statementIds = (text) => [...text.matchAll(ID_RE)].filter((x) => x[1] !== 'PRM').map((x) => `${x[1]}-${x[2]}`);

export function checkSpec(parsed, opts = {}) {
  const mode = opts.mode ?? 'folder';
  const findings = [];
  const add = (file, line, rule, message) => findings.push({ file, line, rule, message });
  // A notice is reported and never fails the check.
  const note = (file, line, rule, message) => findings.push({ file, line, rule, message, notice: true });

  for (const p of parsed) for (const e of p.errors) add(e.file, e.line, 'unreadable', e.message);

  // Item 12: no line over the limit, in every file checked. A table row is
  // exempt: Markdown cannot wrap one, and a cell's change still shows as one
  // changed row.
  for (const p of parsed) {
    for (const { t, n } of p.lines) {
      if (t.trim().startsWith('|')) continue;
      if ([...t].length > MAX_LINE) add(p.file, n, 'line', `a line of ${[...t].length} characters; the limit is ${MAX_LINE}`);
    }
  }

  const statements = parsed.flatMap((p) => p.statements);
  const models = parsed.flatMap((p) => p.models);
  const mistakes = parsed.flatMap((p) => p.mistakes);
  const record = { entries: [], retired: [], owed: [] };
  for (const p of parsed) {
    const r = recordEntries(p);
    record.entries.push(...r.entries);
    record.retired.push(...r.retired);
    record.owed.push(...r.owed);
  }
  const params = parsed.flatMap(parameterRows);
  const glossary = parsed.flatMap(glossaryRows);
  const parties = glossaryOf(parsed);
  const codes = new Set(statements.map((s) => s.code));
  const complete = opts.completeDomains ?? new Set();

  // Every table the checks read has one row shape, held in one place: an id
  // a later rule keys on is checked for its form here, so a malformed id is
  // refused by name rather than read as "no such entry" by every later rule.
  const STATEMENT_ID = /^[A-Z]{3}-\d{3}$/;
  const PARAMETER_ID = /^PRM-\d+$/;
  const shapes = [
    ...record.entries.map((e) => [e, 'record', STATEMENT_ID.test(e.id) && e.mark.trim(), `a record row needs a statement id (like VLT-001) and its mark; read "${e.id}"`]),
    ...record.retired.map((r) => [r, 'retired', STATEMENT_ID.test(r.id), `a retired row needs a statement id (like VLT-001); read "${r.id}"`]),
    ...record.owed.map((o) => [o, 'owed', o.ref.trim() && o.by.trim(), 'an owed row needs the owed line and what cites it']),
    ...params.map((p) => [p, 'parameter', PARAMETER_ID.test(p.id), `a parameter row needs a parameter id (like PRM-1); read "${p.id}"`]),
  ];
  for (const [row, kind, ok, message] of shapes) if (!ok) add(row.file, row.line, kind, message);

  // Item 1: ids.
  const byId = new Map();
  for (const s of statements) {
    if (byId.has(s.id)) add(s.file, s.line, 'duplicate', `${s.id} is used twice (also ${byId.get(s.id).file}:${byId.get(s.id).line})`);
    else byId.set(s.id, s);
  }
  const retired = new Map(record.retired.map((r) => [r.id, r]));
  // §3.6: ids in the held range are kept in the private records. A public
  // check without them (no --held) never reports one as missing; a retired
  // held id is still refused.
  const isHeldId = (id) => {
    const n = Number(id.slice(4));
    return n >= HELD_RANGE[0] && n <= HELD_RANGE[1];
  };
  const missing = (id) => !byId.has(id) && !isHeldId(id);
  // §3.4: a retired id carries the approval that retired it, by date.
  for (const r of record.retired) {
    if (!/\b(owner|approv)\w*\b/i.test(r.by) || !/\b\d{4}-\d{2}-\d{2}\b/.test(r.by)) add(r.file, r.line, 'retired', `${r.id}: a retired id names the owner's approval that retired it, by date`);
  }
  for (const s of statements) if (retired.has(s.id)) add(s.file, s.line, 'retired', `${s.id} is a retired id (retired by ${retired.get(s.id).by}); an id is never reused`);

  // Item 2: the parts each kind requires, the body, the mistake answer.
  for (const s of statements) {
    if (!s.who) add(s.file, s.line, 'part', `${s.id}: no **Who:**`);
    if (!s.when) add(s.file, s.line, 'part', `${s.id}: no **When:**`);
    if (!s.body.length) add(s.file, s.line, 'part', `${s.id}: no body; a statement says what happens`);
    if (s.body.length > MAX_BODY_LINES) add(s.file, s.body[0].n, 'part', `${s.id}: a body of ${s.body.length} lines; the limit is ${MAX_BODY_LINES}`);
    for (const part of [...REQUIRED_PARTS.common, ...REQUIRED_PARTS[s.kind]]) {
      if (!s.parts[part]?.trim()) add(s.file, s.line, 'part', `${s.id}: a ${s.kind} needs **${part}:**`);
    }
    if (s.kind === 'never' && s.parts.Against && !s.parts.Against.match(THREAT_ID_RE)) add(s.file, s.partLines.Against, 'part', `${s.id}: **Against:** names no threat id (<CODE>-T<nn>)`);
    if (s.kind === 'setting' && s.parts.Parameter && !s.parts.Parameter.match(PARAM_ID_RE)) add(s.file, s.partLines.Parameter, 'part', `${s.id}: **Parameter:** names no parameter id (PRM-…)`);
    if (s.held && (s.number < HELD_RANGE[0] || s.number > HELD_RANGE[1])) add(s.file, s.line, 'held', `${s.id} is marked held outside the held range ${HELD_RANGE.join(' to ')}`);
    // A held statement released (its mark removed) keeps its id: an id is never
    // renumbered, so a statement in the held range without the mark is allowed.
    for (const f of textFindings(s, { glossary, refused: refusedList(opts.wording, s.code) })) add(s.file, s.line, f.rule, `${s.id}: ${f.message}`);
    // Once the glossary lists the parties, a statement uses its words: a
    // guardian is some record's guardian (a bare "guardian" may follow once
    // the statement has named which), and a signer that waits is a nominee.
    if (parties.parties.length) {
      const text = statementText(s);
      // "the guard's owner, and its guardian" names the record as well.
      const its = text.search(/\b(guard|register)['’]s\b/i);
      const at = [text.search(/\b(guard|register)(['’]s|-)\s*guardian/i), its === -1 ? -1 : text.slice(its).search(/\bits guardian/i) + (text.slice(its).search(/\bits guardian/i) === -1 ? 0 : its)].filter((i) => i !== -1);
      const named = at.length ? Math.min(...at) : -1;
      const bare = text.replace(/\b(guard|register)(['’]s|-)\s*guardian/gi, (m) => ' '.repeat(m.length)).replace(/\bits guardian/gi, (m) => (named !== -1 ? 'its ' + ' '.repeat(m.length - 4) : m)).search(/(^|[^\w'-])guardian/i);
      if (bare !== -1 && (named === -1 || bare < named))
        add(s.file, s.line, 'party', `${s.id}: "guardian" names no record; write the guard's guardian or the register's guardian, at least where the statement first names it`);
      if (/\bwaiting signers?\b/i.test(text)) add(s.file, s.line, 'party', `${s.id}: write "nominee" for a signer that waits`);
    }
    // **Refused for:** names glossary parties, once the glossary lists them,
    // read by the same rule the catalogue keys it by.
    // Every refusal says whom it is refused for, once the glossary lists
    // the parties (design ruling 2026-11-29): a party list, "anyone but …",
    // or "anyone." for a refusal that does not turn on who asks.
    if (s.kind === 'refusal' && s.parts['Refused for'] == null && parties.parties.length)
      add(s.file, s.line, 'party', `${s.id}: a refusal needs a **Refused for:** line (the parties it is refused for, "anyone but …", or "anyone.")`);
    if (s.parts['Refused for'] != null && parties.parties.length)
      for (const e of readRefusedFor(s.parts['Refused for'], parties).errors) add(s.file, s.partLines['Refused for'], 'party', `${s.id}: **Refused for:** ${e}`);
    // **Holds through:** names glossary conditions, once the glossary lists them.
    if (s.parts['Holds through'] != null && parties.conditions.length)
      for (const e of readHoldsThrough(s.parts['Holds through'], parties).errors) add(s.file, s.partLines['Holds through'], 'party', `${s.id}: **Holds through:** ${e}`);
  }

  // The places where a role cannot exist (the glossary, owner decision
  // 2026-12-09): each row names a place the models or a refusal have, parties
  // of the glossary, and the statements that rule them out; each party it
  // names rules out at least one test the catalogue would otherwise owe.
  if (parties.impossible.length) {
    for (const r of parties.impossible) {
      for (const id of citedIds(`${r.where} ${r.by}`)) {
        if (isHeldId(id)) add(r.file, r.line, 'impossible', 'a place where a role cannot exist cites a reserved id; the glossary is public');
        else if (retired.has(id)) add(r.file, r.line, 'impossible', `"${r.where}" cites ${id}, which is retired`);
        else if (missing(id)) add(r.file, r.line, 'impossible', `"${r.where}" cites ${id}, which does not exist`);
      }
    }
    for (const f of impossibleFindings(parsed)) add(f.file, f.line, 'impossible', f.message);
  }

  // Item 9: references by id, or in the owed form. Every text that can cite a
  // statement is read the same way: a statement's own text and a model's prose
  // (states, steps, dimension values); a model's citation columns are checked
  // with the model below.
  // A model belongs to the domain of the statements beside it; a model in a
  // file of its own (§3.5 lets a domain split its files) belongs to the domain
  // most of its guards come from, whatever their order, ties by code.
  const modelCode = (m) => modelDomain(m, statements);
  const citers = [
    ...statements.map((s) => ({ who: s.id, self: s.id, code: s.code, key: s.id, file: s.file, line: s.line, text: statementText(s) })),
    // A model is named in an owed row's "Cited by" as "Model: <name>".
    ...models.flatMap((m) => m.texts.map((x) => ({ who: `model "${m.name}"`, self: null, code: modelCode(m), key: `Model: ${m.name}`, file: m.file, line: x.line, text: x.text }))),
  ];
  for (const c of citers) {
    for (const m of c.text.matchAll(ID_RE)) {
      const ref = `${m[1]}-${m[2]}`;
      if (ref === c.self || m[1] === 'PRM') continue;
      if (retired.has(ref)) add(c.file, c.line, 'reference', `${c.who} cites ${ref}, which is retired`);
      else if (missing(ref)) {
        if (codes.has(m[1])) add(c.file, c.line, 'reference', `${c.who} cites ${ref}, which does not exist`);
        else add(c.file, c.line, 'reference', `${c.who} cites ${ref}, but no statement of ${m[1]} is in the checked set; a domain not yet drafted is cited as "(${m[1]} owed: …)"`);
      }
    }
    if (/\bthe (?!same\b|one\b)[a-z]+(?: [a-z]+)? domains?\b/i.test(c.text.replace(OWED_RE, ''))) {
      add(c.file, c.line, 'reference', `${c.who} refers to another domain by name; cite a statement by id, or write "(<CODE> owed: …)"`);
    }
    for (const m of c.text.matchAll(OWED_RE)) {
      const code = m[1];
      const phrase = normaliseOwed(m[2]);
      if (complete.has(code)) add(c.file, c.line, 'owed', `${c.who}: "(${code} owed: ${phrase})" names a domain that is complete; cite its statement by id`);
      const listed = record.owed.some((o) => normaliseOwed(o.ref) === `${code} owed: ${phrase}` && o.by.includes(c.key));
      if (!listed) add(c.file, c.line, 'owed', `${c.who}: "(${code} owed: ${phrase})" is not listed in its domain's record (a row "| ${code} owed: ${phrase} | ${c.key} |" in a table "| Owed | Cited by |")`);
      // Another domain, owed while it was not drafted, has entered the checked
      // set but is not complete: the promised statement may exist now, so the
      // line may be due an id. A domain's own owed lines name its later sections.
      if (code !== c.code && codes.has(code) && !complete.has(code)) note(c.file, c.line, 'owed', `${c.who}: "(${code} owed: ${phrase})": ${code} statements are in the checked set now; cite the statement by id once it exists`);
    }
  }

  // Item 10: the record.
  const entryById = new Map();
  for (const e of record.entries) {
    if (entryById.has(e.id)) add(e.file, e.line, 'record', `${e.id} has two record entries`);
    entryById.set(e.id, e);
  }
  for (const s of statements) {
    const e = entryById.get(s.id);
    if (!e) {
      add(s.file, s.line, 'record', `${s.id} has no entry in the record`);
      continue;
    }
    const mark = e.mark.trim().toLowerCase();
    const isNew = mark === 'n' || mark === 'new';
    const hasSource = e.sources.trim().length > 0;
    const raisedBy = /\b[A-Z]{3}-[MT]\d{2,3}\b|\bmodel\b|\bconflict read\b|\braised by\b/i.test(e.sources);
    const ownerApproval = /\b(owner|approv)\w*\b.*\b\d{4}-\d{2}-\d{2}\b|\b\d{4}-\d{2}-\d{2}\b.*\b(owner|approv)\w*\b/i.test(e.sources);
    // A document source names a document by its short code ('OP "3.1"', 'PR, …',
    // 'RC section 2', 'D2 …'), or quotes a date-numbered note ('"2026-11-…"').
    // 'Same …' points at the row above's document. A statement or mistake id
    // ('VLT-M15') is not a document code.
    const documentSource = /^\s*Same\b|(?:^|[\s(,;])[A-Z][A-Z0-9]{1,2}(?=[\s,:.]|$)|"\d/.test(e.sources);
    if (!hasSource) add(e.file, e.line, 'record', `${s.id}: the record entry names no source`);
    else if (!isNew && mode === 'folder' && !ownerApproval && !documentSource) add(e.file, e.line, 'record', `${s.id}: a folder entry names a document source (a document code and its quoted section) or the owner's approval, by date; what raised a statement (a threat, a mistake, a model row, the conflict read) is a draft note, not a source`);
    else if (isNew && mode === 'folder' && !ownerApproval) add(e.file, e.line, 'record', `${s.id}: a new statement enters the folder only with the owner's approval, by date, as its source`);
    else if (isNew && mode === 'draft' && !ownerApproval && !raisedBy && !documentSource) add(e.file, e.line, 'record', `${s.id}: a new statement's entry names what raised it (a threat or mistake id, a model row, the conflict read) or a source`);
    if (!e.approved && mode === 'folder') add(e.file, e.line, 'approval', `${s.id}: the record entry carries no approval hash; the committed folder holds only approved text (${approvalHash(s)} now)`);
    else if (e.approved && e.approved !== approvalHash(s)) add(s.file, s.line, 'approval', `${s.id}: its text differs from the text the owner approved (record ${e.approved}, now ${approvalHash(s)}); a change needs a new approval`);
  }
  // The reverse: a live entry whose statement is gone. A statement leaves only
  // by retirement (§3.1); a held id's statement is in the private records.
  for (const e of record.entries) {
    if (!byId.has(e.id) && !retired.has(e.id) && !isHeldId(e.id)) add(e.file, e.line, 'record', `${e.id} has a record entry but no statement; a statement leaves only by retirement`);
  }

  // Item 11: parameters.
  const paramIds = new Set();
  const paramAt = new Map();
  for (const p of params) {
    // §3.2: one row per parameter; per-network values are columns.
    if (paramAt.has(p.id)) add(p.file, p.line, 'parameter', `${p.id} has two rows (also ${paramAt.get(p.id).file}:${paramAt.get(p.id).line}); a parameter is defined once`);
    else paramAt.set(p.id, p);
    paramIds.add(p.id);
    // §3.2: the table is where a parameter's value lives; a row without one
    // leaves every statement naming it undefined.
    if (!p.name?.trim() || !p.value.trim()) add(p.file, p.line, 'parameter', `${p.id}: a parameter row needs its name and its value`);
  }
  // A parameter is named by a statement or by a model's text (a state, a step,
  // a dimension value); every name must resolve.
  const namers = citers;
  const used = new Set();
  for (const n of namers) for (const m of n.text.matchAll(PARAM_ID_RE)) {
    const id = `PRM-${m[1]}`;
    used.add(id);
    if (params.length && !paramIds.has(id)) add(n.file, n.line, 'parameter', `${n.who} names ${id}, which the parameters table lacks`);
  }
  for (const p of params) if (!used.has(p.id)) add(p.file, p.line, 'parameter', `${p.id} (${p.name}) is used by no statement or model`);
  if (!params.length && used.size) add(parsed[0]?.file ?? '', 1, 'parameter', `statements name ${[...used].join(', ')}, but no parameters table was checked`);

  // Items 7 and 8: lifecycle models.
  for (const m of models) {
    const states = new Set(m.states);
    const stepNames = new Set();
    const seen = new Map();
    for (const r of m.steps) {
      stepNames.add(r.Step);
      for (const st of [r.From, r.To]) if (!states.has(st)) add(m.file, r.line, 'model', `model "${m.name}": the state "${st}" is not in its States list`);
      const cites = statementIds(r['Guarded by']);
      if (!cites.length) add(m.file, r.line, 'model', `model "${m.name}": the row ${r.From} → ${r.Step} → ${r.To} cites no statement`);
      for (const c of cites) {
        if (retired.has(c)) add(m.file, r.line, 'model', `model "${m.name}": the row ${r.From} → ${r.Step} cites ${c}, which is retired`);
        else if (missing(c)) add(m.file, r.line, 'model', `model "${m.name}": the row ${r.From} → ${r.Step} cites ${c}, which does not exist`);
      }
      const key = `${r.From}|${r.Step}|${r.Who}|${[...new Set(cites)].sort().join(',')}`;
      if (seen.has(key)) add(m.file, r.line, 'model', `model "${m.name}": two rows it cannot tell apart (${r.From}, ${r.Step}, ${r.Who}, guarded by the same statements; also line ${seen.get(key)})`);
      seen.set(key, r.line);
    }
    const refused = new Set(m.refusals.map((r) => r.Step));
    for (const r of m.refusals) {
      const cites = statementIds(r['Refused by']);
      if (!cites.length) add(m.file, r.line, 'model', `model "${m.name}": the refusal of "${r.Step}" out of state cites no statement`);
      // A row that names the state it is refused from names one of the
      // model's states, and one the step does not run from.
      const named = refusedFrom(r['Refused by']);
      if (named != null && !states.has(named)) add(m.file, r.line, 'model', `model "${m.name}": the refusal of "${r.Step}" is refused from "${named}", which is not in its States list`);
      else if (named != null && m.steps.some((x) => x.Step === r.Step && x.From === named)) add(m.file, r.line, 'model', `model "${m.name}": the refusal of "${r.Step}" is refused from "${named}", a state the step runs from`);
      for (const c of cites) {
        if (retired.has(c)) add(m.file, r.line, 'model', `model "${m.name}": the refusal of "${r.Step}" cites ${c}, which is retired`);
        else if (missing(c)) add(m.file, r.line, 'model', `model "${m.name}": the refusal of "${r.Step}" cites ${c}, which does not exist`);
        // A row that scopes a refusal's parties to its step names parties of
        // the statement's own **Refused for:** list, and no others.
        const scoped = rowParties(r['Refused by'], c);
        if (scoped && parties.parties.length) {
          const st = byId.get(c);
          const own = st?.kind === 'refusal' ? readRefusedFor(st.parts?.['Refused for'], parties) : null;
          if (!own || own.anyone || !own.keys.length) add(m.file, r.line, 'party', `model "${m.name}": the refusal of "${r.Step}" scopes ${c} to parties, and ${c} lists none in a **Refused for:**`);
          else for (const e of scoped) {
            const k = readPartyEntry(e, parties);
            if (k.error) add(m.file, r.line, 'party', `model "${m.name}": the refusal of "${r.Step}" scopes ${c}: ${k.error}`);
            else if (!own.keys.includes(k.key)) add(m.file, r.line, 'party', `model "${m.name}": the refusal of "${r.Step}" scopes ${c} to "${e}", which is not in its **Refused for:**`);
          }
        }
      }
    }
    for (const st of stepNames) if (!refused.has(st)) add(m.file, m.line, 'model', `model "${m.name}": the step "${st}" has no refusal out of state`);
    // Reachability from the start state.
    const reach = new Set(m.start ? [m.start] : []);
    let grew = true;
    while (grew) {
      grew = false;
      for (const r of m.steps) if (reach.has(r.From) && !reach.has(r.To)) {
        reach.add(r.To);
        grew = true;
      }
    }
    for (const st of m.states) if (!reach.has(st)) add(m.file, m.line, 'model', `model "${m.name}": no route from "${m.start}" reaches the ${m.ends.includes(st) ? 'end ' : ''}state "${st}"`);
    for (const d of m.dimensions) {
      const cites = statementIds(d['Named by']);
      if (!cites.length) add(m.file, d.line, 'model', `model "${m.name}": the dimension "${d.Dimension}" is named by no statement`);
      for (const c of cites) {
        if (retired.has(c)) add(m.file, d.line, 'model', `model "${m.name}": the dimension "${d.Dimension}" is named by ${c}, which is retired`);
        else if (missing(c)) add(m.file, d.line, 'model', `model "${m.name}": the dimension "${d.Dimension}" is named by ${c}, which does not exist`);
      }
    }
    // §4 item 4 holds in a model too: a limit lives in the parameters table.
    for (const t of m.texts) for (const f of figureFindings(t.text)) add(m.file, t.line, f.rule, `model "${m.name}": ${f.message}`);
  }
  const accountsByCode = new Map();
  for (const m of models) {
    const code = modelCode(m);
    if (!code) continue;
    if (!accountsByCode.has(code)) accountsByCode.set(code, new Set());
    for (const a of m.accounts) accountsByCode.get(code).add(a.toLowerCase().replace(/\.$/, ''));
  }
  for (const s of statements.filter((x) => x.kind === 'fund movement')) {
    const rest = (s.parts['Comes to rest in'] ?? '').toLowerCase().replace(/\.$/, '').trim();
    const allowed = accountsByCode.get(s.code);
    if (!allowed?.size) add(s.file, s.line, 'account', `${s.id}: no model of ${s.code} lists the kinds of account a balance may rest in`);
    else if (rest && !allowed.has(rest)) add(s.file, s.partLines['Comes to rest in'], 'account', `${s.id}: comes to rest in "${rest}", a kind of account no model of ${s.code} lists`);
  }

  // §8.2 / item 17: every mistake has exactly one answering statement.
  const answers = new Map();
  for (const s of statements) {
    const fm = s.parts['For the mistake'];
    if (!fm) continue;
    // Read left to right: "VLT-M15, M18 and M21" — a bare M-number belongs to
    // the domain of the nearest full id before it.
    const ids = [];
    let domain = null;
    for (const x of fm.matchAll(/\b(?:([A-Z]{3})-)?M(\d{2,3})\b/g)) {
      if (x[1]) domain = x[1];
      if (domain) ids.push(`${domain}-M${x[2]}`);
    }
    const ans = /\b(refuse|bound|undo|warn only)\b/i.exec(fm);
    // Separate answers are separated by ";", and each names its own action;
    // ids grouped before one action share it ("VLT-M15, VLT-M18 and M21, refuse").
    for (const seg of fm.split(';')) {
      if (/\b(?:[A-Z]{3}-)?M\d{2,3}\b/.test(seg) && !/\b(refuse|bound|undo|warn only)\b/i.test(seg)) {
        add(s.file, s.partLines['For the mistake'], 'mistake', `${s.id}: the answer "${seg.trim()}" names no action (refuse, bound, undo or warn only)`);
      }
    }
    if (!ids.length) add(s.file, s.partLines['For the mistake'], 'mistake', `${s.id}: **For the mistake:** names no mistake id`);
    if (!ans) add(s.file, s.partLines['For the mistake'], 'mistake', `${s.id}: **For the mistake:** names no answer (refuse, bound, undo or warn only)`);
    // Each warn-only answer carries its own reason, whatever answers precede it
    // in the same part ("VLT-M01, refuse; VLT-M02, warn only: …").
    for (const w of fm.matchAll(/\bwarn only\b/gi)) {
      const reason = fm.slice(w.index + w[0].length).split(/;|\b[A-Z]{3}-M\d{2,3}\b/)[0];
      if (reason.replace(/[^A-Za-z]/g, '').length < 12) {
        add(s.file, s.partLines['For the mistake'], 'mistake', `${s.id}: a warn-only answer needs its reason, since a direct caller never sees the warning`);
        break;
      }
    }
    for (const id of new Set(ids)) {
      if (!answers.has(id)) answers.set(id, []);
      answers.get(id).push(s.id);
    }
  }
  const mistakeIds = new Set(mistakes.map((x) => x.id));
  const mistakeAt = new Map();
  for (const mk of mistakes) {
    const first = mistakeAt.get(mk.id);
    if (first) add(mk.file, mk.line, 'duplicate', `${mk.id} is used twice (also ${first.file}:${first.line}); a mistake id names one mistake`);
    else mistakeAt.set(mk.id, mk);
  }
  for (const mk of mistakes) {
    const a = answers.get(mk.id) ?? [];
    // `**Waits for:** <section>`: a draft mistake whose answer belongs to a
    // section not yet drafted. It stays in the read set and is counted, so it
    // can never drop out of sight; the committed folder holds none.
    const waits = (mk.fields['Waits for'] ?? '').trim();
    if ('Waits for' in mk.fields && !waits) add(mk.file, mk.line, 'mistake', `${mk.id}: **Waits for:** names no section`);
    // In the folder a waiting mistake is accepted only while its domain is not
    // marked complete in the README: a domain cannot be complete with one.
    if (waits && mode !== 'draft' && complete.has(mk.code)) add(mk.file, mk.line, 'mistake', `${mk.id} still waits for ${waits}, but ${mk.code} is marked complete; a complete domain holds no waiting mistake`);
    else if (waits && a.length) add(mk.file, mk.line, 'mistake', `${mk.id} is answered by ${a.join(', ')} but still marked as waiting for ${waits}: remove the mark`);
    // `**Answered by:** <id>`: the mistake list names its answer, and it must
    // agree with the statement's own **For the mistake:** line both ways.
    if ('Answered by' in mk.fields) {
      const named = statementIds(mk.fields['Answered by']);
      if (waits) add(mk.file, mk.line, 'mistake', `${mk.id} carries both **Answered by:** and **Waits for:**; a mistake is answered or waits, never both`);
      if (!named.length) add(mk.file, mk.line, 'mistake', `${mk.id}: **Answered by:** names no statement`);
      for (const id of named) {
        // A held statement the public check does not hold is exempt; one that
        // is loaded (--held, or released) is checked like any other.
        if (!byId.has(id)) {
          if (!isHeldId(id)) add(mk.file, mk.line, 'mistake', `${mk.id} is answered by ${id}, which does not exist`);
        } else if (!a.includes(id)) add(mk.file, mk.line, 'mistake', `${mk.id} names ${id} as its answer, but ${id}'s **For the mistake:** does not name ${mk.id}`);
      }
      for (const id of a) if (!named.includes(id)) add(mk.file, mk.line, 'mistake', `${id} answers ${mk.id}, but ${mk.id}'s **Answered by:** does not name it`);
    } else if (mode !== 'draft' && a.length) add(mk.file, mk.line, 'mistake', `${mk.id}: an answered mistake names its answer (**Answered by:** ${a.join(', ')})`);
    if (waits && !a.length) continue;
    if (!a.length) add(mk.file, mk.line, 'mistake', `${mk.id} (${mk.title}) has no answering statement`);
    else if (a.length > 1) add(mk.file, mk.line, 'mistake', `${mk.id} is answered by ${a.length} statements (${a.join(', ')}); a mistake has exactly one answer`);
  }
  // In the folder every answered id must be on the checked mistake list, even
  // when no mistake of its domain is left. A draft may be checked without its
  // mistake list, so there only a domain whose list is present is checked.
  for (const [id, by] of answers) {
    if (!mistakeIds.has(id) && (mode !== 'draft' || mistakes.some((x) => x.code === id.slice(0, 3)))) {
      add(byId.get(by[0]).file, byId.get(by[0]).line, 'mistake', `${by.join(', ')} answer${by.length > 1 ? '' : 's'} ${id}, which is not on the mistake list`);
    }
  }

  return findings.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
}

/**
 * The neighbours report (§4): every set of statements that share a thing and a
 * step, side by side, from the models' rows. Returns [{model, step, ids}].
 */
export function neighbours(parsed) {
  const groups = new Map();
  for (const m of parsed.flatMap((p) => p.models)) {
    for (const r of [...m.steps.map((x) => ({ step: x.Step, cites: x['Guarded by'] })), ...m.refusals.map((x) => ({ step: x.Step, cites: x['Refused by'] }))]) {
      const key = `${m.name}|${r.step}`;
      if (!groups.has(key)) groups.set(key, { model: m.name, step: r.step, ids: new Set() });
      for (const id of statementIds(r.cites)) groups.get(key).ids.add(id);
    }
  }
  return [...groups.values()].filter((g) => g.ids.size > 1).map((g) => ({ ...g, ids: [...g.ids].sort() }));
}

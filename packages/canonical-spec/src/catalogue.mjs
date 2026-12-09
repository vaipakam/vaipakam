/**
 * The test catalogue (#3948, CanonicalSpecDesign §10).
 *
 * Generated from the statements and the lifecycle models, and from nothing
 * else. Every test a statement owes is one OBLIGATION with an id of its own:
 *
 *     <statement id> <kind of test> <key>        e.g.  VLT-125 functional lien.bind
 *
 * The key is made from the content of the specification (a model, a step, a
 * state, a bound, a threat), so it is stable while the statement and the
 * model are, and a changed model shows as obligations added and removed, by
 * name. A statement that owes one test of a kind has an empty key.
 *
 * What each kind owes is §10.1's table, read as follows (the rules are
 * written out in the package README, "The catalogue"):
 *
 *   rule             unit · functional · process <model>.<step> for each model
 *                    step it guards (or one process obligation on some path)
 *   refusal          functional <model>.<step> for each refusal out of state it
 *                    gives (or one functional obligation)
 *   fund movement    unit limits · unit rounding · functional · example ·
 *                    balance <model>.<step> for each model step it guards
 *   authority        functional holder · functional other-caller
 *   setting          unit at-low · unit past-low · unit at-high · unit past-high ·
 *                    functional delay · deploy value
 *   never            invariant · abuse <threat> for each threat it is against
 *   always possible  path · functional · walk
 *
 * A party that cannot exist at a place (the glossary's "Where | Cannot be |
 * Ruled out by" table, owner decision 2026-12-09) owes no refusal test there:
 * such a test would prove the place, not the party. The catalogue drops those
 * obligations and owes one `cannot <place>.<parties>` per row instead, under
 * the first statement the row cites: a test that none of the row's parties
 * can be brought into being at that place.
 *
 * A statement cited by the rows of two models also owes a joint path
 * (`process joint.<a>+<b>`), since neither model's own paths reach it. Text in
 * **Tests owed** beyond "the defaults for a <kind>" is one more obligation,
 * `extra`, carrying that text; a **Tests owed** that does not name the
 * defaults owes that text alone.
 *
 * Each lifecycle model owes its paths (§10.3, items 1 to 6): every step from
 * every state that allows it, every step from every state that does not,
 * every pair of steps that may follow one another, every route to an end
 * state that repeats no state, every value of every dimension on every step
 * that moves funds, and every pair of values of two dimensions on the other
 * steps. Those are the path runner's, and carry the model's name in place of
 * a statement id.
 */
import { ANY_ROLE, ID_RE, QUALIFIER_ONLY, citedIds, STRANGER, THREAT_ID_RE, glossaryOf, modelDomain, readHoldsThrough, readPartyEntry, readRefusedFor, refusedFrom, rowParties } from './parse.mjs';

const STATEMENT_ID = /^[A-Z]{3}-\d{3}$/;

/** A short, stable key part: lower case, words joined by hyphens, no articles in front. */
export function slug(text) {
  return String(text)
    .toLowerCase()
    .replace(/['’]s\b/g, 's')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/^(a|an|the) /, '')
    .replace(/ /g, '-');
}

// Every statement a text cites, a range expanded to each id in it.
const ids = (text) => citedIds(text);
const threats = (text) => [...String(text).matchAll(THREAT_ID_RE)].map((m) => m[0]);

/** The extra text of a **Tests owed** part, and whether it names the defaults. */
export function testsOwed(s) {
  const text = (s.parts['Tests owed'] ?? '').replace(/\s+/g, ' ').trim();
  // "the defaults for a rule", then optionally ", and <more>", "; <more>" or
  // an owed reference "(APP owed: …)", which is kept as the extra text.
  const m = /^the defaults for an? ([a-z ]+?)\s*(?=[,.;(]|$)[,;]?\s*(?:and\s+)?(.*)$/i.exec(text);
  if (!m) return { defaults: false, extra: text.replace(/\.$/, '') };
  return { defaults: true, extra: m[2].replace(/\.$/, '').trim() };
}

/**
 * Split a dimension's values: by semicolons where there are any, else by
 * commas. The values are prose ("An open offer's, a loan's collateral, …").
 */
export function dimensionValues(cell) {
  const sep = cell.includes(';') ? ';' : ',';
  return cell.split(sep).map((v) => v.trim().replace(/^(or|and) /, '').replace(/\.$/, '')).filter(Boolean);
}

const modelKey = (m) => slug(m.name);

/** Where each statement is cited in the models: steps it guards, refusals it gives, dimensions it names. */
function citations(models) {
  const at = new Map();
  const add = (id, entry) => {
    if (!at.has(id)) at.set(id, []);
    at.get(id).push(entry);
  };
  for (const m of models) {
    for (const r of m.steps) for (const id of ids(r['Guarded by'])) add(id, { model: m, kind: 'step', row: r });
    for (const r of m.refusals) for (const id of ids(r['Refused by'])) add(id, { model: m, kind: 'refusal', row: r, parties: rowParties(r['Refused by'], id) });
    for (const r of m.dimensions) for (const id of ids(r['Named by'])) add(id, { model: m, kind: 'dimension', row: r });
  }
  return at;
}

const uniq = (xs) => [...new Set(xs)];

/**
 * An obligation the statement's form does not yet split into its cases. It is
 * listed with its tests but never counted as carried: one test would otherwise
 * stand for every case.
 */
export const NOT_SPLIT_PARTIES = 'parties not split';
export const NOT_SPLIT_ALWAYS = 'states and conditions not split';
export const NOT_SPLIT_STATES = 'states not split';
export const notSplit = (o) => (o.note ?? '').match(/(parties|states and conditions|states) not split/)?.[0] ?? '';

/**
 * The glossary parties other than an authority's holder, by short name; null
 * when the glossary lists no parties or none of them is the holder named in
 * **Held by:**.
 */
export function otherCallers(s, parties) {
  if (!parties.length) return null;
  let held = ` ${String(s.parts?.['Held by'] ?? '').toLowerCase()} `;
  // The longest names are read first and blanked once read, so "the guard's
  // owner" names the guard's owner and not a vault's owner as well.
  const names = parties
    .flatMap((p) => [p.party, p.short, p.short.replace(/-/g, ' ')].filter(Boolean).map((n) => ({ p, n: n.toLowerCase() })))
    .sort((a, b) => b.n.length - a.n.length);
  const holders = new Set();
  for (const { p, n } of names) {
    const re = new RegExp(`(^|[^a-z'-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z'-])`, 'g');
    if (re.test(held)) {
      holders.add(p.short);
      held = held.replace(re, (m, pre) => `${pre}${' '.repeat(m.length - pre.length)}`);
    }
  }
  if (!holders.size) return null;
  // A lender or a borrower is also the holder of that side's position, and the
  // holder of a side is that side's lender or borrower: neither is an other caller.
  const sides = ['lender', 'borrower'].filter((x) => holders.has(x) || (holders.has('holder') && held.includes(x)));
  if (sides.length) {
    holders.add('holder');
    for (const x of sides) holders.add(x);
  }
  // With "Role on": the other callers are the parties whose role is on the same
  // thing as the holder's, and a stranger. A party whose role is on anything
  // ("any": a caller, a sender) is no other caller of its own, nor is a party
  // named only with a qualifier.
  const byShort = new Map(parties.map((p) => [p.short, p]));
  const roles = new Set([...holders].map((h) => byShort.get(h)?.roleOn).filter((r) => r && r !== ANY_ROLE));
  const sameThing = (p) => (p.roleOn == null || !roles.size ? true : p.short === STRANGER || roles.has(p.roleOn));
  return parties
    .filter((p) => !holders.has(p.short) && !QUALIFIER_ONLY.has(p.short) && (p.short === STRANGER || p.roleOn !== ANY_ROLE) && sameThing(p))
    .map((p) => p.short);
}

/** The obligations one statement owes. */
export function statementObligations(s, cited = [], glossary = { parties: [], qualifiers: [], conditions: [] }) {
  const out = [];
  const owe = (kind, key = '', note = '') => out.push({ id: s.id, kind, key, note, file: s.file, line: s.line });
  const stepKeys = uniq(cited.filter((c) => c.kind === 'step').map((c) => `${modelKey(c.model)}.${slug(c.row.Step)}`));
  // A refusal owes one test from each state its step runs from (§10.1):
  // the states are the model's own rows for that step, so a step that runs
  // from Open and from Locked owes two refusal tests, not one. A row that
  // names the state it is refused from ("From Open: …") owes its test from
  // that state alone: the refusal is the state itself, which no row runs from.
  // A row may scope the statement's parties to those of its own step
  // ("PLT-060 for flagged owner; flagged destination"): `scope` then holds
  // their keys for that step's keys, and the statement's whole list stands
  // for every other.
  const scope = new Map();
  const partyKey = (e) => (glossary.parties.length ? readPartyEntry(e, glossary).key ?? slug(e) : slug(e));
  const refusalKeys = uniq(
    cited
      .filter((c) => c.kind === 'refusal')
      .flatMap((c) => {
        const named = refusedFrom(c.row['Refused by']);
        const from = named ? [named] : uniq(c.model.steps.filter((r) => r.Step === c.row.Step).map((r) => r.From));
        const at = `${modelKey(c.model)}.`;
        const keys = from.length ? from.map((f) => `${at}${slug(f)}.${slug(c.row.Step)}`) : [`${at}${slug(c.row.Step)}`];
        if (c.parties) for (const k of keys) scope.set(k, uniq([...(scope.get(k) ?? []), ...c.parties.map(partyKey)]));
        return keys;
      }),
  );
  // …and, where the statement lists the parties it is refused for, one from
  // each state for each of them (design decision 2026-11-28).
  // A party's key: the glossary entry with its spaces as hyphens ("flagged
  // owner" is flagged-owner); "anyone but …" expands from the glossary's
  // "Role on"; before the glossary lists parties, each entry's slug.
  // "**Refused for:** anyone." is a refusal that does not turn on who asks (a
  // pause, an amount, a bound): no party split, and nothing left to split.
  const refused = s.kind === 'refusal' ? readRefusedFor(s.parts?.['Refused for'], glossary, slug) : { anyone: false, keys: [] };
  const anyone = refused.anyone;
  const parties = refused.keys;
  const perParty = (k) => {
    const of = scope.get(k) ?? parties;
    return of.length ? of.map((p) => `${k}.${p}`) : [k];
  };
  const unsplit = s.kind === 'refusal' && !parties.length && !anyone ? NOT_SPLIT_PARTIES : '';
  const { defaults, extra } = testsOwed(s);
  if (defaults) {
    switch (s.kind) {
      case 'rule':
        owe('unit');
        owe('functional');
        if (stepKeys.length) for (const k of stepKeys) owe('process', k);
        else owe('process', '', 'on at least one path');
        break;
      case 'refusal':
        {
          const note = ['refused, and nothing changed', unsplit].filter(Boolean).join('; ');
          if (refusalKeys.length) {
            for (const k of refusalKeys.flatMap(perParty)) owe('functional', k, note);
            // A party every citing row scopes out is still owed its own test
            // (the glossary: each entry owes one), on a step of its own.
            const met = new Set(refusalKeys.flatMap((k) => scope.get(k) ?? parties));
            for (const p of parties) if (!met.has(p)) owe('functional', p, note);
          }
          else if (parties.length) for (const p of parties) owe('functional', p, note);
          else owe('functional', '', note);
        }
        break;
      case 'fund movement':
        owe('unit', 'limits');
        owe('unit', 'rounding');
        owe('functional');
        owe('example', '', 'the worked examples');
        if (stepKeys.length) for (const k of stepKeys) owe('balance', k, 'every balance, every step of every path that takes it');
        else owe('balance', '', 'every balance, every step of every path that takes it');
        break;
      case 'authority':
        owe('functional', 'holder');
        {
          // Each other kind of caller is every glossary party but the holder.
          const others = otherCallers(s, glossary.parties);
          if (others) for (const p of others) owe('functional', `other-caller.${p}`, 'refused');
          else owe('functional', 'other-caller', 'each other kind of caller, refused');
        }
        break;
      case 'setting':
        for (const k of ['at-low', 'past-low', 'at-high', 'past-high']) owe('unit', k);
        owe('functional', 'delay');
        owe('deploy', 'value', 'the deployed value is the table\'s');
        break;
      case 'never':
        owe('invariant', '', 'held through random walks');
        for (const t of uniq(threats(s.parts.Against ?? ''))) owe('abuse', t);
        break;
      case 'always possible':
        {
          // Each condition its **Holds through:** names owes a functional test
          // and a path. Its starting states are prose ("From") until they name
          // a model's states, so the keys stop at the condition and stay open
          // ("states not split"); with no list, nothing is split.
          const { keys: held, steps } = readHoldsThrough(s.parts?.['Holds through'], glossary, slug);
          const by = (c) => (steps[c] ? ` by ${steps[c]}` : '');
          if (held.length) {
            for (const c of held) owe('path', c, `from every state it names, through ${c}${by(c)}, to the outcome it promises; ${NOT_SPLIT_STATES}`);
            for (const c of held) owe('functional', c, `from each of those states, through ${c}${by(c)}; ${NOT_SPLIT_STATES}`);
          } else {
            owe('path', '', `from every state it names to the outcome it promises; ${NOT_SPLIT_ALWAYS}`);
            owe('functional', '', `from each of those states under every condition it holds through; ${NOT_SPLIT_ALWAYS}`);
          }
        }
        owe('walk', '', 'after every step of the random walks, the promised step would still succeed');
        break;
      default:
        break;
    }
  }
  if (extra) owe('extra', '', extra);
  const models = uniq(cited.filter((c) => c.kind !== 'dimension').map((c) => modelKey(c.model))).sort();
  if (models.length > 1) owe('process', `joint.${models.join('+')}`, 'one path through both lives');
  return out;
}

/** The most routes one model may owe before the catalogue refuses it. */
export const ROUTE_LIMIT = 5000;

/**
 * Every simple route from the start state to an end state, as row-key lists.
 * A model with more routes than the limit is refused, never cut short, so the
 * catalogue cannot list part of what is owed as if it were all of it.
 */
export function routes(m, limit = ROUTE_LIMIT) {
  const out = [];
  const keys = rowKeys(m.steps);
  const walk = (state, seen, path) => {
    if (m.ends.includes(state) && path.length) {
      out.push(path);
      if (out.length > limit) throw new Error(`canonical-spec catalogue: the model "${m.name}" (${m.file} line ${m.line}) has more than ${limit} routes from its start to an end state; split the model`);
    }
    for (const r of m.steps) {
      if (r.From !== state || seen.has(r.To)) continue;
      walk(r.To, new Set([...seen, r.To]), [...path, keys.get(r)]);
    }
  };
  if (m.start) walk(m.start, new Set([m.start]), []);
  return out;
}

/**
 * One key for each row of a step table, used by every obligation that names
 * a row (step, pair, route, dimension): "<from>.<step>", and where two rows
 * share a state and a step, each of them with its party, then its guarding
 * statements, so no two rows ever share a key.
 */
export function rowKeys(rows) {
  const by = (f) => {
    const n = new Map();
    for (const r of rows) n.set(f(r), (n.get(f(r)) ?? 0) + 1);
    return n;
  };
  const base = (r) => `${slug(r.From)}.${slug(r.Step)}`;
  const withWho = (r) => `${base(r)}.${slug(r.Who ?? '')}`;
  // The guards as written (a range by its two ends), so a key stays short.
  const withGuard = (r) => `${withWho(r)}.${[...String(r['Guarded by'] ?? '').matchAll(ID_RE)].map((m) => m[0]).join('+').toLowerCase()}`;
  const nBase = by(base);
  const nWho = by(withWho);
  const keys = new Map();
  const used = new Map();
  for (const r of rows) {
    let k = nBase.get(base(r)) === 1 ? base(r) : nWho.get(withWho(r)) === 1 ? withWho(r) : withGuard(r);
    const n = (used.get(k) ?? 0) + 1;
    used.set(k, n);
    if (n > 1) k = `${k}.${n}`;
    keys.set(r, k);
  }
  return keys;
}

/** The paths a lifecycle model owes the runner (§10.3 items 1 to 6). */
export function modelObligations(m, fundIds = new Set()) {
  const name = `model:${modelKey(m)}`;
  const out = [];
  const owe = (kind, key, note = '') => out.push({ id: name, kind, key, note, file: m.file, line: m.line });
  const keys = rowKeys(m.steps);
  const rowKey = (r) => keys.get(r);
  // 1. Every step from every state that allows it.
  for (const r of m.steps) owe('step', rowKey(r));
  // 2. Every step from every state that does not.
  const stepNames = uniq(m.steps.map((r) => r.Step));
  for (const step of stepNames) {
    for (const state of m.states) {
      if (m.steps.some((r) => r.Step === step && r.From === state)) continue;
      owe('refused', `${slug(state)}.${slug(step)}`);
    }
  }
  // 3. Every pair of steps that may follow one another.
  for (const a of m.steps) for (const b of m.steps) if (b.From === a.To) owe('pair', `${rowKey(a)}>${rowKey(b)}`);
  // 4. Every end state by every route that repeats no state.
  for (const route of routes(m)) owe('route', route.join('>'));
  // 5. Every value of every dimension on every step that moves funds.
  const moves = m.steps.filter((r) => ids(r['Guarded by']).some((id) => fundIds.has(id)));
  for (const r of moves) for (const d of m.dimensions) for (const v of dimensionValues(d.Values)) owe('dimension', `${rowKey(r)}.${slug(d.Dimension)}=${slug(v)}`);
  // 6. On each other step, every pair of values of two dimensions at least
  // once: keyed by the step's row, so one step's pairs never stand for another's.
  for (const r of m.steps.filter((x) => !moves.includes(x))) {
    for (let i = 0; i < m.dimensions.length; i++) {
      for (let j = i + 1; j < m.dimensions.length; j++) {
        const a = m.dimensions[i];
        const b = m.dimensions[j];
        for (const va of dimensionValues(a.Values)) for (const vb of dimensionValues(b.Values)) owe('dimension-pair', `${rowKey(r)}.${slug(a.Dimension)}=${slug(va)},${slug(b.Dimension)}=${slug(vb)}`);
      }
    }
  }
  return out;
}

/** The full obligation id, as a tag names it: "VLT-125 functional lien.bind". */
export const obligationId = (o) => [o.id, o.kind, o.key].filter(Boolean).join(' ');

/**
 * The glossary's places where a role cannot exist, read against the models
 * and the statements. Each row resolves to a place, its parties' keys, the
 * statement that owes its one test (the first the row cites) and a matcher
 * for the refusal tests it rules out. Rows that do not resolve are reported in
 * `errors` and rule nothing out.
 *
 * A place is "<model>: <state>" (every step refused from that state),
 * "<model>: <state>, <step>" (that step alone), or the id of a refusal no
 * model cites (its tests keyed by party alone).
 */
export function readImpossible(glossary, models, statements) {
  const rows = [];
  const errors = [];
  const byId = new Map(statements.filter((s) => !s.held).map((s) => [s.id, s]));
  const fail = (r, message) => errors.push({ file: r.file, line: r.line, message: `"${r.where}": ${message}` });
  const seen = new Map();
  const inModels = citations(models);
  for (const r of glossary.impossible ?? []) {
    const where = r.where.trim();
    let place;
    if (STATEMENT_ID.test(where)) {
      const s = byId.get(where);
      if (!s) { fail(r, `${where} is not a statement of the checked set`); continue; }
      if (s.kind !== 'refusal') { fail(r, `${where} is a ${s.kind}; a place by id is a refusal`); continue; }
      const citing = uniq((inModels.get(where) ?? []).map((c) => c.model.name));
      if (citing.length) { fail(r, `${where} is cited by the model${citing.length > 1 ? 's' : ''} ${citing.map((x) => `"${x}"`).join(', ')}; name the place as "<model>: <state>" there, for a place by id is a refusal no model cites`); continue; }
      place = { key: where.toLowerCase(), matches: (o, party) => o.id === where && o.kind === 'functional' && o.key === party };
    } else {
      const m = /^(.+?):\s*([^,]+?)(?:,\s*(.+))?$/.exec(where);
      const model = m && models.find((x) => x.name.toLowerCase() === m[1].trim().toLowerCase());
      if (!model) { fail(r, 'names no model; a place is "<model>: <state>", "<model>: <state>, <step>" or a refusal\'s id'); continue; }
      const state = model.states.find((x) => x.toLowerCase() === m[2].trim().toLowerCase());
      if (!state) { fail(r, `the model "${model.name}" has no state "${m[2].trim()}"`); continue; }
      const step = m[3] ? model.steps.find((x) => x.Step.toLowerCase() === m[3].trim().toLowerCase())?.Step : null;
      if (m[3] && !step) { fail(r, `the model "${model.name}" has no step "${m[3].trim()}"`); continue; }
      const key = [modelKey(model), slug(state), step && slug(step)].filter(Boolean).join('.');
      place = {
        key,
        matches: (o, party) => {
          if (o.kind !== 'functional' || !o.key.startsWith(`${key}.`)) return false;
          const rest = o.key.slice(key.length + 1).split('.');
          return step ? rest.length === 1 && rest[0] === party : rest.length === 2 && rest[1] === party;
        },
      };
    }
    const entries = r.cannot.split(';').map((e) => e.trim().replace(/\.$/, '')).filter(Boolean);
    if (!entries.length) { fail(r, 'names no party'); continue; }
    const read = entries.map((e) => readPartyEntry(e, glossary));
    const bad = read.filter((x) => x.error);
    if (bad.length) { for (const x of bad) fail(r, x.error); continue; }
    const parties = read.map((x) => x.key);
    const cited = citedIds(r.by);
    if (!cited.length) { fail(r, 'cites no statement that rules it out'); continue; }
    if (!byId.has(cited[0])) { fail(r, `its first statement, ${cited[0]}, is not a statement of the checked set; that statement owes the row's test`); continue; }
    const twice = parties.find((p) => (seen.get(place.key) ?? []).includes(p) || parties.indexOf(p) !== parties.lastIndexOf(p));
    if (twice) { fail(r, `${twice} is named twice for this place`); continue; }
    seen.set(place.key, [...(seen.get(place.key) ?? []), ...parties]);
    rows.push({ ...r, place, parties, owner: cited[0], cited, key: `${place.key}.${parties.join('+')}` });
  }
  return { rows, errors };
}

/**
 * Drops from `entries` ({statement, obligations}[]) every refusal test the
 * rows rule out, and adds each row's one `cannot` test to the statement that
 * owes it. Records on each row, per party, the obligation ids it dropped.
 */
export function applyImpossible(entries, rows) {
  const dropped = new Set();
  for (const r of rows) {
    r.drops = r.parties.map((party) => {
      const ids = [];
      for (const e of entries) for (const o of e.obligations) if (r.place.matches(o, party)) { ids.push(obligationId(o)); dropped.add(o); }
      return { party, ids };
    });
  }
  for (const e of entries) e.obligations = e.obligations.filter((o) => !dropped.has(o));
  const byId = new Map(entries.map((e) => [e.statement.id, e]));
  for (const r of rows) {
    const owner = byId.get(r.owner);
    if (owner) owner.obligations.push({ id: r.owner, kind: 'cannot', key: r.key, note: `${r.parties.length === 1 ? `no ${r.parties[0]}` : `none of ${r.parties.join(', ')}`} can be brought into being here (${r.cited.join(', ')})`, file: r.file, line: r.line });
  }
}

/** Each statement's obligations, after the places where a role cannot exist. */
function statementEntries(parsed) {
  const statements = parsed.flatMap((p) => p.statements).filter((s) => !s.held);
  const models = parsed.flatMap((p) => p.models);
  const at = citations(models);
  const glossary = glossaryOf(parsed);
  const entries = statements.map((s) => ({ statement: s, obligations: statementObligations(s, at.get(s.id) ?? [], glossary) }));
  const impossible = readImpossible(glossary, models, statements);
  applyImpossible(entries, impossible.rows);
  return { statements, models, entries, impossible };
}

/**
 * What the folder check reports on the places where a role cannot exist:
 * every row that does not resolve, and every party a row names that rules out
 * no test (a stale or misplaced entry).
 */
export function impossibleFindings(parsed) {
  const { impossible } = statementEntries(parsed);
  const out = [...impossible.errors];
  for (const r of impossible.rows) {
    for (const d of r.drops) if (!d.ids.length) out.push({ file: r.file, line: r.line, message: `"${r.where}": no refusal owes a test for ${d.party} there, so the entry rules nothing out` });
  }
  return out;
}

/**
 * Every obligation of the parsed files, grouped by domain code. Held
 * statements are left out: they are kept in the private records, and so are
 * the tests that answer them.
 */
export function catalogue(parsed) {
  const { statements, models, entries } = statementEntries(parsed);
  const fundIds = new Set(statements.filter((s) => s.kind === 'fund movement').map((s) => s.id));
  const domains = new Map();
  const into = (code, file) => {
    if (!domains.has(code)) domains.set(code, { code, file, statements: [], models: [] });
    return domains.get(code);
  };
  for (const e of entries) into(e.statement.code, e.statement.file).statements.push(e);
  // A model belongs to the domain of the statements beside it, or, in a file
  // of its own, to the domain most of its guards come from (the check's rule).
  for (const m of models) {
    const code = modelDomain(m, statements) ?? 'UNKNOWN';
    const d = into(code, statements.find((s) => s.code === code)?.file ?? m.file);
    d.models.push({ model: m, obligations: modelObligations(m, fundIds) });
  }
  return domains;
}

const esc = (t) => String(t).replace(/[\\|]/g, '\\$&');

/** One domain's catalogue page. Deterministic: same specification, same bytes. */
export function renderDomain(d, sourceName) {
  const all = [...d.statements.flatMap((x) => x.obligations), ...d.models.flatMap((x) => x.obligations)];
  const byKind = new Map();
  for (const o of all) byKind.set(o.kind, (byKind.get(o.kind) ?? 0) + 1);
  const lines = [
    `# Test catalogue: ${sourceName}`,
    '',
    '<!-- Generated by packages/canonical-spec/bin/catalogue.mjs from the statements and the models. Do not edit: run it with --write. -->',
    '',
    `Every test the ${d.code} statements and models owe, one row per obligation. A test names the`,
    'obligation it satisfies by its id: `@custom:spec <id>` on a contract test, or `[<id>]` at the',
    'start of a test title elsewhere. The design is CanonicalSpecDesign section 10.',
    '',
    `${d.statements.length} statements and ${d.models.length} models owe ${all.length} obligations:`,
    [...byKind.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${n} ${k}`).join(', ') + '.',
    '',
    '## Statements',
    '',
    '| Obligation | Note |',
    '| --- | --- |',
  ];
  for (const { obligations } of d.statements) for (const o of obligations) lines.push(`| \`${obligationId(o)}\` | ${esc(o.note)} |`);
  for (const { model, obligations } of d.models) {
    lines.push('', `## Model: ${model.name}`, '', `Owed to the path runner: ${obligations.length} obligations.`, '', '| Obligation |', '| --- |');
    for (const o of obligations) lines.push(`| \`${obligationId(o)}\` |`);
  }
  return `${lines.join('\n')}\n`;
}

#!/usr/bin/env node
/**
 * The function comment standard (#3951, CanonicalSpecDesign §13).
 *
 * A party who calls the contracts without the app has a function's comment
 * and little else. So every function anyone can call carries a comment with
 * eight parts, each a tag in the compiler's own documentation output (devdoc
 * and userdoc, which resolve `@inheritdoc`):
 *
 *   Purpose         @notice
 *   Inputs          @param, one for each input: its unit and its allowed range
 *   Before calling  @custom:requires   what must already be true ("nothing" when nothing)
 *   Result          @return for each output, and @custom:emits naming the event
 *                   that confirms it ("none" for a call that emits nothing)
 *   Refusals        @custom:refusals   the error catalogue's names, space-separated
 *   Preview         @custom:preview    the read-only function to call first, by
 *                   name (any overload) or by full ABI signature (that one), or
 *                   "none: <why>" (the action is then on the gap list)
 *   Statement       @custom:statement  the id(s) it implements, or the owed form
 *                   "(OFR owed: what is missing)"
 *   Example         @custom:example    placed by a tool from the specification's
 *                   worked example; "owed" until that section has its examples
 *
 * Three kinds of function, by who can call them:
 *   - an ACTION: state-changing and callable by some party (anyone, a holder,
 *     a role). All eight parts.
 *   - a VIEW: read-only. Purpose, inputs, result (@return) and statement. A
 *     public variable's getter owes its purpose and statement (its inputs are
 *     unnamed, so they cannot carry @param).
 *   - PLATFORM-ONLY: state-changing, and its gate admits only the platform
 *     itself: a test of `msg.sender` against `address(this)` and nothing else,
 *     read from the AST wherever the gate reader found the caller test, or a
 *     gate the standard's file names (a contract the platform deploys, called
 *     only by the Diamond's address). Purpose only, plus a statement where
 *     one applies.
 *
 * ── What it refuses ──────────────────────────────────────────────────────
 *
 *   - a function in an ENFORCED path that lacks a part: the refactor's new
 *     code is written to the standard from the start. The standard's file
 *     names those paths; the code that ships today is in none of them, so a
 *     batch change or a facet split is not held up, and its missing parts are
 *     counted and printed instead (the refactor replaces that code whole);
 *   - on any contract: a statement id that is not in the folder, is retired,
 *     or is a held id (public text never carries one); a refusal that is not
 *     in the error catalogue or that this entry cannot raise (errorRaisers);
 *     a preview that names no read-only function the caller can reach; an
 *     event that is not declared; an example that is not "owed" (no worked
 *     example exists to place yet, and an example is never typed);
 *   - an enforced path that holds no shipped contract (a typo enforces nothing);
 *   - a preview gap list (`contracts/preview-gaps.json`) that is stale.
 *
 * An @param naming an input that does not exist never reaches this check:
 * the compiler refuses it ("Documented parameter not found").
 *
 * Not yet compared, and said so: an input's unit and range against the input
 * table (#3950) and an example's figures against the worked example (#3949).
 * Neither source exists yet; each comparison lands with its source.
 *
 * Comments are not deployed code, so none of this costs a facet room, and
 * the review ledger's hash leaves comments out, so a changed comment reopens
 * no review.
 *
 * CLI: node contracts/script/check-function-comments.mjs [--check | --write] [--out <dir>] [--list <Contract>]
 *   --check  refuse on any finding, or a stale gap list (the default)
 *   --write  rewrite the gap list, then check
 *   --out    read artifacts already built with `forge build --force --ast`
 *            (default: the measured-delivery build the pre-deploy gate makes)
 *   --list   print every function of one contract with its kind and missing parts
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, REPO_ROOT, FACETS_FILE } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR, loadOneJobBuild } from './check-measured-delivery.mjs';
import { gateOf, indexNodes } from './check-permissionless-steps.mjs';
import { parseFile, recordEntries } from '../../packages/canonical-spec/src/parse.mjs';

export const STANDARD_FILE = join(CONTRACTS_DIR, 'function-comments.json');
export const GAPS_FILE = join(CONTRACTS_DIR, 'preview-gaps.json');
export const SPEC_DIR = join(REPO_ROOT, 'docs', 'CanonicalSpec');
const CATALOGUE_FILE = join(REPO_ROOT, 'packages', 'contracts', 'src', 'errorCatalogue.json');
const RAISERS_FILE = join(REPO_ROOT, 'packages', 'contracts', 'src', 'errorRaisers.json');

/** The custom tags of the standard, as devdoc keys. */
export const TAGS = {
  requires: 'custom:requires',
  emits: 'custom:emits',
  refusals: 'custom:refusals',
  preview: 'custom:preview',
  statement: 'custom:statement',
  example: 'custom:example',
};

/** Ids 900 to 999 of a domain are held: public text never carries one. */
export const HELD_FROM = 900;
const ID = /^[A-Z]{3}-\d{3}$/;
const OWED = /^\(([A-Z]{3}) owed: [^)]+\)$/;
const MIN_REASON = 20;

// ─── Reading the build ───────────────────────────────────────────────────

function canonicalType(ts) {
  return ts
    .replace(/ (memory|calldata|storage)( pointer| ref)?/g, '')
    .replace(/^contract /, 'contract:')
    .replace(/^enum /, 'enum:')
    .replace(/^struct /, 'struct:')
    .replace(/ payable$/, '');
}

const unwrapTuple = (e) => (e?.nodeType === 'TupleExpression' && e.components?.length === 1 ? unwrapTuple(e.components[0]) : e);
const isMsgSender = (e) => {
  e = unwrapTuple(e);
  return e?.nodeType === 'MemberAccess' && e.memberName === 'sender' && e.expression?.nodeType === 'Identifier' && e.expression.name === 'msg';
};
const isThis = (e) => {
  e = unwrapTuple(e);
  if (e?.nodeType === 'Identifier' && e.name === 'this') return true;
  return e?.nodeType === 'FunctionCall' && e.kind === 'typeConversion' && e.arguments?.length === 1 && isThis(e.arguments[0]);
};
/** `msg.sender <op> address(this)`, either way round, and nothing else in the condition. */
const selfCompare = (cond, op) => {
  cond = unwrapTuple(cond);
  return (
    cond?.nodeType === 'BinaryOperation' &&
    cond.operator === op &&
    ((isMsgSender(cond.leftExpression) && isThis(cond.rightExpression)) || (isMsgSender(cond.rightExpression) && isThis(cond.leftExpression)))
  );
};
const revertsAt = (b) =>
  b?.nodeType === 'RevertStatement' ||
  (b?.nodeType === 'ExpressionStatement' && b.expression?.nodeType === 'FunctionCall' && b.expression.expression?.name === 'revert') ||
  (b?.nodeType === 'Block' && revertsAt(b.statements?.[0]));

/**
 * Whether a function or modifier body holds a gate that admits ONLY the
 * contract itself: `if (msg.sender != address(this)) revert ...` or
 * `require(msg.sender == address(this), ...)`, with no other caller admitted
 * in the same condition. A test that also admits someone else (`... && msg.sender
 * != owner`) is not self-only.
 */
export function holdsSelfTest(def) {
  let hit = false;
  const visit = (n) => {
    if (hit || !n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    if (n.nodeType === 'IfStatement' && !n.falseBody && revertsAt(n.trueBody) && selfCompare(n.condition, '!=')) hit = true;
    if (n.nodeType === 'FunctionCall' && n.expression?.name === 'require' && selfCompare(n.arguments?.[0], '==')) hit = true;
    for (const [k, v] of Object.entries(n)) if (k !== 'nodeType' && v && typeof v === 'object') visit(v);
  };
  visit(def?.body);
  return hit;
}

/**
 * Whether a function's gate admits only the contract itself, read from where
 * its caller test sits: the last named step of the gate chain the gate reader
 * gives (`modifier onlyX → _checkX → caller test` names `_checkX`), or the
 * function itself when the test is inline. Every definition of that name must
 * hold the self test, so a shared name never lends one its meaning.
 */
export function selfOnlyGate(fn, gate, defsByName) {
  if (!gate || !gate.endsWith('caller test')) return false;
  const steps = gate.split(' → ').slice(0, -1).map((st) => st.replace(/^modifier /, ''));
  if (!steps.length) return holdsSelfTest(fn);
  const defs = defsByName.get(steps[steps.length - 1]) ?? [];
  return defs.length > 0 && defs.every(holdsSelfTest);
}

/**
 * Every external or public function of each named contract, views included,
 * and every public state variable's getter, inherited ones too (an override
 * hides what it overrides). Pure over the ASTs. `receive` / `fallback` carry
 * no comment of this kind and are left out.
 *
 * @returns {{contract, name, selector, key, view, getter, params: string[], returns: string[], gate?: string, selfOnly: boolean, file}[]}
 */
export function callableFunctions(units, names, byId = indexNodes(units)) {
  const contracts = new Map();
  for (const u of units) {
    if (typeof u.absolutePath !== 'string' || !u.absolutePath.startsWith('src/')) continue;
    for (const n of u.nodes ?? []) if (n.nodeType === 'ContractDefinition') contracts.set(n.name, { node: n, file: u.absolutePath });
  }
  const defsByName = new Map();
  for (const n of byId.values()) {
    if (n.nodeType !== 'FunctionDefinition' && n.nodeType !== 'ModifierDefinition') continue;
    if (!defsByName.has(n.name)) defsByName.set(n.name, []);
    defsByName.get(n.name).push(n);
  }
  const out = [];
  const missing = [];
  for (const name of names) {
    const found = contracts.get(name);
    if (!found) {
      missing.push(name);
      continue;
    }
    const c = found.node;
    const bySelector = new Map();
    for (const baseId of c.linearizedBaseContracts ?? [c.id]) {
      for (const n of byId.get(baseId)?.nodes ?? []) {
        // A public state variable is a getter anyone can call.
        const getter = n.nodeType === 'VariableDeclaration' && n.stateVariable && n.visibility === 'public' && n.functionSelector;
        if (!getter) {
          if (n.nodeType !== 'FunctionDefinition' || n.kind !== 'function' || !n.implemented) continue;
          if (n.visibility !== 'external' && n.visibility !== 'public') continue;
        }
        if (!bySelector.has(n.functionSelector)) bySelector.set(n.functionSelector, n);
      }
    }
    for (const fn of bySelector.values()) {
      if (fn.nodeType === 'VariableDeclaration') {
        // A getter's inputs (mapping keys, array indexes) are unnamed and
        // cannot carry @param; its comment owes its purpose and statement.
        out.push({ contract: name, name: fn.name, selector: fn.functionSelector, key: `${name}.${fn.name}`, view: true, getter: true, params: [], returns: [], gate: undefined, selfOnly: false, file: found.file });
        continue;
      }
      const view = fn.stateMutability === 'view' || fn.stateMutability === 'pure';
      const types = (fn.parameters?.parameters ?? []).map((p) => canonicalType(p.typeDescriptions?.typeString ?? '?'));
      const gate = view ? undefined : gateOf(fn, byId, c.linearizedBaseContracts);
      out.push({
        contract: name,
        name: fn.name,
        selector: fn.functionSelector,
        key: `${name}.${fn.name}(${types.join(',')})`,
        view,
        getter: false,
        params: (fn.parameters?.parameters ?? []).map((p) => p.name),
        returns: (fn.returnParameters?.parameters ?? []).map((p, i) => p.name || `_${i}`),
        gate,
        selfOnly: selfOnlyGate(fn, gate, defsByName),
        file: found.file,
      });
    }
  }
  return { functions: out, missing };
}

/**
 * The devdoc and userdoc of one contract's artifact, keyed by selector, with
 * each selector's ABI signature. A public variable's dev tags sit under the
 * devdoc's `stateVariables`, by name; its notice under the userdoc's methods.
 */
export function readDocs(outDir, file, contract) {
  const path = join(outDir, basename(file), `${contract}.json`);
  const art = JSON.parse(readFileSync(path, 'utf8'));
  const ids = art.methodIdentifiers ?? {};
  const dev = art.metadata?.output?.devdoc?.methods ?? {};
  const vars = art.metadata?.output?.devdoc?.stateVariables ?? {};
  const user = art.metadata?.output?.userdoc?.methods ?? {};
  const bySelector = new Map();
  for (const [sig, sel] of Object.entries(ids)) {
    const fnName = sig.slice(0, sig.indexOf('('));
    bySelector.set(sel, { sig, dev: dev[sig] ?? vars[fnName] ?? {}, user: user[sig] ?? {} });
  }
  const events = new Set((art.abi ?? []).filter((e) => e.type === 'event').map((e) => e.name));
  return { bySelector, events };
}

// ─── The standard ────────────────────────────────────────────────────────

/** The tags one function's comment carries, normalised. */
export function tagsOf(doc = { dev: {}, user: {} }) {
  const dev = doc.dev ?? {};
  const s = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : undefined);
  const tags = {
    notice: s(doc.user?.notice),
    params: Object.fromEntries(Object.entries(dev.params ?? {}).map(([k, v]) => [k, s(v)])),
    returns: Object.fromEntries(Object.entries(dev.returns ?? {}).map(([k, v]) => [k, s(v)])),
  };
  for (const [part, tag] of Object.entries(TAGS)) tags[part] = s(dev[tag]);
  return tags;
}

/** A function's kind: action, view or platform-only. */
export function kindOf(fn, platformOnlyGates) {
  if (fn.view) return 'view';
  if (fn.selfOnly) return 'platform';
  if (fn.gate && platformOnlyGates.some((g) => fn.gate.split(' → ').some((step) => step === g || step === `modifier ${g}`))) return 'platform';
  return 'action';
}

/** The parts the comment lacks, by the function's kind. */
export function missingParts(fn, kind, tags) {
  const missing = [];
  if (!tags.notice) missing.push('purpose');
  if (kind === 'platform') return missing;
  if (fn.getter) {
    if (!tags.statement) missing.push('statement');
    return missing;
  }
  for (const p of fn.params) if (p && !tags.params[p]) missing.push(`input ${p}`);
  for (const [i, r] of fn.returns.entries()) {
    // devdoc keys an unnamed output by position.
    if (!tags.returns[r] && !tags.returns[`_${i}`]) missing.push(`result ${r}`);
  }
  if (!tags.statement) missing.push('statement');
  if (kind === 'view') return missing;
  if (!tags.requires) missing.push('before calling');
  if (!tags.emits) missing.push('result event');
  if (!tags.refusals) missing.push('refusals');
  if (!tags.preview) missing.push('preview');
  if (!tags.example) missing.push('example');
  return missing;
}

/**
 * What the comment states that is wrong, on any contract, enforced or not.
 * `ctx`: { statements: Set, retired: Set, errors: Map(name → Set(selector)),
 *          raisable: Set(selector) for this entry, views: Set(name), events: Set(name) }.
 */
export function wrongParts(fn, tags, ctx) {
  const wrong = [];
  if (tags.statement) {
    for (const v of tags.statement.match(/\([A-Z]{3} owed: [^)]+\)|\S+/g) ?? []) {
      if (OWED.test(v)) continue;
      if (!ID.test(v)) {
        wrong.push(`statement "${v.slice(0, 40)}" is neither an id nor the owed form "(XXX owed: what)"`);
        continue;
      }
      if (Number(v.slice(4)) >= HELD_FROM) wrong.push('statement cites a held id (900 to 999), which public text never carries');
      else if (ctx.retired.has(v)) wrong.push(`statement ${v} is retired`);
      else if (!ctx.statements.has(v)) wrong.push(`statement ${v} is not in docs/CanonicalSpec`);
    }
  }
  if (tags.refusals && tags.refusals !== 'none') {
    for (const name of tags.refusals.split(' ')) {
      const sels = ctx.errors.get(name);
      if (!sels) wrong.push(`refusal ${name} is not in the error catalogue`);
      else if (![...sels].some((sel) => ctx.raisable.has(sel))) wrong.push(`refusal ${name} is not one this entry can raise (errorRaisers.json)`);
    }
  } else if (tags.refusals === 'none' && ctx.raisable.size > 0) {
    wrong.push('refusals says none, but this entry can raise errors (errorRaisers.json)');
  }
  if (tags.preview) {
    if (tags.preview.startsWith('none:')) {
      if (tags.preview.slice(5).trim().length < MIN_REASON) wrong.push(`preview "none:" needs its reason (at least ${MIN_REASON} characters)`);
    } else if (!ctx.views.has(tags.preview)) {
      // A bare name matches any read-only overload; a signature must match one exactly.
      wrong.push(`preview ${tags.preview} is not a read-only function a caller can reach${tags.preview.includes('(') ? ' (by that signature)' : ''}`);
    }
  }
  if (tags.emits && tags.emits !== 'none') {
    for (const name of tags.emits.split(' ')) if (!ctx.events.has(name)) wrong.push(`event ${name} is not declared`);
  }
  if (tags.example && tags.example !== 'owed') {
    wrong.push('an example is placed by a tool from the worked examples (#3949), never typed; write "owed" until then');
  }
  if (tags.requires === '') wrong.push('before calling is empty; write "nothing" when nothing must be true');
  return wrong;
}

/** Whether a gap list entry is owed: an action whose preview is missing or "none". */
export const previewGap = (kind, tags) => kind === 'action' && (!tags.preview || tags.preview.startsWith('none:'));

// ─── The standard's file ─────────────────────────────────────────────────

/**
 *   {
 *     "platformOnlyGates": ["onlyDiamondInternal", ...],  // gate steps that admit only the platform
 *     "enforcedPaths": ["src/<dir>/", ...]                  // source paths written to the standard
 *   }
 */
export function standardFileProblems(doc) {
  const problems = [];
  if (!Array.isArray(doc.platformOnlyGates) || !doc.platformOnlyGates.every((g) => typeof g === 'string' && g)) {
    problems.push('platformOnlyGates must be a list of gate names');
  }
  if (!Array.isArray(doc.enforcedPaths) || !doc.enforcedPaths.every((p) => typeof p === 'string' && p.startsWith('src/'))) {
    problems.push('enforcedPaths must be a list of source paths under src/');
  }
  return problems;
}

/** Whether a source file is in an enforced path. */
export const enforced = (file, paths) => paths.some((p) => file === p || file.startsWith(p.endsWith('/') ? p : `${p}/`));

/** The functions an enforced path holds that lack a part, and enforced paths that hold nothing. */
export function enforcementProblems(rows, paths) {
  const problems = [];
  for (const p of paths) {
    if (!rows.some((r) => enforced(r.fn.file, [p]))) problems.push(`enforced path ${p} holds no shipped contract`);
  }
  for (const r of rows) {
    if (r.missing.length && enforced(r.fn.file, paths)) problems.push(`${r.fn.key}: lacks ${r.missing.join(', ')}`);
  }
  return problems;
}

// ─── The canonical folder ────────────────────────────────────────────────

/** The statement ids the folder states, and those its record retires. */
export function folderStatements(dir = SPEC_DIR) {
  const statements = new Set();
  const retired = new Set();
  if (!existsSync(dir)) return { statements, retired };
  const read = (sub) => {
    const d = join(dir, sub);
    if (!existsSync(d)) return [];
    return readdirSync(d).filter((f) => f.endsWith('.md')).map((f) => parseFile(join(sub, f), readFileSync(join(d, f), 'utf8')));
  };
  for (const p of read('')) for (const s of p.statements ?? []) statements.add(s.id);
  for (const p of read('record')) for (const r of recordEntries(p).retired) retired.add(r.id);
  return { statements, retired };
}

// ─── Run ─────────────────────────────────────────────────────────────────

export function evaluate({ functions, docsOf, standard, folder, catalogue, raisers }) {
  const errors = new Map();
  for (const [sel, e] of Object.entries(catalogue.errors ?? {})) {
    if (!errors.has(e.name)) errors.set(e.name, new Set());
    errors.get(e.name).add(sel);
  }
  const raisableBy = new Map();
  for (const [sel, entries] of Object.entries(raisers.raisers ?? {})) {
    for (const entry of entries) {
      const key = entry.replace(/\(0x[0-9a-f]{8}\)$/, '');
      const fnSel = entry.match(/\((0x[0-9a-f]{8})\)$/)?.[1];
      const k = `${key}#${fnSel}`;
      if (!raisableBy.has(k)) raisableBy.set(k, new Set());
      raisableBy.get(k).add(sel);
    }
  }
  // A facet's preview is any view the Diamond routes; a standalone contract's is
  // its own. Each is named by its bare name or by its full ABI signature.
  const viewNames = (f) => {
    const sig = docsOf(f.contract)?.bySelector.get(f.selector)?.sig;
    return sig ? [f.name, sig] : [f.name];
  };
  const facetViews = new Set(functions.filter((f) => f.view && standard.facets.has(f.contract)).flatMap(viewNames));
  const ownViews = new Map();
  for (const f of functions) {
    if (!f.view) continue;
    if (!ownViews.has(f.contract)) ownViews.set(f.contract, new Set());
    for (const v of viewNames(f)) ownViews.get(f.contract).add(v);
  }
  const facetEvents = new Set();
  for (const c of standard.facets) for (const e of docsOf(c)?.events ?? []) facetEvents.add(e);

  const rows = [];
  for (const fn of functions) {
    const docs = docsOf(fn.contract);
    const tags = tagsOf(docs?.bySelector.get(fn.selector));
    const kind = kindOf(fn, standard.platformOnlyGates);
    const missing = missingParts(fn, kind, tags);
    const isFacet = standard.facets.has(fn.contract);
    const wrong = wrongParts(fn, tags, {
      statements: folder.statements,
      retired: folder.retired,
      errors,
      raisable: raisableBy.get(`${fn.contract}.${fn.name}#0x${fn.selector}`) ?? new Set(),
      views: isFacet ? facetViews : ownViews.get(fn.contract) ?? new Set(),
      events: isFacet ? facetEvents : docs?.events ?? new Set(),
    });
    rows.push({ fn, kind, tags, missing, wrong });
  }
  return rows;
}

/** The preview gap list: every action that names no preview, with the reason when it gives one. */
export function renderGaps(rows) {
  const gaps = {};
  for (const r of rows.filter((r) => previewGap(r.kind, r.tags)).sort((a, b) => (a.fn.key < b.fn.key ? -1 : 1))) {
    gaps[r.fn.key] = r.tags.preview ? r.tags.preview.slice(5).trim() : 'no preview named';
  }
  return (
    JSON.stringify(
      {
        _readme:
          'GENERATED by contracts/script/check-function-comments.mjs --write (#3951). Every action a party can take whose comment names no read-only preview: a gap for the refactor. Do not edit.',
        count: Object.keys(gaps).length,
        gaps,
      },
      null,
      2,
    ) + '\n'
  );
}

export function main(argv = process.argv.slice(2)) {
  const write = argv.includes('--write');
  const outIdx = argv.indexOf('--out');
  const outDir = outIdx >= 0 ? argv[outIdx + 1] : BUILD_OUT_DIR;
  const listIdx = argv.indexOf('--list');
  const listOnly = listIdx >= 0 ? argv[listIdx + 1] : null;

  const manifest = JSON.parse(readFileSync(FACETS_FILE, 'utf8'));
  const names = [...manifest.facets, ...(manifest.standalone ?? [])];
  const { units, problems: buildProblems } = loadOneJobBuild(outDir);
  if (buildProblems.length) {
    for (const p of buildProblems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const { functions, missing } = callableFunctions(units, names);
  if (missing.length) {
    console.error(`  ✗ not found in the build: ${missing.join(', ')}`);
    return 1;
  }
  const fileOf = new Map(functions.map((f) => [f.contract, f.file]));
  const docCache = new Map();
  const docsOf = (c) => {
    if (!docCache.has(c)) docCache.set(c, fileOf.has(c) ? readDocs(outDir, fileOf.get(c), c) : null);
    return docCache.get(c);
  };
  const doc = JSON.parse(readFileSync(STANDARD_FILE, 'utf8'));
  const fileProblems = standardFileProblems(doc);
  if (fileProblems.length) {
    for (const p of fileProblems) console.error(`  ✗ contracts/function-comments.json: ${p}`);
    return 1;
  }
  const standard = { ...doc, facets: new Set(manifest.facets) };
  const rows = evaluate({
    functions,
    docsOf,
    standard,
    folder: folderStatements(),
    catalogue: JSON.parse(readFileSync(CATALOGUE_FILE, 'utf8')),
    raisers: JSON.parse(readFileSync(RAISERS_FILE, 'utf8')),
  });

  if (listOnly) {
    for (const r of rows.filter((r) => r.fn.contract === listOnly)) {
      console.log(`${r.fn.key} [${r.kind}]${r.missing.length ? ` missing: ${r.missing.join(', ')}` : ' meets the standard'}`);
      for (const w of r.wrong) console.log(`    ✗ ${w}`);
    }
    return 0;
  }

  const problems = [];
  for (const r of rows) for (const w of r.wrong) problems.push(`${r.fn.key}: ${w}`);
  problems.push(...enforcementProblems(rows, doc.enforcedPaths));

  const gaps = renderGaps(rows);
  if (write) writeFileSync(GAPS_FILE, gaps);
  else if (!existsSync(GAPS_FILE) || readFileSync(GAPS_FILE, 'utf8') !== gaps) {
    problems.push('contracts/preview-gaps.json is stale: run node contracts/script/check-function-comments.mjs --write');
  }

  const total = rows.length;
  const below = rows.filter((r) => r.missing.length).length;
  console.log(`  function comments: ${total - below} of ${total} functions meet the standard; ${JSON.parse(gaps).count} action(s) on the preview gap list`);
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log('  ✓ no comment states something wrong, and every enforced path meets the standard');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();

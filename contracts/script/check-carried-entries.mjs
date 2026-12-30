#!/usr/bin/env node
/**
 * check-carried-entries.mjs — every entry point that takes a carried value is
 * callable only by the Diamond itself (#3851, same-call loan creation).
 *
 * While a loan is being agreed, the offer and the fill's figures travel from
 * one step to the next as values instead of being written to storage and read
 * back. The steps that take such a value trust it: loan creation opens a loan
 * on the figures it is handed. So an entry point whose parameters include a
 * carried value must refuse every caller but the Diamond, or anyone could
 * hand it figures no rule ever checked. The carried types are:
 *
 *   - every struct declared in src/libraries/LibCarried.sol (the one file the
 *     design puts them in, so a carried type declared elsewhere is a defect
 *     the review catches, and this check names the file it keys on);
 *   - the offer itself, `LibVaipakam.Offer`, which loan creation and the
 *     book's record writer take whole.
 *
 * ── What counts as Diamond-only ───────────────────────────────────────────
 *
 * The function's FIRST statement is `if (msg.sender != address(this)) revert
 * …;` (either operand order), with no modifier before it that could run code
 * first, other than the listed read-only and pause modifiers. Read from the
 * compiler's syntax tree, never from the source text. Views count as entry
 * points too: a view that takes a carried value answers a question about
 * figures nobody checked, so it is held to the same rule.
 *
 * ── The one door to loan creation ─────────────────────────────────────────
 *
 * Loan creation takes the offer and the fill as carried values from ONE
 * caller, the accept every route runs through, and it asks the rule for the
 * loan's assets itself ({OPENING}). A second caller, or a loan creation that
 * no longer asks, fails here: a new route opens its loan through the accept
 * and so cannot skip what the accept and loan creation ask.
 *
 * The check also fails when LibCarried.sol is not among the compiled sources
 * (it would see nothing) and when no entry takes a carried value at all (the
 * keying has broken).
 *
 * CLI: node contracts/script/check-carried-entries.mjs [--out <dir>]
 *   --out  read artifacts already built with `forge build --force --ast`
 *          (default: the measured-delivery build, out-measured-delivery/)
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { FACETS_FILE, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';

/** The one file carried types are declared in. */
export const CARRIED_FILE = 'src/libraries/LibCarried.sol';
/** Carried types declared outside that file, by their solc canonical name. */
export const EXTRA_CARRIED = new Set(['LibVaipakam.Offer']);
/** Modifiers that may stand before the gate: they run no caller-chosen code. */
export const HARMLESS_MODIFIERS = new Set(['whenNotPaused']);

/** Loan creation, its one caller, and the question it asks itself. */
export const OPENING = {
  step: 'LoanFacet.initiateLoan',
  callers: ['OfferAcceptFacet._initiateLoan'],
  asks: 'requireOpeningAssets',
};

function walk(node, visit) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit);
    return;
  }
  if (typeof node.nodeType === 'string') visit(node);
  for (const [k, v] of Object.entries(node)) if (k !== 'nodeType' && v && typeof v === 'object') walk(v, visit);
}

/** The canonical names (`Lib.Struct`) of every carried struct. Pure. */
export function carriedTypes(units) {
  const out = new Set(EXTRA_CARRIED);
  for (const u of units) {
    if (u.absolutePath !== CARRIED_FILE) continue;
    walk(u, (n) => {
      if (n.nodeType === 'StructDefinition' && n.canonicalName) out.add(n.canonicalName);
    });
  }
  return out;
}

/** Whether a solc type string names a carried struct (also inside an array). */
export function namesCarried(typeString, carried) {
  const m = /struct ([A-Za-z0-9_.]+)/.exec(typeString ?? '');
  return Boolean(m && carried.has(m[1]));
}

const isMsgSender = (e) =>
  e?.nodeType === 'MemberAccess' && e.memberName === 'sender' && e.expression?.nodeType === 'Identifier' && e.expression.name === 'msg';

const isAddressThis = (e) =>
  e?.nodeType === 'FunctionCall' &&
  e.kind === 'typeConversion' &&
  (e.arguments ?? []).length === 1 &&
  e.arguments[0]?.nodeType === 'Identifier' &&
  e.arguments[0].name === 'this';

/** Whether `stmt` is `if (msg.sender != address(this)) revert …;`. Pure. */
export function isDiamondGate(stmt) {
  if (stmt?.nodeType !== 'IfStatement' || stmt.falseBody) return false;
  const c = stmt.condition;
  if (c?.nodeType !== 'BinaryOperation' || c.operator !== '!=') return false;
  const sides = [c.leftExpression, c.rightExpression];
  if (!(sides.some(isMsgSender) && sides.some(isAddressThis))) return false;
  let body = stmt.trueBody;
  if (body?.nodeType === 'Block') {
    if ((body.statements ?? []).length !== 1) return false;
    body = body.statements[0];
  }
  return body?.nodeType === 'RevertStatement';
}

/**
 * Every external or public function of the named contracts (inherited ones
 * included) whose parameters take a carried type, with whether it is
 * Diamond-only. Pure over the ASTs.
 */
export function carriedEntries(units, names) {
  const carried = carriedTypes(units);
  const byId = new Map();
  for (const u of units) walk(u, (n) => typeof n.id === 'number' && byId.set(n.id, n));
  const contracts = new Map();
  for (const u of units) {
    if (typeof u.absolutePath !== 'string' || !u.absolutePath.startsWith('src/')) continue;
    for (const n of u.nodes ?? []) if (n.nodeType === 'ContractDefinition') contracts.set(n.name, n);
  }
  const out = [];
  const missing = [];
  for (const name of names) {
    const c = contracts.get(name);
    if (!c) {
      missing.push(name);
      continue;
    }
    const seen = new Set();
    for (const baseId of c.linearizedBaseContracts ?? [c.id]) {
      for (const fn of byId.get(baseId)?.nodes ?? []) {
        if (fn.nodeType !== 'FunctionDefinition' || fn.kind !== 'function' || !fn.implemented) continue;
        if (fn.visibility !== 'external' && fn.visibility !== 'public') continue;
        if (seen.has(fn.functionSelector)) continue;
        seen.add(fn.functionSelector);
        const params = fn.parameters?.parameters ?? [];
        const types = params.map((p) => p.typeDescriptions?.typeString ?? '');
        if (!types.some((t) => namesCarried(t, carried))) continue;
        const mods = (fn.modifiers ?? []).map((m) => m.modifierName?.name ?? '?');
        const first = fn.body?.statements?.[0];
        out.push({
          key: `${name}.${fn.name}`,
          diamondOnly: isDiamondGate(first) && mods.every((m) => HARMLESS_MODIFIERS.has(m)),
          modifiers: mods,
        });
      }
    }
  }
  return { entries: out, missing, carried };
}

/**
 * Every function in src/ that names loan creation (a call or its selector),
 * and whether loan creation still asks the rule for the loan's assets. Pure.
 */
export function loanOpeners(units, opening = OPENING) {
  const name = opening.step.split('.')[1];
  const callers = new Set();
  let asks = false;
  for (const u of units) {
    if (typeof u.absolutePath !== 'string' || !u.absolutePath.startsWith('src/')) continue;
    for (const c of u.nodes ?? []) {
      if (c.nodeType !== 'ContractDefinition') continue;
      for (const fn of c.nodes ?? []) {
        if (fn.nodeType !== 'FunctionDefinition') continue;
        const key = `${c.name}.${fn.name}`;
        walk(fn.body, (n) => {
          const named = n.nodeType === 'MemberAccess' ? n.memberName : n.nodeType === 'Identifier' ? n.name : undefined;
          if (named === name) callers.add(key);
          if (key === opening.step && named === opening.asks) asks = true;
        });
      }
    }
  }
  return { callers: [...callers].sort(), asks };
}

/** Problems with who opens a loan. Pure. */
export function openersVerdict({ callers, asks }, opening = OPENING) {
  const problems = [];
  for (const c of callers) {
    if (!opening.callers.includes(c)) {
      problems.push(`${c} calls ${opening.step}: open the loan through the accept (${opening.callers.join(', ')}), which every route runs`);
    }
  }
  for (const c of opening.callers) if (!callers.includes(c)) problems.push(`${c} is listed as the caller of ${opening.step} but no longer calls it`);
  if (!asks) problems.push(`${opening.step} does not ask ${opening.asks}: every new loan's assets are checked there`);
  return problems;
}

/** Problems with the entries found. Pure. */
export function verdict({ entries, missing, carried }) {
  const problems = [];
  if (carried.size <= EXTRA_CARRIED.size) problems.push(`no struct found in ${CARRIED_FILE} — the check would key on nothing`);
  for (const m of missing) problems.push(`contract ${m} is in diamond-facets.json but not among the compiled sources`);
  if (!entries.length) problems.push('no entry point takes a carried value — the keying has broken');
  for (const e of entries) {
    if (!e.diamondOnly) {
      problems.push(
        `${e.key} takes a carried value but is not Diamond-only: open its body with ` +
          '`if (msg.sender != address(this)) revert …;`' +
          (e.modifiers.length ? ` (modifiers before it: ${e.modifiers.join(', ')})` : ''),
      );
    }
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-carried-entries: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  let build;
  try {
    build = loadBuild(outDir);
  } catch (e) {
    console.error(`  ✗ cannot read ${outDir}: ${e.message} — run check-measured-delivery.mjs first, or pass --out`);
    return 1;
  }
  if (build.problems.length) {
    for (const p of build.problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const units = [...build.units.values()];
  if (!units.some((u) => u.absolutePath === CARRIED_FILE)) {
    console.error(`  ✗ ${CARRIED_FILE} is not among the compiled sources — the check would see nothing`);
    return 1;
  }
  const names = JSON.parse(readFileSync(FACETS_FILE, 'utf8')).facets;
  const found = carriedEntries(units, names);
  const problems = [...verdict(found), ...openersVerdict(loanOpeners(units))];
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(
    `  ✓ every entry point taking a carried value is Diamond-only (${found.entries.length} entries: ` +
      `${found.entries.map((e) => e.key).join(', ')})`,
  );
  console.log(`  ✓ ${OPENING.step} has one caller, ${OPENING.callers[0]}, and asks ${OPENING.asks} itself`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}

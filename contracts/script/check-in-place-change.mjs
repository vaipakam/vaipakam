#!/usr/bin/env node
/**
 * check-in-place-change.mjs — a script that changes deployed code in place
 * runs only on a local node or a local fork.
 *
 * A live network, main or test, takes new contract code by a fresh deploy.
 * The one rule for that is `InPlaceChange.requireLocal` in
 * `contracts/script/lib/InPlaceChange.sol`. This check keeps a script from
 * changing deployed code without asking it.
 *
 * What changes deployed code: a Diamond cut, a proxy upgrade, a new vault
 * code version, or a new adapter template ({CHANGES}, by function name, and
 * by selector or signature in a literal).
 *
 * The rule, over the parser's AST of every `.sol` file under script/: a public
 * or external function of a contract that can reach one of those, through the
 * script's own functions, its bases', its modifiers' and the script
 * libraries', must first run `InPlaceChange.requireLocal(...)`. "First" is
 * read statement by statement: the call, or a call to a function that opens
 * with it the same way, is a plain statement of the body, before any statement
 * that reaches a change. A call inside an `if`, a loop or a `try` does not
 * count, because it may not run. Naming `X.diamondCut.selector` as the
 * argument of a `facetAddress(...)` read is a read, not a change.
 *
 * The entries in {EXEMPT} build a NEW Diamond, or one that never leaves the
 * simulation; each is listed with its reason, by contract, so a contract
 * inheriting from one is still checked for its own functions.
 *
 * The shell half: a line of a script under script/ that names one of the
 * changes as a call signature is a finding outside {SHELL_EXEMPT}.
 *
 * The AST is the parser's, through check-signer-seam.mjs's `parse`: names are
 * resolved by name, within the contract and its bases, and `Lib.fn` within
 * the script libraries. Overloads of one name are taken together: any of them
 * reaching a change counts, and all of them must ask the rule.
 *
 * CLI: node contracts/script/check-in-place-change.mjs [--solc <path>]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, SCRIPT_DIR, findSolc, parse, scriptSources } from './check-signer-seam.mjs';

/** The rule's one home and the call that asks it. */
export const HOME = 'script/lib/InPlaceChange.sol';
export const RULE = { library: 'InPlaceChange', fn: 'requireLocal' };

/** Functions that change code already deployed, with their selectors. */
export const CHANGES = new Map([
  ['diamondCut', '0x1f931c1c'],
  ['upgradeTo', '0x3659cfe6'],
  ['upgradeToAndCall', '0x4f1ef286'],
  ['upgradeAndCall', '0x9623609d'],
  ['registerVersion', null],
  ['registerSecurityVersion', null],
  ['proposeCurrentVersion', null],
  ['executeCurrentVersion', null],
  ['proposeRevoke', null],
  ['executeRevoke', null],
  ['guardianRevokeVersion', null],
  ['upgradeAdapterImplementation', null],
  ['upgradeAggregatorAdapter', null],
]);
const SELECTORS = new Set([...CHANGES.values()].filter(Boolean));
const SIGNATURE = new RegExp(`\\b(${[...CHANGES.keys()].join('|')})\\(`);

/** Contracts whose own entries are outside the rule, each with why. */
export const EXEMPT = [
  {
    path: 'script/DeployDiamond.s.sol',
    contract: 'DeployDiamond',
    reason: 'The fresh deploy: it cuts the Diamond it has just created in the same run.',
  },
  {
    path: 'script/e2e/DeployE2EFixture.s.sol',
    contract: 'DeployE2EFixture',
    reason: 'The same fresh deploy on the e2e suite\'s bare local Anvil; it refuses any chain id but 31337.',
  },
  {
    path: 'script/SlippageCensusPreDeploy.s.sol',
    contract: 'SlippageCensusPreDeploy',
    reason: 'A read-only census: it builds its own Diamond inside the simulation and broadcasts nothing.',
  },
];

/** Shell scripts that may name a change, each with why. */
export const SHELL_EXEMPT = [
  {
    path: 'script/rehearse-partial-refresh.sh',
    reason: 'Rehearses a refresh on the local Anvil it starts itself (chain id 31337).',
  },
];

const isNode = (n) => n && typeof n === 'object' && typeof n.nodeType === 'string';

function children(node) {
  const out = [];
  for (const v of Object.values(node)) {
    if (Array.isArray(v)) out.push(...v.filter((x) => x && typeof x === 'object'));
    else if (v && typeof v === 'object') out.push(v);
  }
  return out;
}

/** The function a call names: `f(...)`, `super.f(...)`, `Lib.f(...)`. */
export function callee(call) {
  let e = call && call.expression;
  while (e && e.nodeType === 'FunctionCallOptions') e = e.expression;
  if (!e) return undefined;
  if (e.nodeType === 'Identifier') return { fn: e.name };
  if (e.nodeType === 'MemberAccess' && e.expression && e.expression.nodeType === 'Identifier') {
    return { on: e.expression.name, fn: e.memberName };
  }
  if (e.nodeType === 'MemberAccess') return { on: '?', fn: e.memberName };
  return undefined;
}

/** A read of a change's selector: the argument of `facetAddress(...)`. */
function isRouteRead(node) {
  return node.nodeType === 'FunctionCall' && callee(node)?.fn === 'facetAddress';
}

function literalChange(node) {
  if (node.nodeType !== 'Literal') return undefined;
  if (typeof node.value !== 'string') return undefined;
  const v = node.value;
  if (node.kind === 'number' && SELECTORS.has(v.toLowerCase())) return v;
  if (node.kind === 'string') return SIGNATURE.exec(v)?.[1];
  if (node.kind === 'hexString' && SELECTORS.has(`0x${v.toLowerCase().slice(0, 8)}`)) return v;
  return undefined;
}

/** Every contract in `asts`, with its bases, functions and constants. Pure. */
export function contractsIn(asts) {
  const out = [];
  for (const [path, ast] of asts) {
    for (const n of ast.nodes || []) {
      if (n.nodeType !== 'ContractDefinition') continue;
      const nodes = n.nodes || [];
      out.push({
        path,
        name: n.name,
        kind: n.contractKind,
        bases: (n.baseContracts || []).map((b) => b.baseName.name || b.baseName.pathNode?.name).filter(Boolean),
        functions: nodes.filter((x) => x.nodeType === 'FunctionDefinition'),
        modifiers: nodes.filter((x) => x.nodeType === 'ModifierDefinition'),
        constants: nodes.filter((x) => x.nodeType === 'VariableDeclaration' && x.value),
      });
    }
  }
  return out;
}

/** Findings over `asts`. Pure. */
export function verdict(asts, exempt = EXEMPT) {
  const all = contractsIn(asts);
  const byName = new Map();
  for (const c of all) byName.set(c.name, [...(byName.get(c.name) || []), c]);

  const lineage = (c, seen = new Set()) => {
    if (seen.has(c)) return [];
    seen.add(c);
    return [c, ...c.bases.flatMap((b) => (byName.get(b) || []).flatMap((x) => lineage(x, seen)))];
  };

  /** Definitions a call from inside `c` may reach. */
  const resolve = (c, to) => {
    const named = (contracts, fn) => contracts.flatMap((x) => [...x.functions, ...x.modifiers].filter((f) => f.name === fn).map((f) => ({ c, home: x, f })));
    if (!to.on || to.on === 'super') return named(lineage(c), to.fn);
    // `Lib.f` and `Base.f`; a call through a variable is another contract's.
    const libs = byName.get(to.on) || [];
    return libs.flatMap((lib) => named(lib.kind === 'library' ? [lib] : lineage(lib), to.fn).map((d) => ({ ...d, c: lib.kind === 'library' ? lib : c })));
  };

  const constantChange = (c, name) => {
    for (const x of lineage(c)) {
      for (const k of x.constants) {
        if (k.name === name && find(k.value, literalChange)) return name;
      }
    }
    return undefined;
  };

  /** Depth-first search that never enters a route read. */
  function find(node, test) {
    if (Array.isArray(node)) {
      for (const n of node) {
        const r = find(n, test);
        if (r) return r;
      }
      return undefined;
    }
    if (!node || typeof node !== 'object') return undefined;
    if (isNode(node)) {
      if (isRouteRead(node)) return undefined;
      const r = test(node);
      if (r) return r;
    }
    return find(children(node), test);
  }

  /** The change `node` reaches from inside `c`, by name, or undefined. */
  const reaches = (c, node, stack = new Set()) =>
    find(node, (n) => {
      const lit = literalChange(n);
      if (lit) return lit;
      if (n.nodeType === 'MemberAccess' && CHANGES.has(n.memberName)) return n.memberName;
      if (n.nodeType === 'Identifier') {
        const k = constantChange(c, n.name);
        if (k) return k;
      }
      const to = n.nodeType === 'FunctionCall' ? callee(n) : n.nodeType === 'ModifierInvocation' ? { fn: n.modifierName.name } : undefined;
      if (!to) return undefined;
      for (const d of resolve(c, to)) {
        if (stack.has(d.f)) continue;
        const r = reaches(d.c, [d.f.modifiers || [], d.f.body], new Set([...stack, d.f]));
        if (r) return r;
      }
      return undefined;
    });

  /** The call a plain statement makes, when it is nothing but that call. */
  const plainCall = (s) => {
    const e =
      s.nodeType === 'ExpressionStatement' ? s.expression : s.nodeType === 'Return' ? s.expression : s.nodeType === 'VariableDeclarationStatement' ? s.initialValue : undefined;
    const x = e && e.nodeType === 'Assignment' ? e.rightHandSide : e;
    return x && x.nodeType === 'FunctionCall' ? x : undefined;
  };

  const asksRule = (to) => to && to.on === RULE.library && to.fn === RULE.fn;

  /** TRUE when `f` runs the rule before anything that reaches a change. */
  const guarded = (c, f, stack = new Set()) => {
    if (!f.body || stack.has(f)) return false;
    const inner = new Set([...stack, f]);
    if (reaches(c, f.modifiers || [])) return false;
    for (const s of f.body.statements || []) {
      const call = plainCall(s);
      if (call) {
        const to = callee(call);
        if (asksRule(to)) return true;
        if (!reaches(c, call.arguments || [])) {
          const defs = to ? resolve(c, to) : [];
          if (defs.length && defs.every((d) => guarded(d.c, d.f, inner))) return true;
        }
      }
      if (s.nodeType === 'Block' && guarded(c, { body: s }, inner)) return true;
      if (reaches(c, s)) return false;
    }
    return false;
  };

  const findings = [];
  let checked = 0;
  for (const c of all) {
    if (c.kind !== 'contract') continue;
    if (exempt.some((e) => e.path === c.path && e.contract === c.name)) continue;
    // A base's entries are judged in the base, unless the base is exempt for
    // its own runs only; an override is this contract's own function.
    for (const f of c.functions) {
      const entry = f.visibility === 'external' || f.visibility === 'public' || f.kind === 'constructor' || f.kind === 'fallback' || f.kind === 'receive';
      if (!entry || !f.body) continue;
      const what = reaches(c, [f.modifiers || [], f.body], new Set([f]));
      if (!what) continue;
      checked++;
      if (!guarded(c, f)) findings.push({ path: c.path, what: `${c.name}.${f.name || f.kind} reaches ${what} without asking ${RULE.library}.${RULE.fn} first` });
    }
  }
  return { findings, checked };
}

/** Findings in one shell script's text. Pure. A `#` comment line is prose. */
export function shellFindingsIn(path, text, exempt = SHELL_EXEMPT) {
  if (exempt.some((e) => e.path === path)) return [];
  const findings = [];
  text.split('\n').forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    const m = SIGNATURE.exec(line);
    if (m) findings.push({ path: `${path}:${i + 1}`, what: `sends ${m[1]} from the shell, outside ${HOME}'s rule` });
  });
  return findings;
}

function shellSources() {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.sh')) out.push(relative(CONTRACTS_DIR, p).split(sep).join('/'));
    }
  };
  walk(SCRIPT_DIR);
  return out.sort();
}

/** Exemptions that name nothing, so a stale entry cannot linger. Pure. */
export function staleExemptions(asts, shells) {
  const all = contractsIn(asts);
  return [
    ...EXEMPT.filter((e) => !all.some((c) => c.path === e.path && c.name === e.contract)),
    ...SHELL_EXEMPT.filter((e) => !shells.includes(e.path)),
  ];
}

export function main(argv = process.argv.slice(2)) {
  let solc;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--solc' && argv[i + 1]) solc = argv[++i];
    else {
      console.error(`check-in-place-change: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  solc ||= findSolc();
  if (!solc) {
    console.error('  ✗ no solc found for this tree — run `forge build --skip test` once, or pass --solc');
    return 1;
  }
  const files = scriptSources();
  let parsed;
  try {
    parsed = parse(files, solc);
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return 1;
  }
  const problems = [...parsed.errors, ...files.filter((f) => !parsed.asts.has(f)).map((f) => `no AST for ${f}`)];
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  const shells = shellSources();
  const { findings, checked } = verdict(parsed.asts);
  for (const sh of shells) findings.push(...shellFindingsIn(sh, readFileSync(join(CONTRACTS_DIR, sh), 'utf8')));
  for (const e of staleExemptions(parsed.asts, shells)) findings.push({ path: e.path, what: 'is exempt but names nothing — remove the exemption' });
  if (checked === 0) findings.push({ path: HOME, what: 'no script was found to check — the reader no longer sees the in-place scripts' });
  for (const f of findings) console.error(`  ✗ ${f.path}: ${f.what}`);
  if (findings.length) return 1;
  console.log(`  ✓ ${files.length} script files: all ${checked} entries that change deployed code ask ${HOME} first`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();

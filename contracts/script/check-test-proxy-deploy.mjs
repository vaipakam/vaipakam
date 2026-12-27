#!/usr/bin/env node
/**
 * check-test-proxy-deploy.mjs — no test deploys a proxy with `new` (#2789,
 * #4314).
 *
 * A `new X(...)` compiles X's whole creation code into the contract that says
 * it, and into every test contract that inherits or constructs that one, where
 * viaIR optimizes it again per contract. For the proxies a test builds on every
 * setUp that cost compile time, and once a large test contract also carried
 * them it stopped compiling at all (solc's assembler refused the contract).
 * Tests deploy a proxy from its artifact instead:
 *
 *   ERC1967Proxy(payable(ArtifactDeploy.deploy(type(ERC1967Proxy).name, abi.encode(impl, data))))
 *
 * The rule, over the parser's AST of every `.sol` file under test/: no
 * NewExpression whose type is one of {PROXIES}, outside the {EXEMPT} files,
 * each listed with its reason. Comments are not in the AST,
 * so prose showing the old form is never a finding.
 *
 * The AST is the parser's (`settings.stopAfter: "parsing"`), from the solc
 * forge already installed for this tree, through check-signer-seam.mjs's
 * `parse`: the rule is about a name written in the source, so no type checking
 * is needed, and the parse takes seconds.
 *
 * CLI: node contracts/script/check-test-proxy-deploy.mjs [--solc <path>]
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, findSolc, parse } from './check-signer-seam.mjs';

export const TEST_DIR = join(CONTRACTS_DIR, 'test');

/** Proxy contracts a test must deploy from the artifact, never with `new`. */
export const PROXIES = new Set(['ERC1967Proxy', 'TransparentUpgradeableProxy']);

/**
 * Test files kept on `new`, each with why. Keep this short: each entry is a
 * test that still carries a proxy's creation code.
 */
export const EXEMPT = [
  {
    path: 'test/RewardBudgetE2ETest.t.sol',
    reason:
      'solc 0.8.29 raises "Tag too large for reserved space" on this contract when its proxies come from the artifact (it compiles with `new`); move it once the compiler or the contract changes.',
  },
];

/** Exempt entries that name no file, so a stale entry cannot linger. Pure. */
export function staleExemptions(files) {
  return EXEMPT.filter((e) => !files.includes(e.path));
}

/** Every `.sol` file under test/, as a contracts-relative POSIX path. */
export function testSources(dir = TEST_DIR) {
  const out = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.sol')) out.push(relative(CONTRACTS_DIR, p).split(sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

/** The contract name a NewExpression creates, or undefined. Pure. */
export function newTypeName(node) {
  const t = node && node.typeName;
  if (!t || t.nodeType !== 'UserDefinedTypeName') return undefined;
  const raw = (t.pathNode && t.pathNode.name) || t.name;
  if (typeof raw !== 'string') return undefined;
  const parts = raw.split('.');
  return parts[parts.length - 1];
}

function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Findings in one AST. Pure. `text` is the file's source, for line numbers. */
export function findingsIn(path, ast, text = '') {
  const findings = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(visit);
    if (node.nodeType === 'NewExpression') {
      const name = newTypeName(node);
      if (name && PROXIES.has(name)) {
        const at = Number(String(node.src || '0').split(':')[0]);
        findings.push({ path, line: lineOf(text, at), what: `new ${name}(...)` });
      }
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') visit(v);
  };
  visit(ast);
  return findings;
}

/** Every finding over `asts`, honouring {EXEMPT}. Pure. */
export function verdict(asts, sourceText = () => '') {
  const findings = [];
  for (const [path, ast] of asts) {
    if (EXEMPT.some((e) => e.path === path)) continue;
    findings.push(...findingsIn(path, ast, sourceText(path)));
  }
  return findings;
}

export function main(argv = process.argv.slice(2)) {
  let solc;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--solc' && argv[i + 1]) solc = argv[++i];
    else {
      console.error(`check-test-proxy-deploy: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  solc ||= findSolc();
  if (!solc) {
    console.error('  ✗ no solc found for this tree — run `forge build --skip test` once, or pass --solc');
    return 1;
  }
  const files = testSources();
  let parsed;
  try {
    parsed = parse(files, solc);
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return 1;
  }
  if (parsed.errors.length) {
    for (const e of parsed.errors) console.error(`  ✗ ${e}`);
    return 1;
  }
  const missing = files.filter((f) => !parsed.asts.has(f));
  if (missing.length) {
    for (const f of missing) console.error(`  ✗ no AST for ${f}`);
    return 1;
  }
  let fail = 0;
  for (const e of staleExemptions(files)) {
    console.error(`  ✗ exemption names no file: ${e.path} — remove it`);
    fail = 1;
  }
  const findings = verdict(parsed.asts, (p) => readFileSync(join(CONTRACTS_DIR, p), 'utf8'));
  for (const f of findings) {
    console.error(
      `  ✗ ${f.path}:${f.line} ${f.what} — deploy it from its artifact: ArtifactDeploy.deploy(type(X).name, abi.encode(...)) (#2789)`,
    );
  }
  if (findings.length) fail = 1;
  if (!fail) console.log(`  ✓ ${files.length} test files: no proxy is deployed with \`new\` (${EXEMPT.length} exempt with reason)`);
  return fail;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();

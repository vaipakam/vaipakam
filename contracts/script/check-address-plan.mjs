#!/usr/bin/env node
/**
 * check-address-plan.mjs — no planned contract's constructor or initializer
 * reads `msg.sender` (#4365).
 *
 * The contracts of `deployments/address-plan.json` are deployed through
 * AddressPlanFactory (CREATE3). Their constructor, and the initializer a
 * proxy row runs from its own constructor, see the factory's one-use proxy as
 * `msg.sender`, never the deploy key. A constructor that granted a role or
 * ownership to `msg.sender` would hand it to that throwaway contract, so this
 * check refuses any read of `msg.sender` (or `_msgSender()`) reachable from
 * one: the constructor and every base constructor, the initializer, the
 * modifiers they carry, and every function they call, followed through the
 * compiler's AST. A few reads are allowed, each listed with its reason: they
 * only name the caller in an event and bind nothing to it.
 *
 * It also holds the plan and this list together: every must-match row has an
 * entry below, and every entry a row.
 *
 * It reads the same AST build as the other source checks
 * (`out-measured-delivery/`, written by check-measured-delivery.mjs).
 *
 * CLI: node contracts/script/check-address-plan.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';

export const PLAN_FILE = join(CONTRACTS_DIR, 'deployments', 'address-plan.json');

/**
 * What runs at construction for each must-match plan row: [contract, function]
 * where function is `constructor` or an initializer's name. A proxy row lists
 * the proxy's constructor and the initializer it delegates to.
 */
export const ENTRY_POINTS = {
  VaipakamDiamond: [['VaipakamDiamond', 'constructor']],
  PositionNFT: [['PositionNFT', 'constructor']],
  VaultBeacon: [['VaultBeacon', 'constructor']],
  VaipakamTimelock: [['VaipakamTimelock', 'constructor']],
  VPFIToken: [
    ['ERC1967Proxy', 'constructor'],
    ['VPFIToken', 'initialize'],
    ['VPFIMirrorToken', 'initialize'],
  ],
  CcipMessenger: [
    ['ERC1967Proxy', 'constructor'],
    ['CcipMessenger', 'initialize'],
  ],
};

/**
 * Functions whose read of the caller binds nothing, keyed `Scope.function`,
 * with the reason. Each only names the caller in an event.
 */
export const ALLOWED = {
  'AccessControl._grantRole': "OpenZeppelin's RoleGranted event names the caller; the role goes to the account argument",
  'AccessControl._revokeRole': "OpenZeppelin's RoleRevoked event names the caller; nothing is bound to it",
  'AccessControlUpgradeable._grantRole': "OpenZeppelin's RoleGranted event names the caller; the role goes to the account argument",
  'AccessControlUpgradeable._revokeRole': "OpenZeppelin's RoleRevoked event names the caller; nothing is bound to it",
  'LibPausable.pause': "The Diamond is born paused; the Paused event names the caller (the factory's proxy at birth) and nothing is bound to it",
};

export function walk(node, visit, ancestors = []) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const n of node) walk(n, visit, ancestors);
    return;
  }
  visit(node, ancestors);
  const next = [...ancestors, node];
  for (const [k, v] of Object.entries(node)) {
    if (k === 'src' || k === 'typeDescriptions') continue;
    if (v && typeof v === 'object') walk(v, visit, next);
  }
}

/** Every node with an id, and every contract by name. Pure. */
export function indexUnits(units) {
  const byId = new Map();
  const contracts = new Map();
  for (const unit of units) {
    walk(unit, (n) => {
      if (typeof n.id === 'number') byId.set(n.id, n);
      if (n.nodeType === 'ContractDefinition' && !contracts.has(n.name)) contracts.set(n.name, n);
    });
  }
  return { byId, contracts };
}

/**
 * The reads of the caller reachable from `entry` ([contract, function]).
 * Returns one string per read, naming the path to it. Pure over `index`.
 */
export function callerReads(index, [contractName, fnName]) {
  const contract = index.contracts.get(contractName);
  if (!contract) return [`${contractName}: not among the compiled sources`];
  const starts = [];
  const bases = (contract.linearizedBaseContracts ?? [contract.id]).map((id) => index.byId.get(id)).filter(Boolean);
  for (const c of fnName === 'constructor' ? bases : [contract, ...bases]) {
    for (const part of c.nodes ?? []) {
      if (part.nodeType !== 'FunctionDefinition') continue;
      if (fnName === 'constructor' ? part.kind === 'constructor' : part.name === fnName) starts.push([c.name, part]);
    }
    // The arguments a contract passes to its bases' constructors run too.
    if (fnName === 'constructor') for (const b of c.baseContracts ?? []) if (b.arguments) starts.push([c.name, b]);
    if (fnName !== 'constructor' && starts.length) break;
  }
  if (!starts.length) return [`${contractName}.${fnName}: not found`];

  const reads = [];
  const seen = new Set();
  const visitFn = (label, node, path) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    const scope = index.byId.get(node.scope)?.name;
    if (ALLOWED[`${scope}.${node.name}`]) return;
    walk(node, (n) => {
      if (n.nodeType === 'MemberAccess' && n.memberName === 'sender' && n.expression?.nodeType === 'Identifier' && n.expression.name === 'msg') {
        reads.push(`${[...path, label].join(' -> ')}: reads msg.sender`);
        return;
      }
      const ref = n.referencedDeclaration ?? n.modifierName?.referencedDeclaration;
      if (typeof ref !== 'number') return;
      const target = index.byId.get(ref);
      if (!target || !['FunctionDefinition', 'ModifierDefinition'].includes(target.nodeType) || !target.body) return;
      visitFn(target.name || target.kind, target, [...path, label]);
    });
  };
  for (const [owner, node] of starts) visitFn(`${owner}.${node.name || node.kind || 'base arguments'}`, node, []);
  return reads;
}

/** Problems with the plan's must-match rows against {ENTRY_POINTS}. Pure. */
export function planProblems(plan, entryPoints = ENTRY_POINTS) {
  const problems = [];
  const rows = (plan.contracts ?? []).filter((r) => r.mustMatch).map((r) => r.label);
  for (const label of rows) if (!entryPoints[label]) problems.push(`${label}: a must-match plan row with no entry in ENTRY_POINTS — list what runs at its construction`);
  for (const label of Object.keys(entryPoints)) if (!rows.includes(label)) problems.push(`${label}: listed in ENTRY_POINTS but not a must-match plan row — remove the entry`);
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-address-plan: unknown argument ${argv[i]}`);
      return 2;
    }
  }
  const plan = JSON.parse(readFileSync(PLAN_FILE, 'utf8'));
  const problems = planProblems(plan);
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
  const index = indexUnits([...build.units.values()]);
  let checked = 0;
  for (const entries of Object.values(ENTRY_POINTS)) {
    for (const entry of entries) {
      problems.push(...callerReads(index, entry));
      checked++;
    }
  }
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ no planned contract reads msg.sender at construction (${checked} constructors and initializers, followed through every call)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}

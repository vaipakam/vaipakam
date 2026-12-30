#!/usr/bin/env node
/**
 * check-vault-creation.mjs — a user vault is made in ONE place, and a payment
 * never makes the payee's (VLT-034, #4302).
 *
 * `VaultFactoryFacet.getOrCreateUserVault` is that place: it refuses, by name,
 * a platform step that would make a vault for anyone but the wallet that sent
 * the step. A second place would make one around that refusal, so in src/ this
 * check fails on
 *   - a `new BeaconProxy` or a write to `<Storage>.userVaipakamVaults[...]`
 *     outside that function;
 *   - a use of `getOrCreateUserVault` through the Diamond outside
 *     `LibFacet.vaultOf`, the one route the facets share, unless the site is
 *     listed below with its reason. The factory's own internal calls are the
 *     function itself and pass.
 *
 * It reads the compiler's AST from the artifacts the measured-delivery guard
 * builds (`out-measured-delivery/`), like the loan-terms writer check.
 *
 * CLI: node contracts/script/check-vault-creation.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

const FACTORY_PATH = 'src/facets/VaultFactoryFacet.sol';
const ROUTE_PATH = 'src/libraries/LibFacet.sol';
/** The one function that makes a vault. */
export const FACTORY = `${FACTORY_PATH}:VaultFactoryFacet.getOrCreateUserVault`;
/** The one route facets and libraries reach it by. */
export const ROUTE = `${ROUTE_PATH}:LibFacet.vaultOf`;

/** Who else may name the function, and why. */
export const CALLERS = [
  {
    site: 'src/AggregatorAdapterImplementation.sol:AggregatorAdapterImplementation._addCommitted',
    reason: 'an outside contract asking the public step for its own vault',
  },
  {
    site: 'src/facets/RewardClaimFacet.sol:RewardClaimFacet._requireMayBePaid',
    reason: "the claimant's own claim makes their own vault, asked by a typed call because the route's assembly would withhold the memory guard the claim body needs",
  },
];

const isVaultMap = (n) => n?.nodeType === 'IndexAccess' && n.baseExpression?.nodeType === 'MemberAccess'
  && n.baseExpression.memberName === 'userVaipakamVaults';

/** Every problem in `units`. Pure over the ASTs; `sourceText` gives line numbers only. */
export function problemsOf(units, { callers = CALLERS, sourceText = () => undefined } = {}) {
  const problems = [];
  const seen = new Set();
  let made = 0;
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/')) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      const at = () => `${path}:${enclosingName(ancestors)}`;
      const line = () => {
        const l = lineOf(node.src, text);
        return l ? ` @${l}` : '';
      };
      if (node.nodeType === 'NewExpression' && node.typeName?.pathNode?.name === 'BeaconProxy') {
        if (at() === FACTORY) made += 1;
        else problems.push(`${at()}${line()}: makes a vault proxy outside getOrCreateUserVault`);
      } else if (
        (node.nodeType === 'Assignment' && isVaultMap(node.leftHandSide))
        || (node.nodeType === 'UnaryOperation' && node.operator === 'delete' && isVaultMap(node.subExpression))
      ) {
        if (at() !== FACTORY) problems.push(`${at()}${line()}: writes userVaipakamVaults outside getOrCreateUserVault`);
      } else if (node.nodeType === 'MemberAccess' && node.memberName === 'getOrCreateUserVault') {
        const listed = callers.find((c) => c.site === at());
        if (listed) seen.add(listed);
        else if (at() !== ROUTE) {
          problems.push(`${at()}${line()}: asks getOrCreateUserVault directly — use LibFacet.vaultOf, which makes a vault only for the step's own sender`);
        }
      }
    });
  }
  if (made !== 1) problems.push(`${FACTORY}: expected the one \`new BeaconProxy\`, found ${made}`);
  for (const c of callers) {
    if (!seen.has(c)) problems.push(`${c.site}: listed, but does not ask getOrCreateUserVault any more — remove the entry`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-vault-creation: unknown argument ${argv[i]}`);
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
  const problems = build.problems.length
    ? build.problems
    : problemsOf([...build.units.values()], {
        sourceText: (p) => {
          try {
            return readFileSync(join(CONTRACTS_DIR, p));
          } catch {
            return undefined;
          }
        },
      });
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ a user vault is made only by getOrCreateUserVault, reached through LibFacet.vaultOf (${CALLERS.length} listed callers outside)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}

#!/usr/bin/env node
/**
 * check-vault-arrival.mjs — an asset the Diamond puts into a user's vault is
 * booked by ONE helper (#2624).
 *
 * `LibVaipakam.recordVaultDeposit` raises a user's tracked vault holding.
 * When the Diamond pushes an asset from its own balance into a vault, the
 * push and that record must name the same account and the same amount (what
 * the vault actually received). `src/libraries/LibVaultArrival.sol` does
 * both in one step and refuses a vault that is not the owner's own, so this
 * check fails on any call to `recordVaultDeposit` in src/ outside that
 * library, unless the site is LISTED below with its reason. Every listed
 * site is a place that is NOT a Diamond push: both sides of a vault-to-vault
 * move (the outflow policy), the owner's own deposit entries, the protected
 * account payment writer, and the few sites that book what a vault measured
 * itself. A listed count that changes is a new call to justify.
 *
 * A call is, as the compiler resolved it, a FunctionCall whose callee is an
 * identifier or member named `recordVaultDeposit` (so a `using` alias or a
 * call inside LibVaipakam is counted too). Inline assembly is outside what
 * the AST shows; none calls it.
 *
 * It reads the compiler's AST from the artifacts the measured-delivery guard
 * builds (`out-measured-delivery/`), like the lender-side writer check.
 *
 * CLI: node contracts/script/check-vault-arrival.mjs [--out <dir>]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTRACTS_DIR, loadBuild } from './storage-layout-guard.mjs';
import { BUILD_OUT_DIR } from './check-measured-delivery.mjs';
import { walk, enclosingName, lineOf } from './check-loan-terms-writer.mjs';

/** The library every Diamond push into a vault is booked through. */
export const HOME = 'src/libraries/LibVaultArrival.sol';
export const WRITER = 'recordVaultDeposit';

/**
 * The sites outside {HOME} that may call the record, with how many calls and
 * why. None of them is a push from the Diamond's own balance.
 */
export const ALLOWED = [
  {
    site: 'src/libraries/LibVaipakam.sol:LibVaipakam.recordVaultDeposit',
    calls: 1,
    reason: 'the record itself: the three-argument form calls the four-argument form',
  },
  {
    site: 'src/facets/VaultOutflowFacet.sol:VaultOutflowFacet._outflow',
    calls: 1,
    reason: 'the outflow policy books the payee side of a vault-to-vault move, beside the payer side it withdraws',
  },
  {
    site: 'src/libraries/LibProtectedAccount.sol:LibProtectedAccount.creditPayment',
    calls: 1,
    reason: 'the one writer of a payment credited to a protected account vault: tracked and depository holdings rise together, with its event',
  },
  {
    site: 'src/facets/VaultDepositoryFacet.sol:VaultDepositoryFacet.adoptUntracked',
    calls: 1,
    reason: 'the owner adopts tokens already in their vault; nothing moves',
  },
  {
    site: 'src/facets/FlashLoanFacet.sol:FlashLoanFacet._book',
    calls: 1,
    reason: 'books the fee the lender vault measurably gained during the flash loan; the vault, not the Diamond, received it',
  },
  {
    site: 'src/facets/VaultFactoryFacet.sol:VaultFactoryFacet.recordVaultDepositERC20',
    calls: 1,
    reason: 'the record only, after a signed transfer (Permit2) that already moved the tokens from the wallet into the vault',
  },
  {
    site: 'src/facets/VaultFactoryFacet.sol:VaultFactoryFacet.vaultDepositERC721',
    calls: 1,
    reason: 'the owner\'s own NFT deposit, straight from their wallet into their vault',
  },
  {
    site: 'src/facets/VaultFactoryFacet.sol:VaultFactoryFacet.vaultDepositERC1155',
    calls: 1,
    reason: 'the owner\'s own NFT deposit, straight from their wallet into their vault',
  },
  {
    site: 'src/facets/VaultFactoryFacet.sol:VaultFactoryFacet._vaultCreditFromRewardCustody',
    calls: 1,
    reason: 'a reward released from the reward custody holder (a protocol contract, not the Diamond) into the vault, measured at both ends by LibRewardCustody',
  },
  {
    site: 'src/facets/BackstopFacet.sol:BackstopFacet.seedBackstopOrigination',
    calls: 1,
    reason: 'the treasury seeds the protocol backstop vault, which is not a user vault',
  },
  {
    site: 'src/facets/BackstopAbsorbFacet.sol:BackstopAbsorbFacet.seedBackstopAbsorb',
    calls: 1,
    reason: 'the treasury seeds the protocol backstop vault, which is not a user vault',
  },
];

/** True when `call` calls the record. */
function callsWriter(call) {
  const callee = call?.expression;
  if (callee?.nodeType === 'MemberAccess') return callee.memberName === WRITER;
  if (callee?.nodeType === 'Identifier') return callee.name === WRITER;
  return false;
}

/**
 * Every call to the record in src/ outside {HOME}. Pure over the ASTs;
 * `sourceText(path)` is used only for line numbers.
 *
 * @returns {Map<string, {calls: number, lines: number[]}>}
 */
export function recordSites(units, { homes = [HOME], sourceText = () => undefined } = {}) {
  const sites = new Map();
  for (const unit of units) {
    const path = unit.absolutePath;
    if (typeof path !== 'string' || !path.startsWith('src/') || homes.includes(path)) continue;
    const text = sourceText(path);
    walk(unit, (node, ancestors) => {
      if (node.nodeType !== 'FunctionCall' || !callsWriter(node)) return;
      const key = `${path}:${enclosingName(ancestors)}`;
      const site = sites.get(key) ?? { calls: 0, lines: [] };
      site.calls += 1;
      site.lines.push(lineOf(node.src, text));
      sites.set(key, site);
    });
  }
  return sites;
}

/** Problems with `sites` against `allowed`. Pure. */
export function verdict(sites, allowed = ALLOWED) {
  const problems = [];
  const listed = new Map(allowed.map((e) => [e.site, e]));
  for (const [key, site] of [...sites].sort(([a], [b]) => a.localeCompare(b))) {
    const where = site.lines.filter(Boolean).map((l) => `@${l}`).join(', ');
    const entry = listed.get(key);
    if (!entry) {
      problems.push(`${key}: ${site.calls} call(s) to recordVaultDeposit outside LibVaultArrival (${where}) — push into a vault through LibVaultArrival (heldMeasured / heldExact / heldPulledExact / freeMeasured / freeExact / heldNFT)`);
    } else if (entry.calls !== site.calls) {
      problems.push(`${key}: listed with ${entry.calls} call(s), found ${site.calls} (${where}) — a changed count is a new call to justify`);
    }
  }
  for (const e of allowed) {
    if (!sites.has(e.site)) problems.push(`${e.site}: listed, but no longer calls recordVaultDeposit — remove the entry`);
  }
  return problems;
}

export function main(argv = process.argv.slice(2)) {
  let outDir = BUILD_OUT_DIR;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outDir = argv[++i];
    else {
      console.error(`check-vault-arrival: unknown argument ${argv[i]}`);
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
  if (!units.some((u) => u.absolutePath === HOME)) {
    console.error(`  ✗ ${HOME} is not among the compiled sources — the check would see nothing`);
    return 1;
  }
  const sites = recordSites(units, {
    sourceText: (p) => {
      try {
        return readFileSync(join(CONTRACTS_DIR, p));
      } catch {
        return undefined;
      }
    },
  });
  const problems = verdict(sites);
  if (problems.length) {
    for (const p of problems) console.error(`  ✗ ${p}`);
    return 1;
  }
  console.log(`  ✓ every Diamond push into a vault is booked through LibVaultArrival (${sites.size} listed sites)`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main();
}

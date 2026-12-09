// Tests for contracts/script/check-holder-step-reasons.mjs (#4211).
//
// Hand-built AST nodes in the shape solc emits, as in the writer checks'
// tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CREDITORS,
  ENFORCERS,
  EXEMPT,
  GUARD_FILE,
  GUARD_LISTS,
  scan,
  verdict,
} from '../../../contracts/script/check-holder-step-reasons.mjs';

const ident = (name) => ({ nodeType: 'Identifier', name });
const member = (lib, memberName) => ({ nodeType: 'MemberAccess', memberName, expression: ident(lib) });
const reason = (m) => member('OutflowReason', m);
const call = (lib, fn, args = []) => ({ nodeType: 'FunctionCall', expression: member(lib, fn), arguments: args });
const lit = (value) => ({ nodeType: 'Literal', kind: 'number', value: String(value) });

function unit(path, contract, fns) {
  return {
    nodeType: 'SourceUnit',
    absolutePath: path,
    nodes: [
      {
        nodeType: 'ContractDefinition',
        name: contract,
        nodes: Object.entries(fns).map(([name, statements]) => ({
          nodeType: 'FunctionDefinition',
          kind: 'function',
          name,
          body: { nodeType: 'Block', statements },
        })),
      },
    ],
  };
}

const guardUnit = (lists = GUARD_LISTS) =>
  unit(GUARD_FILE, 'LibHolderStepGuard', Object.fromEntries(Object.entries(lists).map(([fn, ms]) => [fn, ms.map(reason)])));

const hostUnit = (grantAsks = true) =>
  unit('src/facets/VaultOutflowFacet.sol', 'VaultOutflowFacet', {
    _outflow: [call('LibHolderStepGuard', 'checkOutflow')],
    vaultGrant: grantAsks ? [call('LibHolderStepGuard', 'checkGrant')] : [],
  });

const good = () => [
  guardUnit(),
  hostUnit(),
  unit('src/facets/RiskFacet.sol', 'RiskFacet', { liquidate: [reason('LIQUIDATION')] }),
  unit('src/facets/VaultRepayFacet.sol', 'VaultRepayFacet', { pay: [reason('HOLDER_PAYMENT'), reason('REPAYMENT')] }),
  unit('src/facets/StandingInstructionFacet.sol', 'StandingInstructionFacet', {
    draw: [call('LibLienDraw', 'credit'), reason('STANDING_INSTRUCTION')],
  }),
  unit('src/facets/PerkFacet.sol', 'PerkFacet', {
    buy: [call('LibVaultOutflow', 'toDiamondERC20', [ident('u'), ident('a'), ident('n'), lit(0), reason('RECYCLE')])],
  }),
];

test('exempt reasons in their forced steps, judged reasons anywhere, matching lists and an asking host pass', () => {
  assert.deepEqual(verdict(scan(good())), []);
});

test('an exempt reason in a route outside its forced steps fails, by name', () => {
  const units = good();
  units.push(unit('src/facets/VaultRepayFacet.sol', 'VaultRepayFacet', { dodge: [reason('CLAIM')] }));
  const problems = verdict(scan(units));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /VaultRepayFacet\.dodge: names OutflowReason\.CLAIM/);
});

test('a helper that bakes an exempt reason in counts at its caller', () => {
  const units = good();
  units.push(unit('src/facets/RepayFacet.sol', 'RepayFacet', { r: [call('LibVaultOutflow', 'toConsolidatedHolder')] }));
  const problems = verdict(scan(units));
  assert.ok(problems.some((p) => p.includes('RepayFacet.r') && p.includes('CONSOLIDATION')));
});

test('a guard list that drifts from the check fails, both ways', () => {
  const extra = { ...GUARD_LISTS, isForced: [...GUARD_LISTS.isForced, 'REPAYMENT'] };
  const fewer = { ...GUARD_LISTS, isLienDraw: ['STANDING_INSTRUCTION'] };
  for (const lists of [extra, fewer]) {
    const units = good();
    units[0] = guardUnit(lists);
    assert.ok(verdict(scan(units)).some((p) => p.includes(GUARD_FILE)));
  }
});

test('a lien-release credit outside its hosts fails', () => {
  const units = good();
  units.push(unit('src/facets/VaultRepayFacet.sol', 'VaultRepayFacet', { cheat: [call('LibLienDraw', 'credit')] }));
  const problems = verdict(scan(units));
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes(CREDITORS[0]));
});

test('a Diamond-bound movement or a grant with a literal zero ref outside the no-loan sites fails', () => {
  const units = good();
  units.push(
    unit('src/facets/RepayFacet.sol', 'RepayFacet', {
      r: [call('LibVaultOutflow', 'toDiamondExact', [ident('u'), ident('a'), ident('n'), lit(0), reason('REPAYMENT')])],
    }),
    unit('src/facets/PrepayListingFacet.sol', 'PrepayListingFacet', {
      g: [
        call('LibVaultOutflow', 'grant', [
          ident('u'), ident('k'), ident('a'), ident('t'), ident('n'), ident('s'), ident('c'), lit(0),
        ]),
      ],
    }),
  );
  const problems = verdict(scan(units));
  assert.ok(problems.some((p) => p.includes('RepayFacet.r') && p.includes('ref 0')));
  assert.ok(problems.some((p) => p.includes('PrepayListingFacet.g') && p.includes('ref 0')));
});

test('a host that stops asking the guard fails', () => {
  const units = good();
  units[1] = hostUnit(false);
  const problems = verdict(scan(units));
  assert.equal(problems.length, 1);
  assert.ok(problems[0].includes(ENFORCERS[1].site) && problems[0].includes('checkGrant'));
});

test('every reason the guard exempts has its forced steps here', () => {
  for (const m of [...GUARD_LISTS.isForced, ...GUARD_LISTS._namesOffer]) assert.ok(EXEMPT[m]?.length, m);
});

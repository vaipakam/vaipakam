// Tests for contracts/script/check-holder-step-reasons.mjs (#4211).
//
// Hand-built AST nodes in the shape solc emits, as in the writer checks'
// tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ACTOR_NAMERS,
  CREDITORS,
  ENFORCERS,
  EXEMPT,
  GUARD_FILE,
  GUARD_LISTS,
  scan,
  verdict,
} from '../../../contracts/script/check-holder-step-reasons.mjs';
import { ANSWERS, WHY, scanTakings, step, takingProblems } from '../../../contracts/script/lib/vault-takings.mjs';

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
  unit('src/facets/DefaultedFacet.sol', 'DefaultedFacet', { liquidate: [reason('LIQUIDATION')] }),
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

test('a step that names its party passes at the named entries and fails anywhere else', () => {
  const [path, site] = ACTOR_NAMERS[0].split(':');
  const [contract, fn] = site.split('.');
  const naming = [call('LibReentrancyGuard', 'actFor', [ident('party')])];
  assert.deepEqual(verdict(scan([...good(), unit(path, contract, { [fn]: naming })])), []);
  const problems = verdict(scan([...good(), unit(path, contract, { other: naming })]));
  assert.equal(problems.length, 1);
  assert.match(problems[0], new RegExp(`${contract}\\.other: names the party`));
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

// ── Rule 7: vault money is not taken without a word ────────────────────────

const PERK = 'src/facets/PerkFacet.sol';
const PERK_SITE = `${PERK}:PerkFacet.purchasePerk`;
const perkAnswer = { [PERK_SITE]: ANSWERS[PERK_SITE] };
const pay = call('LibVaultOutflow', 'toDiamondERC20', [ident('u')]);
const draw = call('LibOwnSpend', 'spend', [ident('u')]);
const own = (fn) => ({ nodeType: 'FunctionCall', expression: ident(fn), arguments: [] });
const perk = (fns) => unit(PERK, 'PerkFacet', fns);
const takings = (units, answers) => takingProblems(scanTakings(units), answers);

test('a purchase that pays from the vault and draws on nothing is refused; with its draw it passes', () => {
  const problems = takings([perk({ purchasePerk: [pay] })], perkAnswer);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /PerkFacet\.purchasePerk: toDiamondERC20 is the step .* reaches no draw/);
  assert.deepEqual(takings([perk({ purchasePerk: [draw, pay] })], perkAnswer), []);
});

test('a draw counts through a function of the same contract or a library, never through another facet', () => {
  assert.deepEqual(takings([perk({ purchasePerk: [own('_bring'), pay], _bring: [draw] })], perkAnswer), []);
  const viaLib = unit('src/libraries/LibFund.sol', 'LibFund', { take: [draw] });
  assert.deepEqual(takings([perk({ purchasePerk: [call('LibFund', 'take'), pay] }), viaLib], perkAnswer), []);
  const viaFacet = unit('src/facets/OtherFacet.sol', 'OtherFacet', { take: [draw] });
  assert.equal(takings([perk({ purchasePerk: [call('OtherFacet', 'take'), pay] }), viaFacet], perkAnswer).length, 1);
});

test('a lien, a ledger write, a fee or a call to a host without an answer is refused, by name', () => {
  for (const taking of [
    call('LibEncumbrance', 'lienFillPrincipal'),
    call('LibVaultLedger', 'refillReserve'),
    call('LibFacet', 'vaultFeeToTreasury'),
    { nodeType: 'FunctionCall', expression: ident('f'), arguments: [member('CollateralLienFacet', 'incrementCollateralLien')] },
    call('LibRentLien', 'set'),
  ]) {
    const problems = takings([unit('src/facets/NewFacet.sol', 'NewFacet', { go: [taking] })], {});
    assert.equal(problems.length, 1);
    assert.match(problems[0], /NewFacet\.go: takes vault money \(.*\) without an answer/);
  }
  const lowering = [call('LibEncumbrance', 'releaseCollateralLien'), call('LibVaultLedger', 'figures'), call('LibOther', 'set')];
  assert.deepEqual(takings([unit('src/facets/NewFacet.sol', 'NewFacet', { go: lowering })], {}), []);
});

test('a treasury share is a place only when a vault pays it', () => {
  const share = (source) => call('LibFacet', 'treasuryShareOrPark', [source]);
  const encoded = (source) =>
    call('abi', 'encodeCall', [
      member('TreasuryParkFacet', 'treasuryShareOrPark'),
      { nodeType: 'TupleExpression', components: [source] },
    ]);
  const count = (s) => takings([unit('src/facets/NewFacet.sol', 'NewFacet', { go: [s] })], {}).length;
  for (const make of [share, encoded]) {
    for (const source of [lit(0), lit(2), ident('FROM_WALLET'), ident('FROM_DIAMOND')]) assert.equal(count(make(source)), 0);
    for (const source of [lit(1), ident('FROM_VAULT'), ident('source')]) assert.equal(count(make(source)), 1);
  }
});

test('a second taking in an answered function needs an answer too', () => {
  const problems = takings([perk({ purchasePerk: [draw, pay, pay] })], perkAnswer);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /2 times, its answer covers 1/);
});

test('an answer whose place is gone is reported', () => {
  const answers = { ...perkAnswer, 'src/facets/GoneFacet.sol:GoneFacet.go': { lienFillPrincipal: step('gone') } };
  const problems = takings([perk({ purchasePerk: [draw, pay] })], answers);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /GoneFacet\.go: no longer takes vault money \(lienFillPrincipal\)/);
});

test('a lien or ledger function this check does not know is refused', () => {
  const liens = unit('src/libraries/LibEncumbrance.sol', 'LibEncumbrance', { lienSomethingNew: [], freeBalance: [] });
  liens.nodes[0].contractKind = 'library';
  const problems = takings([liens], {});
  assert.equal(problems.length, 1);
  assert.match(problems[0], /LibEncumbrance\.lienSomethingNew: this check does not know/);
});

test('a vault payment this check does not know is refused, and a listed one is not', () => {
  const doors = unit('src/libraries/LibVaultOutflow.sol', 'LibVaultOutflow', {
    toSomewhereNew: [], toTreasury: [], toOwner: [],
  });
  doors.nodes[0].contractKind = 'library';
  const problems = takings([doors], {});
  assert.equal(problems.length, 1);
  assert.match(problems[0], /LibVaultOutflow\.toSomewhereNew: this check does not know/);
});

test('every answer that says "not free vault money" gives a known reason', () => {
  for (const [site, answer] of Object.entries(ANSWERS)) {
    for (const a of Object.values(answer)) if (a.kind === 'notFree') assert.ok(WHY.has(a.why) && a.text, site);
  }
});

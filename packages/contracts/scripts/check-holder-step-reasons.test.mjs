// Tests for contracts/script/check-holder-step-reasons.mjs (#4211).
//
// Hand-built AST nodes in the shape solc emits, as in the writer checks'
// tests, which share the walk.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ENFORCERS, ROUTES, scan, verdict } from '../../../contracts/script/check-holder-step-reasons.mjs';

const reason = (memberName) => ({
  nodeType: 'MemberAccess',
  memberName,
  expression: { nodeType: 'Identifier', name: 'OutflowReason' },
});
const orderTaker = () => ({
  nodeType: 'MemberAccess',
  memberName: 'OrderTaker',
  expression: { nodeType: 'MemberAccess', memberName: 'GrantClass', expression: { nodeType: 'Identifier', name: 'VaultOutflowTypes' } },
});
const enforce = () => ({
  nodeType: 'FunctionCall',
  expression: { nodeType: 'MemberAccess', memberName: 'enforce', expression: { nodeType: 'Identifier', name: 'LibHolderStepGuard' } },
});

function unit(site, statements) {
  const [path, rest] = site.split(':');
  const [contract, fn] = rest.split('.');
  return {
    nodeType: 'SourceUnit',
    absolutePath: path,
    nodes: [
      {
        nodeType: 'ContractDefinition',
        name: contract,
        nodes: [{ nodeType: 'FunctionDefinition', kind: 'function', name: fn, body: { nodeType: 'Block', statements } }],
      },
    ],
  };
}

const good = () => [
  ...ROUTES.map((r) => unit(r.site, [r.needs === 'OrderTaker' ? orderTaker() : reason(r.needs)])),
  ...ENFORCERS.map((e) => unit(e, [enforce()])),
];

test('every route under its guarded reason, and the policy asking the guard, passes', () => {
  assert.deepEqual(verdict(scan(good())), []);
});

test('a route that moves under another reason fails, by name', () => {
  const units = good();
  units[0] = unit(ROUTES[0].site, [reason(ROUTES[0].needs), reason('REPAYMENT')]);
  const problems = verdict(scan(units));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /OutflowReason\.REPAYMENT/);
});

test('a route that no longer names its guarded reason, or its grant, fails', () => {
  const sale = ROUTES.findIndex((r) => r.needs === 'HOLDER_SALE');
  const grant = ROUTES.findIndex((r) => r.needs === 'OrderTaker');
  const units = good();
  units[sale] = unit(ROUTES[sale].site, [reason('HOLDER_PAYMENT')]);
  units[grant] = unit(ROUTES[grant].site, []);
  const problems = verdict(scan(units));
  assert.ok(problems.some((p) => p.includes(ROUTES[sale].site) && p.includes('HOLDER_SALE')));
  assert.ok(problems.some((p) => p.includes(ROUTES[grant].site) && p.includes('order-taker')));
});

test('a missing route, and a policy that stops asking the guard, fail', () => {
  const units = good().filter((u, i) => i !== 1 && i !== ROUTES.length);
  const problems = verdict(scan(units));
  assert.ok(problems.some((p) => p.includes(ROUTES[1].site) && p.includes('not found')));
  assert.ok(problems.some((p) => p.includes(ENFORCERS[0]) && p.includes('enforce')));
});

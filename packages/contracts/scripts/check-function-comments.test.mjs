// Tests for contracts/script/check-function-comments.mjs (#3951,
// CanonicalSpecDesign §13 and §16 tests 21 and 23).
//
// The check reads the compiler's devdoc / userdoc. These cases build the
// pieces it reads in the shape the compiler emits, so each rule is pinned on
// its own; the pre-deploy gate runs it over the real build.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  holdsSelfTest,
  selfOnlyGate,
  enforced,
  enforcementProblems,
  evaluate,
  kindOf,
  missingParts,
  previewGap,
  renderGaps,
  standardFileProblems,
  tagsOf,
  wrongParts,
} from '../../../contracts/script/check-function-comments.mjs';

const PLATFORM = ['onlyDiamondInternal', '_onlySelf'];

const action = (over = {}) => ({
  contract: 'NewFacet',
  name: 'lend',
  selector: 'aabbccdd',
  key: 'NewFacet.lend(uint256)',
  view: false,
  params: ['amount'],
  returns: [],
  gate: undefined,
  file: 'src/refactor/NewFacet.sol',
  ...over,
});

/** A complete comment, in the devdoc / userdoc shape. */
const fullDoc = (dev = {}) => ({
  user: { notice: 'Lend an amount from your vault.' },
  dev: {
    params: { amount: 'In the token smallest unit; at least PRM-001.' },
    'custom:requires': 'The Terms accepted and a vault.',
    'custom:emits': 'Lent',
    'custom:refusals': 'AmountTooSmall',
    'custom:preview': 'previewLend',
    'custom:statement': 'OFR-001',
    'custom:example': 'owed',
    ...dev,
  },
});

const ctx = (over = {}) => ({
  statements: new Set(['OFR-001', 'OFR-002']),
  retired: new Set(['OFR-002']),
  errors: new Map([['AmountTooSmall', new Set(['0x11111111'])], ['Unrelated', new Set(['0x22222222'])]]),
  raisable: new Set(['0x11111111']),
  views: new Set(['previewLend']),
  events: new Set(['Lent']),
  ...over,
});

test('kinds: a view, a platform-only gate, and everything else is an action', () => {
  assert.equal(kindOf(action({ view: true }), PLATFORM), 'view');
  assert.equal(kindOf(action({ gate: 'modifier onlyDiamondInternal → _checkDiamondInternal → caller test' }), PLATFORM), 'platform');
  assert.equal(kindOf(action({ gate: '_onlySelf → caller test' }), PLATFORM), 'platform');
  // A role gate admits a party: still an action.
  assert.equal(kindOf(action({ gate: 'modifier onlyRole → checkRole → caller test' }), PLATFORM), 'action');
  // Only a whole step matches, never a substring of another name.
  assert.equal(kindOf(action({ gate: 'modifier onlyDiamondInternalish → caller test' }), PLATFORM), 'action');
  assert.equal(kindOf(action(), PLATFORM), 'action');
});

test('a complete comment lacks nothing and states nothing wrong', () => {
  const tags = tagsOf(fullDoc());
  assert.deepEqual(missingParts(action(), 'action', tags), []);
  assert.deepEqual(wrongParts(action(), tags, ctx()), []);
});

test('test 21: a callable function whose comment lacks a part is named, part by part', () => {
  const tags = tagsOf({ user: {}, dev: { params: {} } });
  assert.deepEqual(missingParts(action(), 'action', tags), [
    'purpose',
    'input amount',
    'statement',
    'before calling',
    'result event',
    'refusals',
    'preview',
    'example',
  ]);
  // Each output is a part of the result, named or by position.
  assert.deepEqual(missingParts(action({ returns: ['loanId', '_1'] }), 'action', tagsOf(fullDoc({ returns: { loanId: 'The loan.' } }))), ['result _1']);
  assert.deepEqual(missingParts(action({ returns: ['_0'] }), 'action', tagsOf(fullDoc({ returns: { _0: 'The loan.' } }))), []);
});

test('test 21: a view owes purpose, inputs, result and statement; a platform-only function its purpose', () => {
  const tags = tagsOf({ user: {}, dev: {} });
  assert.deepEqual(missingParts(action({ view: true, returns: ['x'] }), 'view', tags), ['purpose', 'input amount', 'result x', 'statement']);
  assert.deepEqual(missingParts(action(), 'platform', tags), ['purpose']);
});

test('test 21: a comment that states something wrong is refused', () => {
  const wrong = (dev, c = ctx()) => wrongParts(action(), tagsOf(fullDoc(dev)), c);
  assert.match(wrong({ 'custom:statement': 'OFR-404' })[0], /not in docs\/CanonicalSpec/);
  assert.match(wrong({ 'custom:statement': 'OFR-002' })[0], /retired/);
  assert.match(wrong({ 'custom:statement': 'OFR-912' })[0], /held id/);
  assert.doesNotMatch(wrong({ 'custom:statement': 'OFR-912' })[0], /912/, 'a finding never repeats a held id');
  assert.match(wrong({ 'custom:statement': 'see the spec' })[0], /neither an id nor the owed form/);
  assert.deepEqual(wrong({ 'custom:statement': 'OFR-001 (LON owed: the due-date rule)' }), []);
  assert.match(wrong({ 'custom:refusals': 'NoSuchError' })[0], /not in the error catalogue/);
  assert.match(wrong({ 'custom:refusals': 'Unrelated' })[0], /not one this entry can raise/);
  assert.match(wrong({ 'custom:refusals': 'none' })[0], /can raise errors/);
  assert.deepEqual(wrong({ 'custom:refusals': 'none' }, ctx({ raisable: new Set() })), []);
  assert.match(wrong({ 'custom:preview': 'previewNothing' })[0], /not a read-only function/);
  assert.match(wrong({ 'custom:preview': 'none: later' })[0], /needs its reason/);
  assert.match(wrong({ 'custom:emits': 'NotAnEvent' })[0], /not declared/);
  assert.deepEqual(wrong({ 'custom:emits': 'none' }), []);
  // An example is placed, never typed.
  assert.match(wrong({ 'custom:example': 'lend(100) leaves 900' })[0], /placed by a tool/);
});

test('test 21: only an enforced path is refused for a missing part; elsewhere it is counted', () => {
  const rows = [
    { fn: action(), missing: ['preview'], wrong: [] },
    { fn: action({ file: 'src/facets/OldFacet.sol', key: 'OldFacet.lend(uint256)' }), missing: ['preview'], wrong: [] },
  ];
  assert.deepEqual(enforcementProblems(rows, ['src/refactor/']), ['NewFacet.lend(uint256): lacks preview']);
  assert.deepEqual(enforcementProblems(rows, []), []);
  assert.deepEqual(enforcementProblems(rows, ['src/refactr/']), ['enforced path src/refactr/ holds no shipped contract']);
  assert.equal(enforced('src/refactor/NewFacet.sol', ['src/refactor']), true);
  assert.equal(enforced('src/refactorOld/X.sol', ['src/refactor']), false);
});

test('the standard file is shaped as the check reads it', () => {
  assert.deepEqual(standardFileProblems({ platformOnlyGates: PLATFORM, enforcedPaths: [] }), []);
  assert.equal(standardFileProblems({ platformOnlyGates: [''], enforcedPaths: ['contracts/x'] }).length, 2);
});

test('test 23: an action that names no preview is on the gap list, with its reason when it gives one', () => {
  assert.equal(previewGap('action', tagsOf({ user: {}, dev: {} })), true);
  assert.equal(previewGap('action', tagsOf(fullDoc({ 'custom:preview': 'none: the refactor adds one with the new facet' }))), true);
  assert.equal(previewGap('action', tagsOf(fullDoc())), false);
  assert.equal(previewGap('view', tagsOf({ user: {}, dev: {} })), false);
  assert.equal(previewGap('platform', tagsOf({ user: {}, dev: {} })), false);

  const rows = evaluate({
    functions: [
      action({ contract: 'F', key: 'F.b()', name: 'b', selector: '00000002', params: [] }),
      action({ contract: 'F', key: 'F.a()', name: 'a', selector: '00000001', params: [] }),
      action({ contract: 'F', key: 'F.v()', name: 'v', selector: '00000003', params: [], view: true }),
    ],
    docsOf: () => ({
      bySelector: new Map([['00000002', fullDoc({ 'custom:preview': 'none: the refactor adds one with the new facet' })]]),
      events: new Set(['Lent']),
    }),
    standard: { platformOnlyGates: PLATFORM, facets: new Set(['F']) },
    folder: { statements: new Set(['OFR-001']), retired: new Set() },
    catalogue: { errors: { '0x11111111': { name: 'AmountTooSmall' } } },
    raisers: { raisers: { '0x11111111': ['F.b(0x00000002)'] } },
  });
  const gaps = JSON.parse(renderGaps(rows));
  assert.equal(gaps.count, 2);
  // Sorted, so the generated file is stable.
  assert.deepEqual(Object.keys(gaps.gaps), ['F.a()', 'F.b()']);
  assert.equal(gaps.gaps['F.a()'], 'no preview named');
  assert.equal(gaps.gaps['F.b()'], 'the refactor adds one with the new facet');
  // The refusal is raisable by F.b, read through errorRaisers' "Contract.fn(0xselector)" keys.
  assert.deepEqual(rows.find((r) => r.fn.name === 'b').wrong, []);
});

// ─── Codex round 1 on #4057 ──────────────────────────────────────────────

const sender = { nodeType: 'MemberAccess', memberName: 'sender', expression: { nodeType: 'Identifier', name: 'msg' } };
const self = { nodeType: 'FunctionCall', kind: 'typeConversion', arguments: [{ nodeType: 'Identifier', name: 'this' }] };
const owner = { nodeType: 'Identifier', name: 'owner' };
const cmp = (operator, l, r) => ({ nodeType: 'BinaryOperation', operator, leftExpression: l, rightExpression: r });
const ifRevert = (condition) => ({ nodeType: 'IfStatement', condition, trueBody: { nodeType: 'RevertStatement' } });
const body = (...statements) => ({ body: { nodeType: 'Block', statements } });
const requireCall = (cond) => ({ nodeType: 'ExpressionStatement', expression: { nodeType: 'FunctionCall', expression: { nodeType: 'Identifier', name: 'require' }, arguments: [cond] } });

test('an inline test of msg.sender against address(this) is platform-only; one that admits anyone else is not', () => {
  assert.equal(holdsSelfTest(body(ifRevert(cmp('!=', sender, self)))), true);
  assert.equal(holdsSelfTest(body(ifRevert(cmp('!=', self, sender)))), true);
  assert.equal(holdsSelfTest(body(requireCall(cmp('==', sender, self)))), true);
  // Also admits the owner: a party can call it.
  assert.equal(holdsSelfTest(body(ifRevert(cmp('&&', cmp('!=', sender, self), cmp('!=', sender, owner))))), false);
  assert.equal(holdsSelfTest(body(ifRevert(cmp('!=', sender, owner)))), false);

  const inline = body(ifRevert(cmp('!=', sender, self)));
  assert.equal(selfOnlyGate(inline, 'caller test', new Map()), true);
  assert.equal(kindOf(action({ gate: 'caller test', selfOnly: true }), []), 'platform');
  // The test sits in the last named step of the chain; every definition of that name must hold it.
  const helper = body(ifRevert(cmp('!=', sender, self)));
  const other = body(ifRevert(cmp('!=', sender, owner)));
  assert.equal(selfOnlyGate({}, '_onlySelf → caller test', new Map([['_onlySelf', [helper]]])), true);
  assert.equal(selfOnlyGate({}, '_onlySelf → caller test', new Map([['_onlySelf', [helper, other]]])), false);
  assert.equal(selfOnlyGate({}, 'modifier onlyRole → checkRole → caller test', new Map([['checkRole', [other]]])), false);
  assert.equal(selfOnlyGate(inline, undefined, new Map()), false);
});

test('a preview named by signature must match that signature; a bare name matches any overload', () => {
  const views = new Set(['previewLend', 'previewLend(uint256)']);
  const w = (preview) => wrongParts(action(), tagsOf(fullDoc({ 'custom:preview': preview })), ctx({ views }));
  assert.deepEqual(w('previewLend'), []);
  assert.deepEqual(w('previewLend(uint256)'), []);
  assert.match(w('previewLend(address,bytes32)')[0], /by that signature/);
});

test('a public getter owes its purpose and statement', () => {
  const getter = action({ view: true, getter: true, params: [], returns: [] });
  assert.deepEqual(missingParts(getter, 'view', tagsOf({ user: {}, dev: {} })), ['purpose', 'statement']);
  assert.deepEqual(missingParts(getter, 'view', tagsOf({ user: { notice: 'Moves per token.' }, dev: { 'custom:statement': 'OFR-001' } })), []);
  // A wrong statement on a getter is refused like any other.
  assert.match(wrongParts(getter, tagsOf({ user: {}, dev: { 'custom:statement': 'OFR-404' } }), ctx())[0], /not in docs/);
});

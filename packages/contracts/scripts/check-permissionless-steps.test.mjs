// Tests for contracts/script/check-permissionless-steps.mjs (#2984).
//
// The gate rules read solc's AST. These cases build small nodes in the shape
// solc emits, so each rule is pinned on its own; the last tests run the
// committed ledger against the keeper's real sources.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  CLASSES,
  KEEPER_ENV,
  LEDGER_FILE,
  PASS_SCHEDULE,
  closeOutPriceProblems,
  coverageProblems,
  entryPoints,
  envKeys,
  heldSwitchProblems,
  keeperProblems,
  flagProblems,
  launchGaps,
  launchFlags,
  passNames,
  readLedger,
  rowProblems,
  sendsCall,
  stepParents,
  stripComments,
} from '../../../contracts/script/check-permissionless-steps.mjs';

// ─── AST builders ────────────────────────────────────────────────────────

let nextId = 1;
const id = () => nextId++;

const msgSender = () => ({ nodeType: 'MemberAccess', memberName: 'sender', expression: { nodeType: 'Identifier', name: 'msg' } });
const ident = (name, referencedDeclaration) => ({ nodeType: 'Identifier', name, referencedDeclaration });
const lit = (value) => ({ nodeType: 'Literal', value });
const bin = (operator, leftExpression, rightExpression) => ({ nodeType: 'BinaryOperation', operator, leftExpression, rightExpression });
const not = (subExpression) => ({ nodeType: 'UnaryOperation', operator: '!', subExpression });
const revert = () => ({ nodeType: 'RevertStatement' });
const ifRevert = (condition) => ({ nodeType: 'IfStatement', condition, trueBody: revert() });
const ifElse = (condition, trueBody, falseBody) => ({ nodeType: 'IfStatement', condition, trueBody, falseBody });
const block = (...statements) => ({ nodeType: 'Block', statements });
const ret = () => ({ nodeType: 'Return' });
const exprStmt = (expression) => ({ nodeType: 'ExpressionStatement', expression });
const call = (expression, args = [], typeString = 'function ()') => ({
  nodeType: 'FunctionCall',
  kind: 'functionCall',
  expression: { ...expression, typeDescriptions: { typeString } },
  arguments: args,
});
const require_ = (cond) => exprStmt(call(ident('require'), [cond]));
/** `hasRole(R, msg.sender)`, a check of the sender. */
const hasRole = () => ({ nodeType: 'FunctionCall', expression: ident('hasRole'), arguments: [ident('R'), msgSender()], typeDescriptions: { typeString: 'bool' } });
const owner = () => ident('owner', 9999);
const placeholder = () => ({ nodeType: 'PlaceholderStatement' });
const param = (name = 'p') => ({ nodeType: 'VariableDeclaration', id: id(), name, typeDescriptions: { typeString: 'address' } });
const varDecl = (decl, initialValue) => ({ nodeType: 'VariableDeclarationStatement', declarations: [decl], initialValue });

function fnDef(name, statements, { visibility = 'external', mutability = 'nonpayable', modifiers = [], params = [], virtual = false, body = true } = {}) {
  return {
    nodeType: 'FunctionDefinition',
    id: id(),
    kind: 'function',
    name,
    implemented: body,
    visibility,
    virtual,
    stateMutability: mutability,
    functionSelector: visibility === 'external' || visibility === 'public' ? `sel_${name}` : undefined,
    parameters: { parameters: params },
    modifiers,
    body: body ? block(...statements) : undefined,
  };
}

function modDef(name, statements, { params = [], virtual = false } = {}) {
  return { nodeType: 'ModifierDefinition', id: id(), name, virtual, parameters: { parameters: params }, body: block(...statements) };
}

const useMod = (def, args = []) => ({ modifierName: { name: def.name, referencedDeclaration: def.id }, arguments: args });

/** One source unit holding one contract, plus any extra contracts it inherits from. */
function build(nodes, bases = []) {
  const c = { nodeType: 'ContractDefinition', id: id(), name: 'C', nodes };
  c.linearizedBaseContracts = [c.id, ...bases.map((b) => b.id)];
  return { units: [{ nodeType: 'SourceUnit', absolutePath: 'src/C.sol', nodes: [c, ...bases] }], contract: c };
}

function base(name, nodes) {
  const b = { nodeType: 'ContractDefinition', id: id(), name, nodes };
  b.linearizedBaseContracts = [b.id];
  return b;
}

/** The gate of each external function of the built contract (undefined when open). */
function gates(nodes, bases) {
  const { units } = build(nodes, bases);
  const { entries } = entryPoints(units, ['C']);
  return Object.fromEntries(entries.map((e) => [e.name, e.gate]));
}

const isGated = (nodes, bases) => Object.fromEntries(Object.entries(gates(nodes, bases)).map(([k, v]) => [k, Boolean(v)]));

// ─── Gate rules ──────────────────────────────────────────────────────────

test('if (sender != X) revert gates; if (sender == X) revert does not', () => {
  assert.deepEqual(
    isGated([fnDef('a', [ifRevert(bin('!=', msgSender(), owner()))]), fnDef('b', [ifRevert(bin('==', msgSender(), owner()))])]),
    { a: true, b: false },
  );
});

test('require of a check of the sender gates; require of anything else does not', () => {
  assert.deepEqual(
    isGated([fnDef('a', [require_(hasRole())]), fnDef('b', [require_(bin('>', ident('x'), lit('0')))]), fnDef('c', [require_(bin('==', msgSender(), owner()))])]),
    { a: true, b: false, c: true },
  );
});

test('&& gates only when every side rejects others; || gates when one side does', () => {
  const ne = () => bin('!=', msgSender(), owner());
  assert.deepEqual(
    isGated([
      fnDef('both', [ifRevert(bin('&&', ne(), bin('!=', msgSender(), ident('keeper'))))]),
      fnDef('oneAnd', [ifRevert(bin('&&', ne(), ident('flag')))]),
      fnDef('oneOr', [ifRevert(bin('||', ident('flag'), ne()))]),
      fnDef('negated', [ifRevert(not(hasRole()))]),
    ]),
    { both: true, oneAnd: false, oneOr: true, negated: true },
  );
});

test('a modifier gates before its `_`, not after it', () => {
  const before = modDef('onlyOwner', [ifRevert(bin('!=', msgSender(), owner())), placeholder()]);
  const after = modDef('logged', [placeholder(), ifRevert(bin('!=', msgSender(), owner()))]);
  assert.deepEqual(
    isGated([before, after, fnDef('a', [], { modifiers: [useMod(before)] }), fnDef('b', [], { modifiers: [useMod(after)] })]),
    { a: true, b: false },
  );
});

test('an internal call gates when its body tests a parameter bound to the sender', () => {
  const who = param('who');
  const helper = fnDef('_check', [ifRevert(bin('!=', ident('who', who.id), owner()))], { visibility: 'internal', params: [who] });
  assert.deepEqual(
    isGated([
      helper,
      fnDef('a', [exprStmt(call(ident('_check', helper.id), [msgSender()]))]),
      fnDef('b', [exprStmt(call(ident('_check', helper.id), [ident('someone')]))]),
    ]),
    { a: true, b: false },
  );
});

test('an external call never gates: its sender is this contract', () => {
  const target = fnDef('onlyFromCaller', [ifRevert(bin('!=', msgSender(), owner()))]);
  const ext = { nodeType: 'MemberAccess', memberName: 'onlyFromCaller', referencedDeclaration: target.id, expression: ident('other') };
  const { units } = build([fnDef('a', [exprStmt(call(ext, [], 'function () external'))])], [base('Other', [target])]);
  assert.equal(entryPoints(units, ['C']).entries.find((e) => e.name === 'a').gate, undefined);
});

test('a virtual call resolves to the override the analyzed contract carries', () => {
  const abstractAuth = fnDef('_authorizeUpgrade', [], { visibility: 'internal', virtual: true, body: false });
  const upgrade = fnDef('upgradeToAndCall', [exprStmt(call(ident('_authorizeUpgrade', abstractAuth.id)))], { visibility: 'public' });
  const uups = base('UUPS', [abstractAuth, upgrade]);
  const override = fnDef('_authorizeUpgrade', [ifRevert(bin('!=', msgSender(), owner()))], { visibility: 'internal', virtual: true });
  assert.equal(isGated([override], [uups]).upgradeToAndCall, true);
});

test('a return before the gate opens the function; an early return only the allowed caller takes does not', () => {
  const gate = () => ifRevert(bin('!=', msgSender(), ident('keeper')));
  assert.deepEqual(
    isGated([
      fnDef('anyReturn', [{ nodeType: 'IfStatement', condition: ident('done'), trueBody: block(ret()) }, gate()]),
      fnDef('allowedReturn', [{ nodeType: 'IfStatement', condition: bin('==', msgSender(), owner()), trueBody: block(ret()) }, gate()]),
    ]),
    { anyReturn: false, allowedReturn: true },
  );
});

test('an if/else gates only when every branch gates or reverts', () => {
  const g = () => block(ifRevert(bin('!=', msgSender(), owner())));
  assert.deepEqual(
    isGated([
      fnDef('both', [ifElse(ident('x'), g(), g())]),
      fnDef('elseReverts', [ifElse(ident('x'), g(), revert())]),
      fnDef('oneBranch', [ifElse(ident('x'), g(), block(exprStmt(call(ident('noop')))))]),
      fnDef('nested', [block(ifRevert(bin('!=', msgSender(), owner())))]),
    ]),
    { both: true, elseReverts: true, oneBranch: false, nested: true },
  );
});

test('a local holding a check of the sender gates; a number computed from the sender does not', () => {
  const ch = param('ch');
  const byOwner = param('byOwner');
  const owed = param('owed');
  const lookup = { nodeType: 'IndexAccess', baseExpression: ident('channelOf'), indexExpression: msgSender(), typeDescriptions: { typeString: 'bytes32' } };
  const eq = { ...bin('==', msgSender(), owner()), typeDescriptions: { typeString: 'bool' } };
  const amount = { nodeType: 'FunctionCall', expression: ident('_withdraw'), arguments: [msgSender()], typeDescriptions: { typeString: 'uint256' } };
  const zero = { nodeType: 'FunctionCall', kind: 'typeConversion', arguments: [lit('0')] };
  assert.deepEqual(
    isGated([
      fnDef('mapping', [varDecl(ch, lookup), ifRevert(bin('==', ident('ch', ch.id), zero))]),
      fnDef('boolLocal', [varDecl(byOwner, eq), ifRevert(bin('&&', not(ident('byOwner', byOwner.id)), not(hasRole())))]),
      fnDef('amount', [varDecl(owed, amount), ifRevert(bin('==', ident('owed', owed.id), lit('0')))]),
    ]),
    { mapping: true, boolLocal: true, amount: false },
  );
});

test('comparing the sender with a value the caller chose restricts no one', () => {
  const account = param('account');
  const who = param('who');
  const helper = fnDef('_confirm', [ifRevert(bin('!=', ident('who', who.id), msgSender()))], { visibility: 'internal', params: [who] });
  const either = { nodeType: 'Conditional', condition: ident('retired'), trueExpression: ident('controller'), falseExpression: ident('account', account.id) };
  const account2 = param('account');
  const either2 = { ...either, falseExpression: ident('account', account2.id) };
  assert.deepEqual(
    isGated([
      helper,
      fnDef('renounce', [exprStmt(call(ident('_confirm', helper.id), [ident('account', account.id)]))], { params: [account] }),
      fnDef('pinned', [exprStmt(call(ident('_confirm', helper.id), [owner()]))]),
      fnDef('picked', [ifRevert(bin('!=', msgSender(), either2))], { params: [account2] }),
    ]),
    { renounce: false, pinned: true, picked: false },
  );
});

test('a KYC screen is not a caller gate: it admits everyone while enforcement is off', () => {
  const kyc = { nodeType: 'FunctionCall', expression: { nodeType: 'MemberAccess', memberName: 'meetsKYCRequirement', expression: ident('profile') }, arguments: [msgSender(), ident('v')] };
  assert.deepEqual(isGated([fnDef('a', [ifRevert(not(kyc))])]), { a: false });
});

test('view and pure functions, and internal ones, are not entry points; an override hides what it overrides', () => {
  const baseFn = fnDef('f', [ifRevert(bin('!=', msgSender(), owner()))]);
  const g = gates(
    [fnDef('v', [], { mutability: 'view' }), fnDef('p', [], { mutability: 'pure' }), fnDef('i', [], { visibility: 'internal' }), fnDef('f', [])],
    [base('B', [baseFn])],
  );
  assert.deepEqual(Object.keys(g), ['f']);
  assert.equal(g.f, undefined);
});

// ─── Ledger rules ────────────────────────────────────────────────────────

const entry = (key, gate, modifiers = []) => ({ key, gate, modifiers, mutability: 'nonpayable' });

test('every open entry point needs a row; a row for a gated or missing function is stale', () => {
  const problems = coverageProblems(
    [entry('C.open()', undefined), entry('C.closed()', 'caller test'), entry('C.covered()', undefined)],
    { 'C.covered()': { class: 'user', why: 'x' }, 'C.closed()': { class: 'user', why: 'x' }, 'C.gone()': { class: 'user', why: 'x' } },
  );
  assert.equal(problems.length, 3);
  assert.match(problems[0], /^C\.open\(\): anyone may call/);
  assert.match(problems[1], /^C\.closed\(\): the row is stale/);
  assert.match(problems[2], /^C\.gone\(\): the row names no/);
});

test('an init row needs an initializer modifier', () => {
  const steps = { 'C.initialize()': { class: 'init', why: 'deploy' }, 'C.setup()': { class: 'init', why: 'deploy' } };
  const problems = coverageProblems([entry('C.initialize()', undefined, ['initializer']), entry('C.setup()', undefined, [])], steps);
  assert.deepEqual(problems.map((p) => p.split(':')[0]), ['C.setup()']);
});

test('each class needs its fields, and issue / pr read #<number>', () => {
  const problems = rowProblems({
    'C.a()': { class: 'keeper', pass: 'p', flag: 'F' },
    'C.b()': { class: 'gap', issue: '3097', why: 'x' },
    'C.c()': { class: 'nonsense' },
    'C.d()': { class: 'user', why: 'x' },
  });
  assert.deepEqual(problems, [
    'C.a(): class "keeper" needs `evidence`',
    'C.b(): `issue` must read #<number>',
    `C.c(): class must be one of ${Object.keys(CLASSES).join(', ')}`,
  ]);
});

test('keeper rows name a real pass, flag and sending file; pending rows are refused once the keeper sends them', () => {
  const files = { '/repo/x.ts': "sender.call('label', s, 'stepA', [])" };
  const read = (p) => files[p.replace(/^.*\/x\.ts$/, '/repo/x.ts')];
  const problems = keeperProblems(
    {
      'C.stepA(uint256)': { class: 'keeper', pass: 'p', flag: 'F', evidence: 'x.ts' },
      'C.stepB()': { class: 'keeper', pass: 'q', flag: 'G', evidence: 'x.ts' },
      'C.stepA2()': { class: 'keeper-pending', pass: 'p', flag: 'F', pr: '#1' },
      'C.stepC()': { class: 'keeper-pending', pass: 'p', flag: 'F', pr: '#1' },
      'C.alt()': { class: 'alternative', of: 'C.stepA(uint256)', why: 'x' },
      'C.badAlt()': { class: 'alternative', of: 'C.alt()', why: 'x' },
    },
    { passes: new Set(['p']), flags: new Set(['F']), keeperFiles: [{ path: 'k.ts', text: "functionName: 'stepC'" }], read },
  );
  const expected = [
    /^C\.stepB\(\): pass "q" is not in/,
    /^C\.stepB\(\): flag G is not a keeper configuration key/,
    /^C\.stepB\(\): evidence x\.ts does not send stepB/,
    /^C\.stepC\(\): the keeper now names stepC/,
    /^C\.badAlt\(\): `of` must name a keeper/,
  ];
  assert.equal(problems.length, expected.length, problems.join('\n'));
  problems.forEach((p, i) => assert.match(p, expected[i]));
});

test('a gap row that holds a switch refuses a desired deployment that turns the switch on', () => {
  const gap = { class: 'gap', issue: '#1', why: 'x', holds: 'setX(bool)' };
  const file = (value) => [{ name: 't.desired.json', text: JSON.stringify({ settings: [{ setter: 'setX(bool)', value }] }) }];
  assert.deepEqual(heldSwitchProblems({ 'C.s()': gap }, file('false')), []);
  assert.deepEqual(heldSwitchProblems({ 'C.s()': gap }, [{ name: 't', text: '{}' }]), []);
  const [on, ...rest] = heldSwitchProblems({ 'C.s()': gap }, file('true'));
  assert.equal(rest.length, 0);
  assert.match(on, /^t\.desired\.json: setX\(bool\) is set to "true", and no keeper backs C\.s\(\) \(#1\)/);
  // A value that is not plainly false never reads as off.
  assert.equal(heldSwitchProblems({ 'C.s()': gap }, file(undefined)).length, 1);
  // A gap that holds nothing leaves the settings alone.
  assert.deepEqual(heldSwitchProblems({ 'C.s()': { class: 'gap', issue: '#1', why: 'x' } }, file('true')), []);
  assert.deepEqual(rowProblems({ 'C.s()': gap }), []);
  assert.match(rowProblems({ 'C.s()': { ...gap, holds: 'setX' } })[0], /must name a switch's setter/);
  assert.match(rowProblems({ 'C.s()': { class: 'user', why: 'x', holds: 'setX(bool)' } })[0], /belongs to a "gap" row/);
});

test('a step is sent only by a string literal in code, never by a comment, a mention or an ABI name', () => {
  assert.equal(sendsCall('stepA', "await sender.call('label', d, 'stepA', [d]);"), true);
  assert.equal(sendsCall('stepA', "encodeFunctionData({ abi, functionName: \"stepA\", args })"), true);
  assert.equal(sendsCall('stepA', "// sends 'stepA' later\n/* or 'stepA' */ const x = 1;"), false);
  assert.equal(sendsCall('stepA', 'the pass calls `stepA` once a day'), false);
  assert.equal(sendsCall('stepA', "const ABI = [{ type: 'function', name: 'stepA', inputs: [] }];"), false);
  assert.equal(sendsCall('stepA', "const url = 'https://x/*'; sender.call('l', s, 'stepA', []);"), true);
});

test('pass names and configuration keys are read from the keeper sources', () => {
  assert.deepEqual([...passNames("  {\n    name: 'matcher',\n  },\n    name: 'graceDefault',\n")], ['matcher', 'graceDefault']);
  assert.deepEqual([...envKeys("export const PLAIN_VAR_KEYS = [\n  'KEEPER_ENABLED',\n  'X_ENABLED',\n] as const;")], ['KEEPER_ENABLED', 'X_ENABLED']);
});

// ─── The committed ledger ────────────────────────────────────────────────

test('the committed ledger is well formed and its keeper references hold', async () => {
  const steps = readLedger(readFileSync(LEDGER_FILE, 'utf8'));
  assert.deepEqual(rowProblems(steps), []);
  const { readdirSync } = await import('node:fs');
  const { join, dirname } = await import('node:path');
  const keeperSrc = dirname(PASS_SCHEDULE);
  const keeperFiles = [];
  const visit = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) visit(p);
      else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) keeperFiles.push({ path: p, text: readFileSync(p, 'utf8') });
    }
  };
  visit(keeperSrc);
  const read = (p) => {
    try {
      return readFileSync(p, 'utf8');
    } catch {
      return undefined;
    }
  };
  assert.deepEqual(
    keeperProblems(steps, {
      passes: passNames(readFileSync(PASS_SCHEDULE, 'utf8')),
      flags: envKeys(readFileSync(KEEPER_ENV, 'utf8')),
      keeperFiles,
      read,
    }),
    [],
  );
});

// ─── Steps that may rest on the primary price alone ──────────────────────

const LIB = (close, own, extra = '') => `library LibCloseOutRead {
  bytes4 internal constant TRIGGER_A = bytes4(keccak256("triggerA(uint256)"));
  bytes4 internal constant TRIGGER_B = bytes4(
      keccak256("triggerB(uint256,(uint256,bytes)[])")
  );
  bytes4 internal constant RUN_C = bytes4(keccak256("inner(uint256)"));
  ${extra}
  function closeOut(bytes4 s) internal pure returns (bool) { return ${close}; }
  function ownProtection(bytes4 s) internal pure returns (bool) { return ${own}; }
}`;

const MARKED = {
  'C.triggerA(uint256)': { class: 'user', why: 'x', closeOutPrice: 'closeOut' },
  'C.triggerB(uint256,struct:X.Y[])': { class: 'user', why: 'x', closeOutPrice: 'closeOut' },
  'C.runC(uint256)': { class: 'user', why: 'x', closeOutPrice: 'ownProtection', closeOutEntry: 'inner' },
  'C.other()': { class: 'user', why: 'x' },
};

test('the closeOutPrice marks equal the two lists, both ways', () => {
  assert.deepEqual(closeOutPriceProblems(MARKED, LIB('s == TRIGGER_A || s == TRIGGER_B', 's == RUN_C')), []);
  const { 'C.triggerB(uint256,struct:X.Y[])': _dropped, ...fewer } = MARKED;
  assert.match(closeOutPriceProblems(fewer, LIB('s == TRIGGER_A || s == TRIGGER_B', 's == RUN_C')).join(), /^LibCloseOutRead\.closeOut holds triggerB/);
  const more = { ...MARKED, 'C.withdraw()': { class: 'user', why: 'x', closeOutPrice: 'closeOut' } };
  assert.match(closeOutPriceProblems(more, LIB('s == TRIGGER_A || s == TRIGGER_B', 's == RUN_C')).join(), /^C\.withdraw\(\): marked/);
  const moved = closeOutPriceProblems(MARKED, LIB('s == TRIGGER_A || s == TRIGGER_B || s == RUN_C', 's == RUN_C'));
  assert.equal(moved.length, 1);
});

test('a list the check cannot read, or an unlisted constant, fails it', () => {
  assert.match(closeOutPriceProblems(MARKED, LIB('s == TRIGGER_A || known(s)', 's == RUN_C')).join('\n'), /cannot read `known\(s\)`/);
  assert.match(closeOutPriceProblems(MARKED, LIB('s == TRIGGER_A || s == TRIGGER_B', 's == RUN_C', 'bytes4 internal constant ODD = bytes4(keccak256("odd()"));')).join(), /ODD \(odd\) is on neither list/);
  assert.match(closeOutPriceProblems(MARKED, 'library LibCloseOutRead {}').join('\n'), /closeOut: not one/);
});

test('the marks have their own shape, and a step that saves a price carries the guard', () => {
  assert.deepEqual(
    rowProblems({
      'C.a()': { class: 'user', why: 'x', closeOutPrice: 'everything' },
      'C.b()': { class: 'user', why: 'x', closeOutEntry: 'inner' },
      'C.c()': { class: 'user', why: 'x', savesPrice: true, closeOutPrice: 'closeOut' },
    }).map((p) => p.split(':')[0]),
    ['C.a()', 'C.b()', 'C.c()'],
  );
  const steps = { 'C.save()': { class: 'user', why: 'x', savesPrice: true } };
  assert.deepEqual(coverageProblems([entry('C.save()', undefined, ['nonReentrant'])], steps), []);
  assert.deepEqual(coverageProblems([entry('C.save()', undefined, ['onlyBetweenSteps'])], steps), []);
  assert.match(coverageProblems([entry('C.save()', undefined)], steps).join(), /carries neither nonReentrant nor onlyBetweenSteps/);
});

test('launch fields: required only on a keeper row, one reason per flag', () => {
  const k = { class: 'keeper', pass: 'p', flag: 'F', evidence: 'x.ts' };
  assert.deepEqual(rowProblems({ 'C.ok()': { ...k, launch: 'required', reason: 'liveness' }, 'C.f()': { ...k, flag: 'G', launch: 'required', reason: 'with-feature', feature: 'setX(bool)' } }), []);
  const one = (row) => rowProblems({ 'C.a()': row }).join('\n');
  assert.match(one({ ...k, reason: 'cost' }), /`reason` belongs to a row with/);
  assert.match(one({ ...k, launch: 'yes', reason: 'cost' }), /must be "required" or absent/);
  assert.match(one({ ...k, launch: 'required' }), /`reason` must be one of/);
  assert.match(one({ ...k, launch: 'required', reason: 'with-feature' }), /`feature` goes with/);
  const promised = (feature) => one({ ...k, launch: 'required', reason: 'promised', ...(feature ? { feature } : {}) });
  assert.match(promised(), /`feature` goes with/);
  for (const f of ['always', 'setX(bool)', 'keeper.lockByChat']) assert.equal(promised(f), '');
  assert.match(promised('keeper.other'), /must be a setter's signature, "always" or one of keeper\.lockByChat/);
  assert.match(one({ ...k, launch: 'required', reason: 'with-feature', feature: 'always' }), /must be a setter's signature or one of/);
  assert.equal(one({ ...k, launch: 'required', reason: 'screening', feature: 'always' }), '');
  const gap = { class: 'gap', issue: '#1', why: 'x', launch: 'required' };
  assert.equal(one({ ...gap, feature: 'setX(bool)' }), '');
  assert.match(one({ ...gap, feature: 'always' }), /a "gap" row required at launch names the switch/);
  assert.match(one({ ...gap, feature: 'setX(bool)', reason: 'liveness' }), /and no `reason`/);
  assert.match(one({ class: 'user', why: 'x', launch: 'required', reason: 'cost' }), /only a "keeper" or "gap" row/);
  assert.match(rowProblems({ 'C.a()': { ...k, launch: 'required', reason: 'cost' }, 'C.b()': { ...k, launch: 'required', reason: 'liveness' } }).join('\n'), /another launch reason on C\.a\(\)/);
});

test('a required step makes the flag of its pass required too', () => {
  const m = launchFlags({ 'C.a()': { flag: 'STEP', parent: 'PASS', launch: 'required', reason: 'liveness' }, 'C.b()': { flag: 'OTHER' } });
  assert.deepEqual([...m.keys()], ['STEP', 'PASS']);
  // A reason a row states for the pass itself wins over the one its step brings.
  const own = launchFlags({
    'C.a()': { flag: 'STEP', parent: 'PASS', launch: 'required', reason: 'with-feature', feature: 'setX(bool)' },
    'C.p()': { flag: 'PASS', launch: 'required', reason: 'promised', feature: 'always' },
    'C.g()': { class: 'gap', launch: 'required', feature: 'setX(bool)' },
  }, { required: { TELL: { reason: 'promised', feature: 'always', parent: 'UP', what: 'tells' }, SOME: { reason: 'promised', feature: 'setX(bool)', parent: 'UP2', what: 's' }, ALL: { reason: 'screening', feature: 'always', parent: 'UP2', what: 'a' } } });
  // A pass two steps need is required in the wider of the two places.
  assert.deepEqual(own.get('UP2'), { reason: 'screening', feature: 'always', step: 'a' });
  assert.equal(own.get('PASS').feature, 'always');
  assert.deepEqual([...own.keys()], ['STEP', 'PASS', 'TELL', 'SOME', 'ALL', 'UP', 'UP2']);
});

test('every flag the keeper reads is on the list, or says why not', () => {
  const steps = { 'C.a()': { class: 'keeper', flag: 'A_ENABLED', launch: 'required', reason: 'liveness' }, 'C.b()': { class: 'keeper', flag: 'B_ENABLED' } };
  const why = 'a reason long enough to read';
  const need = { reason: 'promised', feature: 'always', what: 'tells' };
  const known = new Set(['A_ENABLED', 'B_ENABLED', 'T_ENABLED', 'SOME_URL']);
  const run = (flags, k = known) => flagProblems(steps, flags, k, new Map([['T_ENABLED', new Map([['a', 'A_ENABLED']])]])).join('\n');
  const good = { required: { T_ENABLED: { ...need, parent: 'A_ENABLED' } }, notRequired: [{ flags: ['B_ENABLED'], why }] };
  assert.equal(run(good), '');
  assert.match(run({ ...good, notRequired: [] }), /^B_ENABLED: the keeper reads this flag and the ledger does not say/);
  assert.match(run(good, new Set([...known, 'NEW_ENABLED'])), /^NEW_ENABLED: the keeper reads this flag/);
  assert.match(run({ ...good, notRequired: [{ flags: ['B_ENABLED'], why: 'no' }] }), /`why` of at least 20/);
  assert.match(run({ ...good, notRequired: [{ flags: ['B_ENABLED', 'A_ENABLED'], why }] }), /A_ENABLED is required \(C\.a\(\)\)/);
  assert.match(run({ ...good, notRequired: [{ flags: ['B_ENABLED', 'GONE_ENABLED'], why }] }), /GONE_ENABLED is not a keeper configuration key/);
  assert.match(run({ ...good, required: { T_ENABLED: need } }), /`parent` must be A_ENABLED/);
  assert.match(run({ ...good, required: { ...good.required, B_ENABLED: need } }), /a row carries this flag/);
  assert.equal(run({ ...good, needsOneOf: { B_ENABLED: ['T_ENABLED'] } }), '');
  assert.match(run({ ...good, needsOneOf: { B_ENABLED: [] } }), /needsOneOf\.B_ENABLED: must list/);
  assert.match(run({ ...good, needsOneOf: { B_ENABLED: ['GONE_ENABLED'] } }), /needsOneOf: GONE_ENABLED is not a keeper configuration key/);
});

test('a feature with a step no keeper runs is named as a launch gap', () => {
  assert.deepEqual(launchGaps({ 'C.a()': { class: 'gap', issue: '#1', launch: 'required', feature: 'setX(bool)' }, 'C.b()': { class: 'gap', issue: '#2' } }), [{ step: 'C.a()', feature: 'setX(bool)', issue: '#1' }]);
});

test('a row names the pass flag its step sits under, as the keeper code has it', () => {
  const file = { path: 'k.ts', text: "if (!passIsArmed(env, 'p', 'PASS')) return;\nsubStepArmed(env, 'p', 'step 1 (x)', 'STEP'); // passIsArmed(env, 'q', 'NO')\npassIsArmed(env, 'm'); subStepArmed(env, 'm', 'y', 'FREE');" };
  assert.deepEqual(stepParents([file]), new Map([['STEP', new Map([['p', 'PASS']])], ['FREE', new Map([['m', undefined]])]]));
  const run = (row) => keeperProblems({ 'C.go()': { class: 'keeper', pass: 'p', evidence: 'x', ...row } }, { passes: new Set(['p']), flags: new Set(['STEP', 'FREE', 'PASS']), keeperFiles: [file], read: () => "'go'" });
  assert.deepEqual(run({ flag: 'STEP', parent: 'PASS' }), []);
  assert.deepEqual(run({ flag: 'FREE' }), []);
  assert.match(run({ flag: 'STEP' })[0], /gated by PASS; name it as `parent`/);
  assert.match(run({ flag: 'FREE', parent: 'PASS' })[0], /not the flag of a pass FREE is a step of/);
});

test('one flag may arm a step in several passes, and each row names its own pass flag', () => {
  const files = [
    { path: 'a.ts', text: "passIsArmed(env, 'a', 'A'); subStepArmed(env, 'a', 'x', 'SHARED');" },
    { path: 'b.ts', text: "passIsArmed(env, 'b', 'B'); subStepArmed(env, 'b', 'x', 'SHARED');" },
    { path: 'm.ts', text: "passIsArmed(env, 'm'); subStepArmed(env, 'm', 'x', 'SHARED');" },
  ];
  const run = (row) => keeperProblems({ 'C.go()': { class: 'keeper', flag: 'SHARED', evidence: 'x', ...row } }, { passes: new Set(['a', 'b', 'm']), flags: new Set(['SHARED']), keeperFiles: files, read: () => "'go'" });
  assert.deepEqual(run({ pass: 'a', parent: 'A' }), []);
  assert.deepEqual(run({ pass: 'b', parent: 'B' }), []);
  assert.deepEqual(run({ pass: 'm' }), []);
  assert.match(run({ pass: 'b', parent: 'A' })[0], /gated by B; name it as `parent`/);
  assert.match(run({ pass: 'm', parent: 'A' })[0], /not the flag of a pass SHARED is a step of/);
});

test('every step and pass gate in the keeper is written in the shape stepParents reads', async () => {
  const { globSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const dir = dirname(PASS_SCHEDULE);
  let seen = 0;
  for (const f of globSync('**/*.ts', { cwd: dir })) {
    const code = stripComments(readFileSync(join(dir, f), 'utf8')).replace(/export function (subStepArmed|passIsArmed)\(/g, '');
    const steps = [...code.matchAll(/\bsubStepArmed\(/g)].length;
    const read = [...code.matchAll(/\bsubStepArmed\(\s*\w+,\s*'\w+',\s*'[^']*',\s*'[A-Z0-9_]+'/g)].length;
    assert.equal(read, steps, `${f}: subStepArmed`);
    const gates = [...code.matchAll(/\bpassIsArmed\(/g)].length;
    const readGates = [...code.matchAll(/\bpassIsArmed\(\s*\w+,\s*'\w+'(,\s*'[A-Z0-9_]+')?\)/g)].length;
    assert.equal(readGates, gates, `${f}: passIsArmed`);
    seen += steps;
  }
  assert.ok(seen > 0);
});

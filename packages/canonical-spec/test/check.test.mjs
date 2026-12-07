// The folder check (#3948, CanonicalSpecDesign §4 and §16 tests 1–6, 9, 17, 25, 37, 38).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFile } from '../src/parse.mjs';
import { approvalHash, checkSpec, hashWord, neighbours } from '../src/check.mjs';
import { main } from '../bin/check.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const STMT = (id, kind, extra = '', body = 'The withdrawal is refused, and nothing moves.') => `### ${id} · ${kind}

**Who:** the vault's owner.
**When:** a withdrawal asks for more than the free balance.

${body}

${extra}- **Tests owed:** the defaults for a ${kind}.
`;

const REFUSAL = (id) => STMT(id, 'refusal', '- **Refused as:** more than the free balance.\n');

const RECORD = (rows, extra = '') => `# Record

| Id | Mark | Sources | Build |
| --- | --- | --- | --- |
${rows.map((r) => `| ${r[0]} | ${r[1] ?? 'K'} | ${r[2] ?? 'OP "3.3", the Owner row'} | built |`).join('\n')}
${extra}`;

// Folder mode needs an approval hash on every record entry. Tests that are
// not about approval get one signed for each statement as written; a test
// about approval passes `sign: false` or writes its own Approved column.
const sign = (parsed) => {
  const hashOf = new Map(parsed.flatMap((p) => p.statements).map((x) => [x.id, approvalHash(x)]));
  return parsed.map((p) => {
    const text = p.lines.map((l) => l.t).join('\n');
    if (!/^\| Id \| Mark \| Sources \| Build \|$/m.test(text)) return p;
    const signed = text
      .replace(/^\| Id \| Mark \| Sources \| Build \|$/m, '| Id | Mark | Sources | Build | Approved |')
      .replace(/^\| --- \| --- \| --- \| --- \|$/m, '| --- | --- | --- | --- | --- |')
      .replace(/^(\| ([A-Z]{3}-\d{3}) \|.*\|)$/gm, (row, r, id) => `${r} ${hashOf.get(id) ?? ''} |`);
    return parseFile(p.file, signed);
  });
};
const run = (files, opts = {}) => {
  const parsed = files.map(([name, text]) => parseFile(name, text));
  return checkSpec((opts.mode ?? 'folder') === 'folder' && opts.sign !== false ? sign(parsed) : parsed, opts);
};
const rules = (f) => f.map((x) => x.rule);
const has = (f, rule, re) => f.some((x) => x.rule === rule && re.test(x.message));

test('a clean statement with its record passes', () => {
  const f = run([['vlt.md', `# Vaults\n\n## 1. Out\n\n${REFUSAL('VLT-012')}`], ['record.md', RECORD([['VLT-012']])]]);
  assert.deepEqual(f, []);
});

test('test 1: duplicate id, retired id, date, issue reference, figure, code name and a long line are refused, each with the line', () => {
  const retired = '\n| Id | Retired by |\n| --- | --- |\n| VLT-013 | owner approval 2026-11-22 |\n';
  const files = [
    ['vlt.md', [
      REFUSAL('VLT-012'),
      REFUSAL('VLT-012'),
      REFUSAL('VLT-013'),
      STMT('VLT-014', 'rule', '', 'The rule changed on 2026-11-22 under #3900.'),
      STMT('VLT-015', 'rule', '', 'At most 25 items are listed.'),
      STMT('VLT-016', 'rule', '', 'The vault calls withdrawERC20 to pay.'),
      STMT('VLT-017', 'rule', '', `${'A very long sentence '.repeat(6)}ends here.`),
    ].join('\n')],
    ['record.md', RECORD([['VLT-012'], ['VLT-013'], ['VLT-014'], ['VLT-015'], ['VLT-016'], ['VLT-017']], retired)],
  ];
  const f = run(files);
  assert.ok(has(f, 'duplicate', /VLT-012 is used twice/));
  assert.ok(has(f, 'retired', /VLT-013 is a retired id/));
  assert.ok(has(f, 'date', /VLT-014: a date/));
  assert.ok(has(f, 'issue', /VLT-014: an issue/));
  assert.ok(has(f, 'figure', /VLT-015: a figure, "25"/));
  assert.ok(has(f, 'code', /VLT-016: a word shaped like code, "withdrawERC20"/));
  assert.ok(f.some((x) => x.rule === 'line' && x.line > 0));
  for (const x of f) assert.ok(x.file && x.line > 0, `every finding names its file and line: ${JSON.stringify(x)}`);
});

test('one and zero, ids, parameter ids and section numbers are not figures', () => {
  const body = 'One record is made, and zero or 1 moves follow (VLT-001, section 3.2, [PRM-001]).';
  const f = run([
    ['vlt.md', STMT('VLT-012', 'rule', '', body) + STMT('VLT-001', 'rule')],
    ['record.md', RECORD([['VLT-012'], ['VLT-001']])],
    ['parameters.md', '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | The escape period | 7 |\n'],
  ]);
  assert.deepEqual(f, []);
});

test('test 2: a fund movement without rounding and a never without a threat id are refused', () => {
  const fm = STMT('VLT-020', 'fund movement', '- **From:** the owner\'s vault.\n- **To:** the other party\'s vault.\n- **Comes to rest in:** the other party\'s vault.\n- **Amount:** the amount owed.\n');
  const nv = STMT('VLT-021', 'never', '- **Against:** the attack on the vault.\n- **Watch:** every fall in a balance has a record.\n');
  const f = run([['vlt.md', fm + nv], ['record.md', RECORD([['VLT-020'], ['VLT-021']])]]);
  assert.ok(has(f, 'part', /VLT-020: a fund movement needs \*\*Rounding:\*\*/));
  assert.ok(has(f, 'part', /VLT-021: \*\*Against:\*\* names no threat id/));
});

test('test 3 and 37: no record entry, and a new entry: draft mode takes what raised it, folder mode needs the owner\'s approval', () => {
  const f1 = run([['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([])]]);
  assert.ok(has(f1, 'record', /VLT-012 has no entry in the record/));
  const raised = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'N', 'Raised by VLT-M15']])]];
  assert.deepEqual(rules(run(raised, { mode: 'draft' })), []);
  assert.ok(has(run(raised, { mode: 'folder' }), 'record', /enters the folder only with the owner's approval/));
  const approved = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'N', 'Owner approval 2026-11-22, question 1']])]];
  assert.deepEqual(rules(run(approved, { mode: 'folder' })), []);
  const nothing = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'N', 'Nothing states it.']])]];
  assert.ok(has(run(nothing, { mode: 'draft' }), 'record', /names what raised it/));
  assert.ok(has(run(nothing, { mode: 'folder' }), 'record', /owner's approval/));
});

test('test 4: an approved statement edited without a new approval is refused', () => {
  const text = REFUSAL('VLT-012');
  const s = parseFile('vlt.md', text).statements[0];
  const rec = (h) => `| Id | Mark | Sources | Approved |\n| --- | --- | --- | --- |\n| VLT-012 | K | OP "3.3" | ${h} |\n`;
  assert.deepEqual(run([['vlt.md', text], ['record.md', rec(approvalHash(s))]]), []);
  const edited = text.replace('nothing moves', 'nothing at all moves');
  assert.ok(has(run([['vlt.md', edited], ['record.md', rec(approvalHash(s))]]), 'approval', /differs from the text the owner approved/));
});

test('folder mode refuses a record entry with no approval hash; draft mode takes it', () => {
  const files = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012']])]];
  assert.ok(has(run(files, { sign: false }), 'approval', /VLT-012: the record entry carries no approval hash/));
  assert.deepEqual(run(files, { mode: 'draft' }), []);
});

test('a parameter defined in two rows is refused, with both places', () => {
  const f = run([
    ['vlt.md', STMT('VLT-012', 'rule', '', 'The wait is [PRM-001].')],
    ['record.md', RECORD([['VLT-012']])],
    ['parameters.md', '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | The wait | 7 days |\n| PRM-001 | The wait | 30 days |\n'],
  ]);
  assert.ok(has(f, 'parameter', /PRM-001 has two rows \(also parameters\.md:3\)/), JSON.stringify(f));
});

test('a held id (900 to 999) the public check does not hold is never reported missing; a retired one still is', () => {
  const retired = '\n| Id | Retired by |\n| --- | --- |\n| VLT-902 | owner approval 2026-11-22 |\n';
  const ok = run([['vlt.md', STMT('VLT-012', 'rule', '', 'As VLT-901 holds.')], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(!has(ok, 'reference', /VLT-901/), JSON.stringify(ok));
  const gone = run([['vlt.md', STMT('VLT-012', 'rule', '', 'As VLT-902 holds.')], ['record.md', RECORD([['VLT-012']], retired)]]);
  assert.ok(has(gone, 'reference', /VLT-012 cites VLT-902, which is retired/));
});

const MODEL = (rows, refusals, states = '- Not created (start): no vault.\n- Open: a vault.\n- Recovered (end): a recovered vault.') => `
### Model: a vault

**States:**
${states}

**Steps:**
| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
${rows.join('\n')}

**Refusals out of state:**
| Step | Refused by |
| --- | --- |
${refusals.join('\n')}

**Accounts:**
- A vault's free balance.
`;

test('test 5: a step with no refusal out of state, two rows it cannot tell apart, and an end state no route reaches are refused', () => {
  const stmts = REFUSAL('VLT-012') + STMT('VLT-013', 'rule');
  const model = MODEL(
    ['| Not created | Create | Anyone | VLT-013 | Open |', '| Open | Withdraw | The owner | VLT-012 | Open |', '| Open | Withdraw | The owner | VLT-012 | Open |'],
    ['| Create | VLT-012 |'],
  );
  const f = run([['vlt.md', stmts + model], ['record.md', RECORD([['VLT-012'], ['VLT-013']])]]);
  assert.ok(has(f, 'model', /the step "Withdraw" has no refusal out of state/));
  assert.ok(has(f, 'model', /two rows it cannot tell apart/));
  assert.ok(has(f, 'model', /no route from "Not created" reaches the end state "Recovered"/));
});

test('a refusal out of state may name the state it is refused from: one of its states, and not one its step runs from', () => {
  const stmts = REFUSAL('VLT-012') + STMT('VLT-013', 'rule');
  const rows = ['| Not created | Create | Anyone | VLT-013 | Open |', '| Open | Recover | The owner | VLT-013 | Recovered |'];
  const ok = run([['vlt.md', stmts + MODEL(rows, ['| Create | From Open: while one is open, VLT-012 |', '| Recover | VLT-012 |'])], ['record.md', RECORD([['VLT-012'], ['VLT-013']])]]);
  assert.ok(!ok.some((x) => /is refused from/.test(x.message)), JSON.stringify(ok));
  const unknown = run([['vlt.md', stmts + MODEL(rows, ['| Create | From Locked: while locked, VLT-012 |', '| Recover | VLT-012 |'])], ['record.md', RECORD([['VLT-012'], ['VLT-013']])]]);
  assert.ok(has(unknown, 'model', /the refusal of "Create" is refused from "Locked", which is not in its States list/));
  const runs = run([['vlt.md', stmts + MODEL(rows, ['| Create | From Not created: before one exists, VLT-012 |', '| Recover | VLT-012 |'])], ['record.md', RECORD([['VLT-012'], ['VLT-013']])]]);
  assert.ok(has(runs, 'model', /the refusal of "Create" is refused from "Not created", a state the step runs from/));
});

test('a model: a held citation passes, a missing dimension citation and a figure in its text are refused', () => {
  const stmts = REFUSAL('VLT-012') + STMT('VLT-013', 'rule');
  const model = MODEL(
    ['| Not created | Create | Anyone | VLT-013 | Open |', '| Open | Recover | The owner | VLT-905 | Recovered |'],
    ['| Create | VLT-012 |', '| Recover | VLT-012 |'],
    '- Not created (start): no vault.\n- Open: a vault holding under 25 units.\n- Recovered (end): a recovered vault.',
  ) + '\n**Dimensions:**\n| Dimension | Values | Named by |\n| --- | --- | --- |\n| Wait | 30 days, 60 days | VLT-099 |\n';
  const f = run([['vlt.md', stmts + model], ['record.md', RECORD([['VLT-012'], ['VLT-013']])]]);
  assert.ok(!f.some((x) => /VLT-905/.test(x.message)), JSON.stringify(f));
  assert.ok(has(f, 'model', /the dimension "Wait" is named by VLT-099, which does not exist/), JSON.stringify(f));
  assert.ok(has(f, 'figure', /model "a vault": a figure, "25"/));
  assert.ok(has(f, 'figure', /model "a vault": a figure, "30"/));
});

test('a model row that cites no statement is refused, and a fund movement resting outside the model\'s accounts', () => {
  const fm = STMT('VLT-020', 'fund movement', '- **From:** the owner\'s vault.\n- **To:** a wallet.\n- **Comes to rest in:** a pool.\n- **Amount:** the amount owed.\n- **Rounding:** down, in the vault\'s favour.\n');
  const model = MODEL(['| Not created | Create | Anyone | | Open |', '| Open | Recover | The owner | VLT-020 | Recovered |'], ['| Create | VLT-020 |', '| Recover | VLT-020 |']);
  const f = run([['vlt.md', fm + model], ['record.md', RECORD([['VLT-020']])]]);
  assert.ok(has(f, 'model', /the row Not created → Create → Open cites no statement/));
  assert.ok(has(f, 'account', /comes to rest in "a pool", a kind of account no model of VLT lists/));
});

test('test 6: the neighbours report lists statements sharing a thing and a step', () => {
  const model = MODEL(['| Open | Withdraw | The owner | VLT-012, VLT-013 | Open |'], ['| Withdraw | VLT-014 |']);
  const g = neighbours([parseFile('vlt.md', model)]);
  assert.deepEqual(g, [{ model: 'a vault', step: 'Withdraw', ids: ['VLT-012', 'VLT-013', 'VLT-014'] }]);
});

test('test 9 and 38: a reference to a retired id is refused; an owed reference needs its record row and a domain not complete', () => {
  const retired = '\n| Id | Retired by |\n| --- | --- |\n| VLT-013 | owner approval 2026-11-22 |\n';
  const f1 = run([['vlt.md', STMT('VLT-012', 'rule', '', 'This holds with VLT-013.')], ['record.md', RECORD([['VLT-012']], retired)]]);
  assert.ok(has(f1, 'reference', /cites VLT-013, which is retired/));
  const owed = STMT('VLT-012', 'rule', '', 'The treasury is elsewhere (DPL owed: where the treasury is).');
  const listed = '\n| Owed | Cited by |\n| --- | --- |\n| DPL owed: where the treasury is | VLT-012 |\n';
  assert.deepEqual(run([['vlt.md', owed], ['record.md', RECORD([['VLT-012']], listed)]]), []);
  assert.ok(has(run([['vlt.md', owed], ['record.md', RECORD([['VLT-012']])]]), 'owed', /not listed in its domain's record/));
  assert.ok(has(run([['vlt.md', owed], ['record.md', RECORD([['VLT-012']], listed)]], { completeDomains: new Set(['DPL']) }), 'owed', /names a domain that is complete/));
  const named = run([['vlt.md', STMT('VLT-012', 'rule', '', 'Who may change it is in the authority domain.')], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(named, 'reference', /refers to another domain by name/));
  const unloaded = run([['vlt.md', STMT('VLT-012', 'rule', '', 'As DPL-004 says.')], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(unloaded, 'reference', /no statement of DPL is in the checked set/));
});

test('test 17: a mistake with no answer, with two, or with a warn-only answer with no reason is refused', () => {
  const mistakes = `## 1\n\n### VLT-M01 · A zero amount\n\n**Who:** the owner.\n\n### VLT-M02 · Wrong unit\n\n**Who:** the owner.\n\n### VLT-M03 · Approving the vault\n\n**Who:** the owner.\n**Answered by:** VLT-014.\n`;
  const a = STMT('VLT-012', 'refusal', '- **Refused as:** zero.\n- **For the mistake:** VLT-M02, refuse.\n');
  const b = STMT('VLT-013', 'rule', '- **For the mistake:** VLT-M02, bound.\n');
  const c = STMT('VLT-014', 'rule', '- **For the mistake:** VLT-M03, warn only.\n');
  const f = run([['vlt.md', a + b + c], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012'], ['VLT-013'], ['VLT-014']])]]);
  assert.ok(has(f, 'mistake', /VLT-M01 \(A zero amount\) has no answering statement/));
  assert.ok(has(f, 'mistake', /VLT-M02 is answered by 2 statements \(VLT-012, VLT-013\)/));
  assert.ok(has(f, 'mistake', /VLT-014: a warn-only answer needs its reason/));
  const reasoned = STMT('VLT-014', 'rule', '- **For the mistake:** VLT-M03, warn only, because the contract cannot tell the two apart.\n');
  assert.ok(!has(run([['vlt.md', reasoned], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-014']])]]), 'mistake', /VLT-014/));
});

test('a mistake waiting for a section: accepted while unanswered and its domain is not complete, refused once answered or once the domain is complete', () => {
  const mistakes = '### VLT-M30 · Locking by mistake\n\n**Who:** the owner.\n**Waits for:** vault section 5\n\n### VLT-M31 · Empty mark\n\n**Waits for:**\n';
  const draft = run([['mistakes.md', mistakes]], { mode: 'draft' });
  assert.ok(!has(draft, 'mistake', /VLT-M30/), JSON.stringify(draft));
  assert.ok(has(draft, 'mistake', /VLT-M31: \*\*Waits for:\*\* names no section/));
  assert.ok(!has(run([['mistakes.md', mistakes]]), 'mistake', /VLT-M30/), 'the folder takes it while VLT is not complete');
  assert.ok(has(run([['mistakes.md', mistakes]], { completeDomains: new Set(['VLT']) }), 'mistake', /VLT-M30 still waits for vault section 5, but VLT is marked complete/));
  const a = STMT('VLT-012', 'rule', '- **For the mistake:** VLT-M30, undo.\n');
  const answered = run([['vlt.md', a], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]], { mode: 'draft' });
  assert.ok(has(answered, 'mistake', /VLT-M30 is answered by VLT-012 but still marked as waiting for vault section 5/));
});

test('a mistake answer "VLT-M15, M18 and M21, refuse" answers all three', () => {
  const mistakes = '### VLT-M15 · a\n\n**Answered by:** VLT-012.\n\n### VLT-M18 · b\n\n**Answered by:** VLT-012.\n\n### VLT-M21 · c\n\n**Answered by:** VLT-012.\n';
  const a = STMT('VLT-012', 'refusal', '- **Refused as:** more.\n- **For the mistake:** VLT-M15, M18 and M21, refuse.\n');
  assert.deepEqual(run([['vlt.md', a], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]]), []);
});

test('test 25: a block the parser cannot read stops with its file and line, and the statement is still counted', () => {
  const bad = `${REFUSAL('VLT-012')}\nA stray paragraph after the parts.\n`;
  const parsed = parseFile('vlt.md', bad);
  assert.equal(parsed.statements.length, 1, 'the statement is not silently dropped');
  const f = checkSpec([parsed, parseFile('record.md', RECORD([['VLT-012']]))]);
  assert.ok(f.some((x) => x.rule === 'unreadable' && x.file === 'vlt.md' && x.line === 11), JSON.stringify(f));
  const shaped = parseFile('vlt.md', '### VLT-099 · rul\n\n**Who:** x.\n');
  assert.equal(shaped.errors.length, 1);
  assert.match(shaped.errors[0].message, /a heading shaped like a statement's that is not one/);
});

test('an unknown part, a missing Who, and a body over eight lines are refused', () => {
  const unknown = STMT('VLT-012', 'rule', '- **Because:** reasons.\n');
  const noWho = '### VLT-013 · rule\n\n**When:** always.\n\nIt holds.\n\n- **Tests owed:** the defaults for a rule.\n';
  const long = STMT('VLT-014', 'rule', '', Array.from({ length: 9 }, (_, i) => `Line ${i ? 'more' : 'first'} of the body.`).join('\n'));
  const f = run([['vlt.md', unknown + noWho + long], ['record.md', RECORD([['VLT-012'], ['VLT-013'], ['VLT-014']])]]);
  assert.ok(has(f, 'unreadable', /unknown part "Because"/));
  assert.ok(has(f, 'part', /VLT-013: no \*\*Who:\*\*/));
  assert.ok(has(f, 'part', /VLT-014: a body of 9 lines/));
});

test('test 30: a refused word fails the check, and the list holds only its hash', () => {
  const salt = 'test-salt';
  const wording = { salt, refused: { '*': [hashWord(salt, 'liquidity pool')] } };
  assert.ok(!JSON.stringify(wording).includes('liquidity pool'));
  const f = run([['vlt.md', STMT('VLT-012', 'rule', '', 'The funds sit in a Liquidity  Pool.')], ['record.md', RECORD([['VLT-012']])]], { wording });
  assert.ok(has(f, 'wording', /refuses \(2 words/));
});

test('the glossary\'s term is required where it lists the word not to use', () => {
  const glossary = '| Term | Meaning | Instead of |\n| --- | --- | --- |\n| instant market | Where Auto-lend slots are filled | pool, liquidity pool |\n';
  const f = run([['vlt.md', STMT('VLT-012', 'rule', '', 'The slot joins the pool.')], ['glossary.md', glossary], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'glossary', /"pool": the glossary's word for it is "instant market"/));
});

test('parameters: one no statement uses, and an id the table lacks, are refused', () => {
  const params = '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | The escape period | 7 |\n| PRM-002 | Unused | 3 |\n';
  const f = run([['vlt.md', STMT('VLT-012', 'rule', '', 'It waits [PRM-001] and [PRM-009].')], ['parameters.md', params], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'parameter', /PRM-002 \(Unused\) is used by no statement/));
  assert.ok(has(f, 'parameter', /VLT-012 names PRM-009, which the parameters table lacks/));
});

test('test 42: a held statement sits in the held range; the public check reports nothing missing for it', () => {
  const held = STMT('VLT-901', 'rule · held');
  const parsedHeld = parseFile('held.md', held);
  assert.equal(parsedHeld.statements[0].held, true);
  const f = checkSpec([parsedHeld, parseFile('record.md', RECORD([['VLT-901']]))]);
  assert.deepEqual(f.filter((x) => x.rule === 'held'), []);
  const wrong = checkSpec([parseFile('held.md', STMT('VLT-050', 'rule · held')), parseFile('record.md', RECORD([['VLT-050']]))]);
  assert.ok(has(wrong, 'held', /outside the held range/));
});

test('a statement, mistake or model heading at the wrong level is unreadable, never dropped', () => {
  const p = parseFile('vlt.md', `## VLT-012 · rule\n\n**Who:** the owner.\n\n#### VLT-M04 · a slip\n\n# Model: a vault\n`);
  const lines = p.errors.map((e) => e.line);
  assert.deepEqual(lines, [1, 5, 7], JSON.stringify(p.errors));
  assert.ok(p.errors.every((e) => /a level-3 heading at the first column/.test(e.message)));
});

test('the README is found when files are named, not only when the folder is', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-'));
  const owed = STMT('VLT-012', 'rule', '', 'The rest is held as (DPL owed: where the treasury is).');
  writeFileSync(join(dir, 'vlt.md'), owed);
  writeFileSync(join(dir, 'record.md'), RECORD([['VLT-012']], '\n| Owed | Cited by |\n| --- | --- |\n| DPL owed: where the treasury is | VLT-012 |\n'));
  writeFileSync(join(dir, 'README.md'), '| Code | Domain | Status |\n| --- | --- | --- |\n| DPL | Deploy | complete |\n');
  const quiet = (fn) => { const [l, e] = [console.log, console.error]; console.log = console.error = () => {}; try { return fn(); } finally { console.log = l; console.error = e; } };
  assert.equal(quiet(() => main(['--draft', dir])), 1);
  assert.equal(quiet(() => main(['--draft', join(dir, 'vlt.md'), join(dir, 'record.md'), join(dir, 'README.md')])), 1, 'the same files, named one by one');
});

test('a held statement released keeps its id in the held range', () => {
  const f = run([['vlt.md', STMT('VLT-901', 'rule')], ['record.md', RECORD([['VLT-901']])]]);
  assert.deepEqual(f.filter((x) => x.rule === 'held'), []);
});

test('folder mode: every entry names a document source or the owner\'s approval; what raised it is a draft note', () => {
  const raisedOnly = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'K', 'Raised by VLT-M15']])]];
  assert.deepEqual(rules(run(raisedOnly, { mode: 'draft' })), []);
  assert.ok(has(run(raisedOnly, { mode: 'folder' }), 'record', /a folder entry names a document source/));
  const approved = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'C', 'Owner approval 2026-11-22, question 4']])]];
  assert.deepEqual(rules(run(approved, { mode: 'folder' })), []);
  for (const src of ['PR, "Reentrancy Guards". Mistake VLT-M08', 'RC section 2, and VLT-M04', 'D2 "The decision"', 'Same paragraph. Mistake VLT-M16']) {
    const doc = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'K', src]])]];
    assert.deepEqual(rules(run(doc, { mode: 'folder' })), [], src);
  }
});

test('a fenced code region is an example: no heading or table in it is read', () => {
  const example = '```\n## VLT-099 · rule\n### VLT-098 · rule\n| Id | Mark | Sources | Build |\n| --- | --- | --- | --- |\n| VLT-098 | K | x | built |\n```\n';
  const p = parseFile('README.md', `# Readme\n\n${example}`);
  assert.deepEqual(p.errors, []);
  assert.deepEqual(p.statements, []);
  assert.deepEqual(p.tables, []);
  const after = parseFile('vlt.md', `${example}\n${REFUSAL('VLT-012')}`);
  assert.deepEqual(after.statements.map((s) => s.id), ['VLT-012']);
});

test('a model row with more cells than its header is unreadable, not truncated', () => {
  const p = parseFile('vlt.md', MODEL(['| Not created | Create | Anyone | VLT-013 | Open | The balance is at least 25. |'], ['| Create | VLT-012 |']));
  assert.ok(p.errors.some((e) => /a table row has 6 cells; its header has 5/.test(e.message)), JSON.stringify(p.errors));
});

test('two mistakes sharing an id are refused', () => {
  const mistakes = '### VLT-M01 · A zero amount\n\n**Who:** the owner.\n\n### VLT-M01 · Sending the wrong asset\n\n**Who:** the owner.\n';
  const answer = STMT('VLT-012', 'refusal', '- **Refused as:** a zero amount.\n- **For the mistake:** VLT-M01, refuse.\n');
  const f = run([['vlt.md', answer], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'duplicate', /VLT-M01 is used twice/), JSON.stringify(f));
});

test('draft mode reads the wording list beside the draft', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-'));
  writeFileSync(join(dir, 'vlt.md'), STMT('VLT-012', 'rule', '', 'The pool pays the owner.'));
  writeFileSync(join(dir, 'record.md'), RECORD([['VLT-012']]));
  writeFileSync(join(dir, 'wording.json'), JSON.stringify({ salt: 's', refused: { '*': [hashWord('s', 'pool')] } }));
  const quiet = (fn) => { const [l, e] = [console.log, console.error]; console.log = console.error = () => {}; try { return fn(); } finally { console.log = l; console.error = e; } };
  assert.equal(quiet(() => main(['--draft', dir])), 1);
});

test('an indented statement heading is refused, never dropped', () => {
  const p = parseFile('vlt.md', ` ${REFUSAL('VLT-001')}`);
  assert.ok(p.errors.some((e) => e.line === 1 && /cannot read the heading/.test(e.message)), JSON.stringify(p.errors));
});

test('a live record entry whose statement is gone is refused; retired and held ids are not', () => {
  const retired = '\n| Id | Retired by |\n| --- | --- |\n| VLT-013 | owner approval 2026-11-22 |\n';
  const f = run([['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012'], ['VLT-001'], ['VLT-013'], ['VLT-905']], retired)]]);
  assert.ok(has(f, 'record', /VLT-001 has a record entry but no statement/), JSON.stringify(f));
  assert.ok(!has(f, 'record', /VLT-013 has a record entry/));
  assert.ok(!has(f, 'record', /VLT-905 has a record entry/));
});

test('a model state defined twice is refused', () => {
  const p = parseFile('vlt.md', MODEL([], [], '- Open (start): no vault exists.\n- Open (end): the vault has been recovered.'));
  assert.ok(p.errors.some((e) => /the state "Open" is defined twice/.test(e.message)), JSON.stringify(p.errors));
});

test('every warn-only answer in a part needs its own reason', () => {
  const mistakes = '### VLT-M01 · a\n\n**Who:** the owner.\n\n### VLT-M02 · b\n\n**Who:** the owner.\n';
  const mk = (fm) => run([['vlt.md', REFUSAL('VLT-012').replace('- **Tests owed:**', `- **For the mistake:** ${fm}\n- **Tests owed:**`)], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(mk('VLT-M01, refuse; VLT-M02, warn only.'), 'mistake', /warn-only answer needs its reason/));
  assert.ok(!has(mk('VLT-M01, refuse; VLT-M02, warn only: a contract calling directly gets no prompt.'), 'mistake', /warn-only/));
});

test('folder mode: an answered mistake id must be on the list even when its domain has no mistakes left', () => {
  const answer = [['vlt.md', REFUSAL('VLT-012').replace('- **Tests owed:**', '- **For the mistake:** VLT-M01, refuse.\n- **Tests owed:**')], ['record.md', RECORD([['VLT-012']])]];
  assert.ok(has(run(answer), 'mistake', /answers VLT-M01, which is not on the mistake list/));
  assert.ok(!has(run(answer, { mode: 'draft' }), 'mistake', /not on the mistake list/));
});

test('a malformed model heading is refused, never dropped', () => {
  const p = parseFile('vlt.md', MODEL([], []).replace('### Model: a vault', '### Model:a vault'));
  assert.ok(p.errors.some((e) => /cannot read the heading "### Model:a vault"/.test(e.message)), JSON.stringify(p.errors));
});

test('a parameter named in a model must be in the parameters table', () => {
  const params = '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | Limit | 5 |\n';
  const model = MODEL(['| Not created | Create | Anyone | VLT-012 | Open |', '| Open | Recover | The owner | VLT-012 | Recovered |'], ['| Create | VLT-012 |', '| Recover | VLT-012 |'], '- Not created (start): no vault.\n- Open: a vault holding less than PRM-999.\n- Recovered (end): a recovered vault.');
  const f = run([['vlt.md', STMT('VLT-012', 'rule', '', 'A vault holds at most PRM-001.') + model], ['params.md', params], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'parameter', /model "a vault" names PRM-999, which the parameters table lacks/), JSON.stringify(f));
});

test('a --wording file that does not exist is a usage error', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cs-'));
  writeFileSync(join(dir, 'vlt.md'), STMT('VLT-012', 'rule'));
  const quiet = (fn) => { const [l, e] = [console.log, console.error]; console.log = console.error = () => {}; try { return fn(); } finally { console.log = l; console.error = e; } };
  assert.equal(quiet(() => main(['--draft', '--wording', join(dir, 'missing.json'), dir])), 2);
});

test('a parameter row needs its value, and any table row its header\'s cell count', () => {
  const params = '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | The wait | |\n';
  const f = run([['vlt.md', STMT('VLT-012', 'rule', '', 'The wait is PRM-001.')], ['params.md', params], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'parameter', /PRM-001: a parameter row needs its name and its value/), JSON.stringify(f));
  const short = parseFile('params.md', '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | The wait |\n');
  assert.ok(short.errors.some((e) => /a table row has 2 cells; its header has 3/.test(e.message)));
});

test('a statement cited in a model\'s prose must exist and not be retired; a held id is exempt', () => {
  const model = (def) => MODEL(['| Not created | Create | Anyone | VLT-012 | Recovered |'], ['| Create | VLT-012 |'], `- Not created (start): ${def}\n- Recovered (end): a recovered vault.`);
  const f = run([['vlt.md', REFUSAL('VLT-012') + model('the balance follows VLT-099.')], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'reference', /model "a vault" cites VLT-099, which does not exist/), JSON.stringify(f));
  const held = run([['vlt.md', REFUSAL('VLT-012') + model('the balance follows VLT-905.')], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(!has(held, 'reference', /VLT-905/));
});

test('an owed reference in a model\'s prose is held to the owed rules', () => {
  const model = MODEL(['| Not created | Create | Anyone | VLT-012 | Recovered |'], ['| Create | VLT-012 |'], '- Not created (start): no vault (DPL owed: where the treasury is).\n- Recovered (end): a recovered vault.');
  const owed = (by) => `\n| Owed | Cited by |\n| --- | --- |\n| DPL owed: where the treasury is | ${by} |\n`;
  const unlisted = run([['vlt.md', REFUSAL('VLT-012') + model], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(unlisted, 'owed', /model "a vault": "\(DPL owed: where the treasury is\)" is not listed/), JSON.stringify(unlisted));
  const listed = run([['vlt.md', REFUSAL('VLT-012') + model], ['record.md', RECORD([['VLT-012']], owed('Model: a vault'))]]);
  assert.ok(!has(listed, 'owed', /a vault/), JSON.stringify(listed));
  const complete = run([['vlt.md', REFUSAL('VLT-012') + model], ['record.md', RECORD([['VLT-012']], owed('Model: a vault'))]], { completeDomains: new Set(['DPL']) });
  assert.ok(has(complete, 'owed', /names a domain that is complete/));
});

test('a citation cell\'s prose is read by the figure and parameter checks', () => {
  const model = MODEL(['| Not created | Create | Anyone | VLT-012 if the balance exceeds PRM-777 | Recovered |'], ['| Create | VLT-012 |']);
  const params = '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-001 | Limit | 5 |\n';
  const f = run([['vlt.md', STMT('VLT-012', 'rule', '', 'A vault holds at most PRM-001.') + model], ['params.md', params], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(f, 'parameter', /model "a vault" names PRM-777/), JSON.stringify(f));
});

test('every separate mistake answer names its own action', () => {
  const mistakes = '### VLT-M01 · a\n\n**Who:** the owner.\n\n### VLT-M02 · b\n\n**Who:** the owner.\n';
  const mk = (fm) => run([['vlt.md', REFUSAL('VLT-012').replace('- **Tests owed:**', `- **For the mistake:** ${fm}\n- **Tests owed:**`)], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(has(mk('VLT-M01, refuse; VLT-M02.'), 'mistake', /the answer "VLT-M02\." names no action/));
  assert.ok(!has(mk('VLT-M01 and M02, refuse.'), 'mistake', /names no action/));
});

test('a model step with an empty cell is refused', () => {
  const p = parseFile('vlt.md', MODEL(['| Open | Close | | VLT-901 | Recovered |'], ['| Close | VLT-901 |']));
  assert.ok(p.errors.some((e) => /the Steps row's Who cell is empty/.test(e.message)), JSON.stringify(p.errors));
});

test('a model in its own file still lends its accounts to its domain', () => {
  const fm = STMT('VLT-020', 'fund movement', '- **From:** the owner\'s vault.\n- **To:** the owner\'s vault.\n- **Comes to rest in:** a vault\'s free balance.\n- **Amount:** the amount owed.\n- **Rounding:** down, in the vault\'s favour.\n');
  const model = MODEL(['| Not created | Create | Anyone | VLT-020 | Open |', '| Open | Recover | The owner | VLT-020 | Recovered |'], ['| Create | VLT-020 |', '| Recover | VLT-020 |']);
  const f = run([['vlt.md', fm], ['vlt-model.md', model], ['record.md', RECORD([['VLT-020']])]]);
  assert.ok(!has(f, 'account', /./), JSON.stringify(f));
});

test('a parameter id is never a statement citation in a model', () => {
  const params = '| Id | Name | Value |\n| --- | --- | --- |\n| PRM-901 | Limit | 5 |\n';
  const model = MODEL(['| Not created | Create | Anyone | PRM-901 | Recovered |'], ['| Create | PRM-901 |']);
  const f = run([['vlt.md', model], ['params.md', params]]);
  assert.ok(has(f, 'model', /cites no statement/), JSON.stringify(f));
});

test('a model\'s domain does not depend on the order of its guards', () => {
  const fm = STMT('VLT-020', 'fund movement', '- **From:** the owner\'s vault.\n- **To:** the owner\'s vault.\n- **Comes to rest in:** a vault\'s free balance.\n- **Amount:** the amount owed.\n- **Rounding:** down, in the vault\'s favour.\n');
  const plt = STMT('PLT-030', 'rule');
  const model = MODEL(['| Not created | Create | Anyone | PLT-030, VLT-020 | Open |', '| Open | Recover | The owner | VLT-020 | Recovered |'], ['| Create | VLT-020 |', '| Recover | VLT-020 |']);
  const f = run([['vlt.md', fm + model], ['plt.md', plt], ['record.md', RECORD([['VLT-020'], ['PLT-030']])]]);
  assert.ok(!has(f, 'account', /./), JSON.stringify(f));
});

test('an abbreviated mistake id belongs to the nearest full id before it', () => {
  const mistakes = '### VLT-M01 · a\n\n**Who:** the owner.\n**Answered by:** VLT-012.\n\n### LON-M02 · b\n\n**Who:** the owner.\n**Answered by:** VLT-012.\n\n### LON-M03 · c\n\n**Who:** the owner.\n**Answered by:** VLT-012.\n';
  const fmLine = 'VLT-M01, refuse; LON-M02 and M03, bound.';
  const f = run([['vlt.md', REFUSAL('VLT-012').replace('- **Tests owed:**', `- **For the mistake:** ${fmLine}\n- **Tests owed:**`)], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(!has(f, 'mistake', /LON-M03|VLT-M03/), JSON.stringify(f));
});

test('a retired id needs the approval that retired it; a folder source needs a document or an approval', () => {
  const emptyRetired = '\n| Id | Retired by |\n| --- | --- |\n| VLT-001 | |\n';
  const f1 = run([['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012'], ['VLT-001']], emptyRetired)]]);
  assert.ok(has(f1, 'retired', /VLT-001: a retired id names the owner's approval/), JSON.stringify(f1));
  const codeSource = [['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012', 'K', 'The code does this']])]];
  assert.ok(has(run(codeSource), 'record', /a folder entry names a document source/));
});

test('every row a check keys on has its id in form and its required cells', () => {
  const extra = '\n| Id | Retired by |\n| --- | --- |\n| vlt-1 | owner approval 2026-11-22 |\n\n| Owed | Cited by |\n| --- | --- |\n| VLT owed: the wait | |\n';
  const params = '| Id | Name | Value |\n| --- | --- | --- |\n| P-1 | The wait | 3 days |\n';
  const f = run([['vlt.md', REFUSAL('VLT-012')], ['params.md', params], ['record.md', RECORD([['VLT-012'], ['VLT 13']], extra)]]);
  assert.ok(has(f, 'record', /a record row needs a statement id \(like VLT-001\) and its mark; read "VLT 13"/), JSON.stringify(f));
  assert.ok(has(f, 'retired', /a retired row needs a statement id \(like VLT-001\); read "vlt-1"/), JSON.stringify(f));
  assert.ok(has(f, 'owed', /an owed row needs the owed line and what cites it/), JSON.stringify(f));
  assert.ok(has(f, 'parameter', /a parameter row needs a parameter id \(like PRM-1\); read "P-1"/), JSON.stringify(f));
});

test('an Answered by line agrees with the answering statement both ways, and never stands beside Waits for', () => {
  const stmts = STMT('VLT-012', 'rule', '- **For the mistake:** VLT-M01, bound.\n') + STMT('VLT-013', 'rule');
  const rec = ['record.md', RECORD([['VLT-012'], ['VLT-013']])];
  const ok = '### VLT-M01 · a\n\n**Who:** the owner.\n**Answered by:** VLT-012.\n';
  assert.ok(!has(run([['vlt.md', stmts], ['mistakes.md', ok], rec]), 'mistake', /./));
  const wrong = '### VLT-M01 · a\n\n**Who:** the owner.\n**Answered by:** VLT-013.\n';
  const f = run([['vlt.md', stmts], ['mistakes.md', wrong], rec]);
  assert.ok(has(f, 'mistake', /VLT-M01 names VLT-013 as its answer, but VLT-013's \*\*For the mistake:\*\* does not name VLT-M01/), JSON.stringify(f));
  assert.ok(has(f, 'mistake', /VLT-012 answers VLT-M01, but VLT-M01's \*\*Answered by:\*\* does not name it/), JSON.stringify(f));
  const absent = '### VLT-M01 · a\n\n**Who:** the owner.\n**Answered by:** VLT-099.\n';
  assert.ok(has(run([['vlt.md', stmts], ['mistakes.md', absent], rec]), 'mistake', /VLT-M01 is answered by VLT-099, which does not exist/));
  const both = '### VLT-M01 · a\n\n**Who:** the owner.\n**Answered by:** VLT-012.\n**Waits for:** vault section 5\n';
  assert.ok(has(run([['vlt.md', stmts], ['mistakes.md', both], rec]), 'mistake', /VLT-M01 carries both \*\*Answered by:\*\* and \*\*Waits for:\*\*/));
  const none = '### VLT-M01 · a\n\n**Who:** the owner.\n';
  assert.ok(has(run([['vlt.md', stmts], ['mistakes.md', none], rec]), 'mistake', /VLT-M01: an answered mistake names its answer \(\*\*Answered by:\*\* VLT-012\)/));
  assert.ok(!has(run([['vlt.md', stmts], ['mistakes.md', none], rec], { mode: 'draft' }), 'mistake', /names its answer/), 'a draft list may leave it out');
});

test('an owed line to another domain that has entered the checked set is a notice, never a refusal', () => {
  const vlt = STMT('VLT-012', 'rule', '', 'The treasury is elsewhere (DPL owed: where the treasury is).');
  const dpl = STMT('DPL-001', 'rule');
  const owedTable = '\n| Owed | Cited by |\n| --- | --- |\n| DPL owed: where the treasury is | VLT-012 |\n';
  const f = run([['vlt.md', vlt], ['dpl.md', dpl], ['record.md', RECORD([['VLT-012'], ['DPL-001']], owedTable)]]);
  const n = f.filter((x) => x.rule === 'owed');
  assert.equal(n.length, 1, JSON.stringify(f));
  assert.ok(n[0].notice && /DPL statements are in the checked set now/.test(n[0].message));
  const own = STMT('VLT-012', 'rule', '', 'The wait is set elsewhere (VLT owed: the wait).');
  const ownTable = '\n| Owed | Cited by |\n| --- | --- |\n| VLT owed: the wait | VLT-012 |\n';
  assert.ok(!has(run([['vlt.md', own], ['record.md', RECORD([['VLT-012']], ownTable)]]), 'owed', /./), 'a domain\'s own owed lines name its later sections');
});

test('a short record row is refused by name, never a crash', () => {
  const extra = '\n| Id | Mark | Sources | Build |\n| --- | --- | --- | --- |\n| VLT-013 |\n';
  const f = run([['vlt.md', REFUSAL('VLT-012')], ['record.md', RECORD([['VLT-012']], extra)]]);
  assert.ok(has(f, 'record', /a record row needs a statement id \(like VLT-001\) and its mark; read "VLT-013"/), JSON.stringify(f));
});

test('a held statement named as an answer is checked when it is loaded', () => {
  const stmts = STMT('VLT-012', 'rule', '- **For the mistake:** VLT-M01, bound.\n') + STMT('VLT-900', 'rule');
  const mistakes = '### VLT-M01 · a\n\n**Who:** the owner.\n**Answered by:** VLT-012, VLT-900.\n';
  const f = run([['vlt.md', stmts], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012'], ['VLT-900']])]]);
  assert.ok(has(f, 'mistake', /VLT-M01 names VLT-900 as its answer, but VLT-900's/), JSON.stringify(f));
  const unloaded = run([['vlt.md', STMT('VLT-012', 'rule', '- **For the mistake:** VLT-M01, bound.\n')], ['mistakes.md', mistakes], ['record.md', RECORD([['VLT-012']])]]);
  assert.ok(!has(unloaded, 'mistake', /VLT-900/), JSON.stringify(unloaded));
});

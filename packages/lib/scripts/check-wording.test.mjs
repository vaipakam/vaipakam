/** The data-driven wording check (#3886). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyExceptions, checkFile, classify, jsxPieces, loadData, NOT_YET_REWORDED_CEILING } from './check-wording.mjs';

const { rules, exceptions } = loadData();
const ids = (hits) => hits.map((h) => h.rule);

test('a file is classified by its kind of copy and its language', () => {
  assert.deepEqual([...classify('apps/www/src/i18n/locales/de.json').kinds], ['text', 'locale']);
  assert.equal(classify('apps/www/src/i18n/locales/de.json').lang, 'de');
  assert.equal(classify('packages/user-guide/content/userguide/Basic.ja.md').lang, 'ja');
  assert.equal(classify('apps/www/src/pages/terms/v1.md').lang, 'en');
  assert.ok(!classify('apps/app/e2e/COVERAGE.md').kinds.has('page'));
  assert.ok(classify('apps/app/src/content/copy.ts').kinds.has('copyModule'));
});

test('the product label is refused in every language and every text file', () => {
  assert.deepEqual(ids(checkFile(rules, 'apps/agent/src/x.ts', 'const t = "a P2P platform";')), ['p2p-label']);
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/content/a.zh.md', '点对点')), ['p2p-label']);
});

test('an English rule binds English copy only', () => {
  const de = JSON.stringify({ a: 'deposit' });
  assert.deepEqual(checkFile(rules, 'apps/www/src/i18n/locales/de.json', de), []);
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/i18n/locales/en.json', de)), ['vault-deposit']);
});

test('allowed uses and allowed keys pass', () => {
  const en = JSON.stringify({ a: 'Send to your deposit address', copy: { recycling: { b: 'custody' } }, c: 'non-custodial' });
  assert.deepEqual(checkFile(rules, 'apps/app/src/i18n/locales/en.json', en), []);
});

test('a guarantee word is refused in a heading only', () => {
  const en = JSON.stringify({ hero: { title: 'Secure lending', body: 'secure' } });
  const hits = checkFile(rules, 'apps/app/src/i18n/locales/en.json', en);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['guarantee-heading hero.title']);
  const md = '# A trustless thing\n\ntext\n';
  assert.deepEqual(ids(checkFile(rules, 'apps/alpha05/src/content/x.en.md', md)), ['guarantee-heading']);
});

test('code in a page is not copy', () => {
  assert.deepEqual(checkFile(rules, 'apps/www/src/content/x.en.md', 'Call `depositToVault` now.\n'), []);
});

test('a site rule binds the website, its shared guides and the app only', () => {
  const md = 'Funds sit in escrow.\n';
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/content/x.en.md', md)), ['site-escrow']);
  assert.deepEqual(ids(checkFile(rules, 'apps/app/src/content/x.en.md', md)), ['site-escrow']);
  // The user guides moved into their own package (#4518) and stay under every site rule.
  assert.deepEqual(ids(checkFile(rules, 'packages/user-guide/content/userguide/Basic.en.md', md)), ['site-escrow']);
  assert.deepEqual(ids(checkFile(rules, 'packages/user-guide/content/userguide/Basic.en.md', 'A risk-free deal.\n')), ['site-trust-guarantee']);
  assert.deepEqual(checkFile(rules, 'packages/user-guide/src/x.md', md), []);
  assert.deepEqual(checkFile(rules, 'apps/alpha05/src/content/x.en.md', md), []);
});

test('a site rule reads the English term in every language (owner, 2026-12-09)', () => {
  const md = 'Vaipakam पर lending risk-free नहीं है।\n';
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/content/x.hi.md', md)), ['site-trust-guarantee']);
});

test('the site rules read the text of a component, not its code', () => {
  const tsx = 'const kyc = 1;\nreturn <p>No KYC here</p>;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/X.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-identity-checks 2']);
  // The run an element's children render; its text is not read again alone.
  assert.deepEqual(
    jsxPieces('const a = <a>x</a>;').map(({ text, line, exact }) => ({ text, line, exact })),
    [{ text: 'x', line: 1, exact: false }],
  );
});

test('component text after an expression is still read', () => {
  const tsx = 'export const A = ({ name, amount }) => (\n  <div>\n    <p>{name} offers risk-free loans</p>\n    <p>Funds {amount} are held in escrow</p>\n  </div>\n);\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 4', 'site-trust-guarantee 3']);
});

test('a string child and a reader-visible attribute are copy; code and class names are not', () => {
  const tsx = "const x = 'escrow';\nconst A = () => <img className=\"escrow\" alt=\"Held in escrow\" />;\nconst B = () => <p>{'trustless'}</p>;\n";
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 2', 'site-trust-guarantee 3']);
});

test('multiline component text is reported on its own line, even near the end of the file', () => {
  const tsx = 'const A = () => (\n  <p>\n    Held in escrow\n  </p>\n);\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 3']);
  const tail = 'const B = () => <p>\n\n\n\nHeld in escrow</p>;';
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/B.tsx', tail).map((h) => `${h.rule} ${h.at}`), ['site-escrow 5']);
});

test('an escaped line break in a string child or attribute is reported on the literal\'s line', () => {
  const tsx = 'const A = () => <p>{"Hello\\nHeld in escrow"}</p>;\nconst B = () => <img alt={"Hi\\n\\nHeld in escrow"} />;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 1', 'site-escrow 2']);
});

test('a string child of a fragment, or chosen by an expression, is copy', () => {
  const tsx = 'const A = () => <>{"Held in escrow"}</>;\nconst B = ({ ok }) => <p>{ok ? "fine" : "trustless"}</p>;\nconst C = ({ ok }) => <img alt={ok ? "x" : "Held in escrow"} />;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 1', 'site-escrow 3', 'site-trust-guarantee 2']);
});

test('only what an expression renders is copy: not a test, a comparison or a call', () => {
  const tsx = 'const A = ({ mode, name }) => <p>{mode === "escrow" ? "Your own vault" : t("escrow")}</p>;\nconst B = ({ name }) => <p>{`Held in escrow for ${name}`}</p>;\nconst C = ({ name }) => <img alt={`Held in escrow for ${name}`} />;\nconst D = ({ x }) => <p>{x && ("Funds in " + "escrow")}</p>;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 2', 'site-escrow 3', 'site-escrow 4']);
});

test('a concatenation of literals is matched as the one string it renders', () => {
  const tsx = 'const A = () => <p>{"Earn passive " + "income"}</p>;\nconst B = () => <img alt={"Borrow from the instant " + "pool"} />;\nconst C = ({ ok }) => <p>{"Borrow from the " + (ok ? "instant " : "slot ") + "pool"}</p>;\nconst D = ({ n }) => <p>{"Borrow from the instant " + n + "pool"}</p>;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-instant-pool 2', 'site-instant-pool 3', 'site-instant-pool 4', 'site-rewards-yield 1']);
});

test('a template substitution is read for what it can render, joined with the fixed parts', () => {
  const tsx = 'const A = ({ ok }) => <p>{`Funds are ${ok ? "held in escrow" : "in your vault"}`}</p>;\nconst B = ({ ok }) => <img alt={`Funds are ${ok ? "held in escrow" : "in your vault"}`} />;\nconst C = ({ ok }) => <p>{`Borrow from the instant ${ok ? "pool" : "market"}`}</p>;\nconst D = ({ n }) => <p>{`Funds in ${n.toString()}`}</p>;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 1', 'site-escrow 2', 'site-instant-pool 3']);
});

test('an array child is read element by element, joined in order', () => {
  const tsx = 'const A = () => <p>{["Held in escrow", " ok"]}</p>;\nconst B = ({ ok }) => <p>{["Borrow from the instant ", ...[ok ? "pool" : "market"]]}</p>;\nconst C = () => <p>{[<b key="a">x</b>, "fine"]}</p>;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-escrow 1', 'site-instant-pool 2']);
});

test('a phrase split across inline elements or an explicit space is one phrase', () => {
  const tsx = 'const A = () => <p>Earn passive <strong>income</strong></p>;\nconst B = () => <p>Borrow from the instant{" "}pool.</p>;\nconst C = ({ ok }) => (\n  <p>\n    Note.\n    Borrow from the instant {ok && <b>pool</b>}\n  </p>\n);\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`).sort(), ['site-instant-pool 2', 'site-instant-pool 6', 'site-rewards-yield 1']);
});

test('text in separate block children is not read as one sentence', () => {
  const tsx = 'const A = () => (\n  <div>\n    <p>Borrow from the instant</p>\n    <p>pool of ideas below</p>\n  </div>\n);\nconst B = () => (\n  <p>\n    Borrow from the instant\n    <br />\n    market.\n  </p>\n);\n';
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', tsx), []);
});

test('a phrase in one part and in the run around it is reported once', () => {
  const tsx = 'const A = () => <p>Held in escrow <b>today</b></p>;\n';
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', tsx).map((h) => `${h.rule} ${h.at}`), ['site-escrow 1']);
});

test('an allowed phrase split by an inline element stays allowed', () => {
  const tsx = 'const A = () => <p>There is no <strong>pooled liquidity</strong>.</p>;\nconst B = () => <ul>{xs.map((x) => <li key={x}>pooled liquidity</li>)}</ul>;\n';
  // The run "There is no pooled liquidity." is allowed; the list item no run
  // reaches is read on its own.
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', tsx).map((h) => `${h.rule} ${h.at}`), ['site-instant-pool 2']);
});

test('a tree whose runs pass the cap is refused as unread, and its parts are still read', () => {
  const many = Array.from({ length: 7 }, (_, i) => `{c${i} ? " a" : " b"}`).join('');
  const tsx = `const A = () => <p>{z ? "ok" : "held in escrow"}${many}</p>;\n`;
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', tsx).map((h) => `${h.rule} ${h.at}`).sort(), ['site-escrow 1', 'unreadable-copy 1']);
  // A phrase spanning the parts, in a form past the cap, is not lost silently.
  const flags = Array.from({ length: 7 }, (_, i) => `{f${i} ? "bonus " : ""}`).join('');
  const span = `const B = () => <p>Earn passive ${flags}income</p>;\n`;
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/pages/B.tsx', span)), ['unreadable-copy']);
  // The same in an attribute, and in a child expression read on its own.
  const plus = Array.from({ length: 7 }, (_, i) => `(f${i} ? "bonus " : "")`).join(' + ');
  const attr = `const C = () => <img alt={"Earn passive " + ${plus} + "income"} />;\n`;
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/pages/C.tsx', attr)), ['unreadable-copy']);
});

test('text in adjacent blocks never runs into one word', () => {
  const tsx = 'const A = () => <div><p>Held in escrow</p><p>Today</p></div>;\nconst B = () => <section><h2>Rewards</h2><h3>escrow</h3></section>;\n';
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', tsx).map((h) => `${h.rule} ${h.at}`), ['site-escrow 1', 'site-escrow 2']);
  // The same blocks rendered by expressions: directly, from a conditional
  // and from an array.
  const exprs = 'const A = () => <div>{<p>Held in escrow</p>}{<p>Today</p>}</div>;\nconst B = ({ ok }) => <div>{ok ? <p>Held in escrow</p> : null}<p>Today</p></div>;\nconst C = () => <div>{[<p key="a">Held in escrow</p>, <p key="b">Today</p>]}</div>;\n';
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', exprs).map((h) => `${h.rule} ${h.at}`), ['site-escrow 1', 'site-escrow 2', 'site-escrow 3']);
});

test('emphasis or a link splitting an allowed phrase on a page stays allowed', () => {
  const md = 'There is **no** pooled liquidity.\n\nThere is [no](/about) pooled liquidity.\n\nA pooled liquidity here.\n';
  assert.deepEqual(checkFile(rules, 'apps/www/src/content/x.en.md', md).map((h) => `${h.rule} ${h.at}`), ['site-instant-pool 5']);
});

test('a conditional child is also read as rendering nothing', () => {
  const tsx = 'const A = ({ ok }) => <p>{ok && "no "}pooled liquidity</p>;\nconst B = ({ ok }) => <p>Earn passive{ok && " bonus"} income</p>;\nconst C = ({ ok }) => <p>{ok ? "no " : null}pooled liquidity</p>;\nconst D = ({ ok }) => <p>There is {ok ? "no" : "none, no"} pooled liquidity</p>;\n';
  assert.deepEqual(
    checkFile(rules, 'apps/www/src/pages/A.tsx', tsx).map((h) => `${h.rule} ${h.at}`).sort(),
    ['site-instant-pool 1', 'site-instant-pool 3', 'site-rewards-yield 2'],
  );
});

test('an allowed phrase split across array elements stays allowed', () => {
  const tsx = 'const A = () => <p>{["There is no ", "pooled liquidity"]}</p>;\nconst B = () => <p>{["A ", "pooled liquidity"]}</p>;\n';
  assert.deepEqual(checkFile(rules, 'apps/www/src/pages/A.tsx', tsx).map((h) => `${h.rule} ${h.at}`), ['site-instant-pool 2']);
});

test('a content page is read as the prose a reader sees', () => {
  const md = 'Earn **passive** income.\n\nBorrow from the instant [pool](/borrow).\n\nCall `escrow` here.\n\n```\nheld in escrow\n```\n';
  const hits = checkFile(rules, 'apps/www/src/content/x.en.md', md);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`).sort(), ['site-instant-pool 3', 'site-rewards-yield 1']);
});

test('jsx text and literal attributes are read with character references decoded', () => {
  const tsx = 'const A = () => <p>Earn passive&nbsp;income</p>;\nconst B = () => <img alt="Held in&#32;escrow" />;\n';
  const hits = checkFile(rules, 'apps/www/src/pages/A.tsx', tsx);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`).sort(), ['site-escrow 2', 'site-rewards-yield 1']);
});

test('a phrase wrapped across lines is still found, on the line it starts', () => {
  const md = 'Intro.\nEarn passive\nincome with staking\nrewards.\n\nBorrow from the instant\npool.\n';
  const hits = checkFile(rules, 'apps/www/src/content/x.en.md', md);
  assert.deepEqual(hits.map((h) => `${h.rule} ${h.at}`), ['site-instant-pool 6', 'site-rewards-yield 2', 'site-rewards-yield 3']);
});

test('a negated pool phrase passes; the instant market as a pool does not', () => {
  assert.deepEqual(checkFile(rules, 'apps/www/src/content/x.en.md', 'There is no pooled liquidity.\n'), []);
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/content/x.en.md', 'Borrow from the instant pool.\n')), ['site-instant-pool']);
});

test('the leverage rule keeps its two named uses', () => {
  assert.deepEqual(checkFile(rules, 'apps/www/src/content/x.en.md', 'React reports an infinite render loop.\nThe loop\nclosure metric.\n'), []);
  assert.deepEqual(ids(checkFile(rules, 'apps/www/src/content/x.en.md', 'Loop your position.\n')), ['leverage']);
});

test('an exception covers its file and rule, and goes stale when the term is gone', () => {
  const ex = [{ file: 'apps/www/src/pages/terms/v1.md', rule: 'vault-custody', kind: 'quote', reason: 'legal' }];
  const hit = { file: 'apps/www/src/pages/terms/v1.md', rule: 'vault-custody', at: '1', text: '' };
  const read = new Set(['apps/www/src/pages/terms/v1.md']);
  assert.deepEqual(applyExceptions([hit], ex, read, rules, 0), { refused: [], problems: [] });
  assert.match(applyExceptions([], ex, read, rules, 0).problems[0], /no longer carries the term/);
  // A file the run did not read cannot make its exception stale.
  assert.deepEqual(applyExceptions([], ex, new Set(), rules, 0).problems, []);
});

test('the not-yet-reworded list may only shrink', () => {
  const ex = [{ file: 'apps/www/src/pages/terms/v1.md', rule: 'vault-custody', kind: 'not-yet-reworded', reason: 'old' }];
  assert.match(applyExceptions([], ex, new Set(), rules, 0).problems[0], /may only shrink/);
  assert.match(applyExceptions([], [], new Set(), rules, 1).problems[0], /lower NOT_YET_REWORDED_CEILING/);
});

test('the committed exceptions agree with the ceiling and name real rules', () => {
  const { problems } = applyExceptions([], exceptions, new Set(), rules, NOT_YET_REWORDED_CEILING);
  assert.deepEqual(problems, []);
});

test('the command line names the file, line and remedy of an unreadable tree', () => {
  // Inside the site's source, where the site rules apply; removed after.
  const dir = mkdtempSync(new URL('../../../apps/www/src/wording-test-', import.meta.url).pathname);
  try {
    const flags = Array.from({ length: 7 }, (_, i) => `{f${i} ? "bonus " : ""}`).join('');
    writeFileSync(join(dir, 'B.tsx'), `const B = () => <p>Earn passive ${flags}income</p>;\n`);
    const run = spawnSync(process.execPath, [new URL('./check-wording.mjs', import.meta.url).pathname, dir], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /unreadable-copy: .*B\.tsx:1: .*split this element/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the retired support address is refused in a copy string and in every locale file (#4471)', () => {
  const copy = "export const copy = { mailButton: 'Email support@vaipakam.com' };";
  assert.deepEqual(ids(checkFile(rules, 'apps/app/src/content/copy.ts', copy)), ['retired-support-address']);
  const ja = JSON.stringify({ support: { mail: 'support@vaipakam.com にメール' } });
  assert.deepEqual(ids(checkFile(rules, 'apps/app/src/i18n/locales/ja.json', ja)), ['retired-support-address']);
  const ok = JSON.stringify({ support: { mail: 'Email {{supportEmail}}', other: 'helpdesk@vaipakam.com' } });
  assert.deepEqual(checkFile(rules, 'apps/app/src/i18n/locales/en.json', ok), []);
});

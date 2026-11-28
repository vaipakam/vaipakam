/**
 * The trace pages (#3948, owner decision 2026-11-23; CanonicalSpecDesign §10
 * and §13), and the pull-request check on tagged code.
 *
 * One page per statement: the statement, each obligation it owes with the
 * tests that carry it and each test's last result, the functions and errors
 * that cite it, and whether it has been reviewed (the verdict itself only on
 * the private copy). One page for the reverse view: each
 * function or error and the statements it cites. Generated in CI from the
 * specification, the tags and whatever result and verdict files the run has,
 * and never written by hand. What a run does not have is said on the page
 * ("not in this report"), never left blank.
 */
import { obligationId } from './catalogue.mjs';
import { isSolidityTest } from './tags.mjs';

const NOT_IN = 'not in this report';
/** A held statement's id (900 to 999): kept out of every public output. */
const isHeldId = (id) => /^[A-Z]{3}-9\d\d$/.test(String(id));

/** A tag's obligation id. */
const tagId = (t) => [t.words.id, t.words.kind, t.words.key].filter(Boolean).join(' ');
/** The name a test or code tag is known by in results and on the pages. */
export const tagName = (t) => (t.contract ? `${t.contract}.${t.name}` : t.name);
const isCode = (t) => t.on !== 'test' && !isSolidityTest(t.file);

const RANK = { failed: 2, passed: 1, skipped: 0 };
/**
 * Record one run of a test. A name may run more than once (two suites, two
 * browser projects, two result files): a failure anywhere stands, and a pass
 * outranks a skip.
 */
export function mergeResult(out, name, r) {
  if (!out.has(name) || RANK[r] > RANK[out.get(name)]) out.set(name, r);
}

/**
 * Test results, from forge's JSON (`forge test --json`) or JUnit XML (vitest,
 * playwright), merged into `out`. Returns Map "<Contract>.<test>" or "<title>" → "passed" |
 * "failed" | "skipped".
 */
export function readResults(text, out = new Map()) {
  const put = (name, r) => mergeResult(out, name, r);
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    const json = JSON.parse(trimmed);
    for (const [suite, body] of Object.entries(json)) {
      const contract = suite.split(':').pop();
      for (const [name, r] of Object.entries(body?.test_results ?? {})) {
        const status = String(r?.status ?? '').toLowerCase();
        put(`${contract}.${name.replace(/\(.*$/, '')}`, status === 'success' ? 'passed' : status === 'skipped' ? 'skipped' : 'failed');
      }
    }
    return out;
  }
  for (const m of trimmed.matchAll(/<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g)) {
    const name = /\bname="([^"]*)"/.exec(m[1])?.[1];
    if (!name) continue;
    const inner = m[3] ?? '';
    const decoded = name.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    put(decoded, /<(failure|error)\b/.test(inner) ? 'failed' : /<skipped\b/.test(inner) ? 'skipped' : 'passed');
  }
  return out;
}

/**
 * Review verdicts: a Markdown table with columns "Statement | Verdict", or a
 * JSON object { "VLT-014": "holds" }. Returns Map id → verdict.
 */
export function readVerdicts(text) {
  const out = new Map();
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) {
    for (const [k, v] of Object.entries(JSON.parse(trimmed))) out.set(k, String(v));
    return out;
  }
  for (const line of trimmed.split('\n')) {
    const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    if (cells.length >= 2 && /^[A-Z]{3}-\d{3}$/.test(cells[0])) out.set(cells[0], cells[1]);
  }
  return out;
}

/**
 * Whether a reported test name is the run of a test whose source title is
 * `title`. A runner may prefix the title with its groups ("group > title"),
 * and a table-driven or templated title (`%s`, `${…}`, `$name`) stands for
 * each title it expands to.
 */
export function titleMatcher(title) {
  const parts = title.split(/(\$\{[^}]*\}|%[sdifjoO#%]|\$[A-Za-z_][\w.]*)/);
  const body = parts.map((p, i) => (i % 2 ? '.*?' : p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('');
  const re = new RegExp(`(?:^|\\s>\\s|\\s)${body}$`);
  return (name) => re.test(name);
}

/**
 * The result of one test tag. A contract test by contract and function; any
 * other test by its own title, so two tests carrying one obligation each get
 * their own result. A title that stands for several runs is failed if any
 * failed, skipped if all were skipped, else passed.
 */
function resultOf(t, results) {
  if (!results.size) return NOT_IN;
  if (t.on === 'test') {
    if (!t.name) return 'not run';
    const match = titleMatcher(t.name);
    const rs = [...results].filter(([name]) => match(name)).map(([, r]) => r);
    if (!rs.length) return 'not run';
    return rs.includes('failed') ? 'failed' : rs.every((r) => r === 'skipped') ? 'skipped' : 'passed';
  }
  if (!t.runs) return results.get(tagName(t)) ?? 'not run';
  // A test runs once in every contract that inherits it; it counts as passed
  // only when every one of those runs was reported and none failed.
  const rs = t.runs.map((r) => results.get(`${r.contract}.${t.name}`));
  if (!rs.length) return 'not run';
  if (rs.includes('failed')) return 'failed';
  if (rs.includes(undefined)) return 'not run';
  return rs.every((r) => r === 'skipped') ? 'skipped' : 'passed';
}

/** A refusal whose parties are not yet listed never reads as carried. */
const unsplit = (o) => /parties not split/.test(o.note ?? '');
const esc = (s) => String(s).replace(/[\\|]/g, '\\$&');

/**
 * The pages: { "index.md": …, "code.md": …, "VLT-014.md": … }. Deterministic
 * for the same inputs.
 */
export function tracePages({ statements, obligations, tags, results = new Map(), verdicts = new Map(), private: isPrivate = false }) {
  const pages = {};
  // The public pages (§10.4) say only whether a statement has been reviewed,
  // never what the review found, and leave every held statement out: no page,
  // and no id in the reverse view. The private copy carries both.
  if (!isPrivate) {
    statements = statements.filter((s) => !s.held && !isHeldId(s.id));
    tags = tags.filter((t) => !isHeldId(t.words.id));
  }
  const review = (id) => {
    if (isPrivate) return verdicts.get(id) ?? NOT_IN;
    if (!verdicts.size) return NOT_IN;
    return verdicts.has(id) ? 'reviewed' : 'not reviewed';
  };
  const tests = tags.filter((t) => !isCode(t));
  const code = tags.filter(isCode);
  const testsOf = new Map();
  for (const t of tests) {
    const id = tagId(t);
    if (!testsOf.has(id)) testsOf.set(id, []);
    testsOf.get(id).push(t);
  }
  const obligationsOf = new Map();
  for (const o of obligations) {
    if (!obligationsOf.has(o.id)) obligationsOf.set(o.id, []);
    obligationsOf.get(o.id).push(o);
  }
  const index = ['# Statements, their tests and their code', '', 'Generated in CI from the specification, the tags, and the result and verdict files of the run. Not written by hand.', '', '| Statement | Obligations | Carried | Code | Review |', '| --- | --- | --- | --- | --- |'];
  for (const s of statements) {
    const os = obligationsOf.get(s.id) ?? [];
    const carried = os.filter((o) => testsOf.has(obligationId(o)) && !unsplit(o)).length;
    const where = code.filter((t) => t.words.id === s.id);
    const verdict = review(s.id);
    index.push(`| [${s.id}](${s.id}.md) · ${s.kind} | ${os.length} | ${carried} | ${where.length} | ${esc(verdict)} |`);
    const page = [`# ${s.id} · ${s.kind}`, '', `**Who:** ${s.who ?? ''}`, `**When:** ${s.when ?? ''}`, '', ...s.body.map((b) => b.t), '', ...Object.entries(s.parts ?? {}).map(([k, v]) => `- **${k}:** ${v}`), '', `Stated in \`${s.file}\` line ${s.line}.`, '', '## Tests', '', '| Obligation | Test | Last result |', '| --- | --- | --- |'];
    for (const o of os) {
      const ts = testsOf.get(obligationId(o)) ?? [];
      const oid = `\`${obligationId(o)}\`${unsplit(o) ? ' (parties not split)' : ''}`;
      if (!ts.length) page.push(`| ${oid} | **none** | |`);
      for (const t of ts) page.push(`| ${oid} | \`${t.file}:${t.line}\`${t.name ? ` ${esc(tagName(t))}` : ''} | ${resultOf(t, results)} |`);
    }
    page.push('', '## Code that cites it', '');
    if (!where.length) page.push('No function or error cites it yet. Code carries statement ids from the refactor on.');
    else {
      page.push('| Function or error | Where |', '| --- | --- |');
      for (const t of where) page.push(`| ${t.on} \`${esc(tagName(t))}\` | \`${t.file}:${t.line}\` |`);
    }
    page.push('', '## Review', '', isPrivate ? `Verdict: ${esc(verdict)}.` : `Review: ${esc(verdict)}.`);
    pages[`${s.id}.md`] = `${page.join('\n')}\n`;
  }
  pages['index.md'] = `${index.join('\n')}\n`;
  const reverse = ['# Code and the statements it cites', '', 'Each function or error carrying `@custom:spec <id>`, and the statements it names.', ''];
  if (!code.length) reverse.push('No function or error carries a statement id yet. Code carries them from the refactor on.');
  else {
    reverse.push('| Function or error | Where | Statements |', '| --- | --- | --- |');
    const byFn = new Map();
    for (const t of code) {
      const k = `${t.on}|${tagName(t)}|${t.file}`;
      if (!byFn.has(k)) byFn.set(k, { t, ids: [] });
      byFn.get(k).ids.push(t.words.id);
    }
    for (const { t, ids } of [...byFn.values()].sort((a, b) => tagName(a.t).localeCompare(tagName(b.t)))) {
      reverse.push(`| ${t.on} \`${esc(tagName(t))}\` | \`${t.file}:${t.line}\` | ${[...new Set(ids)].map((id) => `[${id}](${id}.md)`).join(', ')} |`);
    }
  }
  pages['code.md'] = `${reverse.join('\n')}\n`;
  return pages;
}

/**
 * Changed line ranges from `git diff -U0`: { "<file>": { added: [[a,b]…], removed: [[a,b]…] } },
 * with head-side lines for added and base-side lines for removed.
 */
export function diffRanges(diff) {
  const out = {};
  let file = null;
  for (const line of diff.split('\n')) {
    const f = /^\+\+\+ b\/(.+)$/.exec(line);
    if (f) {
      file = f[1];
      out[file] ??= { added: [], removed: [] };
      continue;
    }
    const g = /^--- a\/(.+)$/.exec(line);
    if (g) {
      out[g[1]] ??= { added: [], removed: [] };
      file = g[1];
      continue;
    }
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (h && file) {
      const [rs, rc, as, ac] = [Number(h[1]), h[2] === undefined ? 1 : Number(h[2]), Number(h[3]), h[4] === undefined ? 1 : Number(h[4])];
      if (rc) out[file].removed.push([rs, rs + rc - 1]);
      if (ac) out[file].added.push([as, as + ac - 1]);
    }
  }
  return out;
}

const overlaps = (ranges, [a, b]) => ranges.some(([x, y]) => x <= b && a <= y);

/**
 * The statements a change reaches through tagged code: each code tag whose
 * function or error spans a changed line, on the head side (`headTags`, with
 * `span: [first, last]` lines) or on the base side (`baseTags`), names its id.
 */
export function reachedStatements(ranges, headTags, baseTags) {
  const reached = new Map();
  const add = (t) => {
    if (!reached.has(t.words.id)) reached.set(t.words.id, []);
    reached.get(t.words.id).push(`${t.on} ${tagName(t)} (${t.file})`);
  };
  for (const t of headTags.filter(isCode)) if (t.span && overlaps(ranges[t.file]?.added ?? [], t.span)) add(t);
  for (const t of baseTags.filter(isCode)) if (t.span && overlaps(ranges[t.file]?.removed ?? [], t.span)) add(t);
  return reached;
}

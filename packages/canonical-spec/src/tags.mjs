/**
 * The tags that tie tests and code to the specification (#3948,
 * CanonicalSpecDesign §10.4), and the gap report built from them.
 *
 *   Contract tests and invariants   a documentation tag on the test function,
 *                                   one for each obligation it satisfies:
 *                                   `@custom:spec VLT-014 functional locked.owner`
 *   Contract code                   the same tag with the statement id alone,
 *                                   on a function or an error: `@custom:spec VLT-014`
 *   Other tests                     the obligation first in the test's title:
 *                                   `[VLT-014 functional locked.owner]`
 *
 * The Solidity tags are read from the compiler's syntax tree (a parse-only
 * run, which needs no import resolved and no build). The other tests are read
 * from their source text. Both readers FAIL CLOSED: a tag the reader finds in a
 * file but cannot attach to a function, an error or a test title is refused
 * by file and line, so a tag cannot drop out of the count unseen.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { obligationId } from './catalogue.mjs';

export const SOLC_VERSION = '0.8.29';
const STATEMENT_ID = /^[A-Z]{3}-\d{3}$/;
const MODEL_ID = /^model:[a-z0-9-]+$/;
const TAG_TEXT = /@custom:spec\b/g;

/** The solc binary: $SOLC, else forge's own copy of the pinned version. */
export function findSolc(env = process.env) {
  const candidates = [env.SOLC, join(homedir(), `.local/share/svm/${SOLC_VERSION}/solc-${SOLC_VERSION}`), join(homedir(), `.svm/${SOLC_VERSION}/solc-${SOLC_VERSION}`)];
  return candidates.find((p) => p && existsSync(p)) ?? null;
}

/** Line number (1-based) of a byte offset in a text. */
function lineAt(text, offset) {
  let n = 1;
  for (let i = 0; i < offset && i < text.length; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
}

/**
 * A map from a UTF-8 byte offset (as solc reports it) to the index of the
 * same character in the JavaScript string. The identity for ASCII text.
 */
export function byteIndex(text) {
  if (Buffer.byteLength(text, 'utf8') === text.length) return (b) => b;
  const starts = [];
  let b = 0;
  for (let i = 0; i < text.length; i++) {
    starts.push(b);
    const c = text.codePointAt(i);
    const n = c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
    if (c >= 0x10000) {
      starts.push(b);
      i++;
    }
    b += n;
  }
  starts.push(b);
  return (off) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] < off) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

/** Split one tag's text into its words: "VLT-014 functional locked.owner". */
export function parseTagWords(text) {
  const words = text.trim().split(/\s+/).filter(Boolean);
  return { id: words[0] ?? '', kind: words[1] ?? '', key: words.slice(2).join(' '), extra: words.length > 3 };
}

/**
 * Read the `@custom:spec` tags of Solidity files from a parse-only syntax tree.
 * `files` are paths relative to `root`. Returns {tags, errors}. A tag is
 * {file, line, on: 'function'|'error', name, contract, visibility, words}.
 * It also returns every contract declared in the files, {file, name, kind,
 * abstract, bases}, so a test can be resolved to the contracts that run it
 * ({@link resolveRuns}).
 */
export function readSolidity(root, files, { solc = findSolc(), batch = 60 } = {}) {
  const tags = [];
  const errors = [];
  const contracts = [];
  if (!files.length) return { tags, errors, contracts };
  if (!solc) {
    errors.push({ file: '', line: 0, message: `no solc ${SOLC_VERSION} found: set SOLC, or run forge once so its copy is installed` });
    return { tags, errors, contracts };
  }
  for (let i = 0; i < files.length; i += batch) {
    const chunk = files.slice(i, i + batch);
    const texts = Object.fromEntries(chunk.map((f) => [f, readFileSync(join(root, f), 'utf8')]));
    const input = {
      language: 'Solidity',
      sources: Object.fromEntries(chunk.map((f) => [f, { content: texts[f] }])),
      settings: { stopAfter: 'parsing', outputSelection: { '*': { '': ['ast'] } } },
    };
    const out = JSON.parse(execFileSync(solc, ['--standard-json'], { input: JSON.stringify(input), maxBuffer: 1 << 30 }));
    for (const e of out.errors ?? []) {
      if (e.severity === 'error') errors.push({ file: e.sourceLocation?.file ?? '', line: e.sourceLocation ? lineAt(texts[e.sourceLocation.file] ?? '', byteIndex(texts[e.sourceLocation.file] ?? '')(e.sourceLocation.start)) : 0, message: `solc could not parse it: ${e.message}` });
    }
    for (const f of chunk) {
      const ast = out.sources?.[f]?.ast;
      const text = texts[f];
      // solc's offsets count UTF-8 bytes; the text is indexed by UTF-16 units.
      const idx = byteIndex(text);
      const found = [...text.matchAll(TAG_TEXT)].length;
      if (!ast) continue;
      let attached = 0;
      const visit = (node, contract) => {
        if (!node || typeof node !== 'object') return;
        if (node.nodeType === 'ContractDefinition') {
          contract = node.name;
          contracts.push({
            file: f,
            name: node.name,
            kind: node.contractKind,
            abstract: Boolean(node.abstract),
            // A base may be written qualified (Lib.Base); its own name is the last part.
            bases: (node.baseContracts ?? []).map((b) => String(b.baseName?.name ?? b.baseName?.namePath ?? '').split('.').pop()).filter(Boolean),
          });
        }
        if ((node.nodeType === 'FunctionDefinition' || node.nodeType === 'ErrorDefinition') && node.documentation?.text) {
          // The tag's words come from the comment as the compiler read it;
          // its line from the same span of the source, so a /** */ block
          // and a run of /// lines place it alike.
          const [docByte, docBytes] = String(node.documentation.src).split(':').map(Number);
          const docStart = idx(docByte);
          const span = text.slice(docStart, idx(docByte + docBytes));
          const at = [...span.matchAll(TAG_TEXT)].map((m) => docStart + m.index);
          const doc = node.documentation.text;
          for (const [k, m] of [...doc.matchAll(/@custom:spec\b([^\n@]*)/g)].entries()) {
            attached++;
            tags.push({
              file: f,
              line: lineAt(text, at[k] ?? docStart),
              on: node.nodeType === 'ErrorDefinition' ? 'error' : 'function',
              span: (() => {
                const [a, len] = String(node.src).split(':').map(Number);
                return [lineAt(text, idx(a)), lineAt(text, idx(a + len))];
              })(),
              name: node.name || node.kind,
              contract,
              visibility: node.visibility ?? null,
              words: parseTagWords(m[1]),
            });
          }
        }
        for (const v of Object.values(node)) {
          if (Array.isArray(v)) v.forEach((c) => visit(c, contract));
          else if (v && typeof v === 'object' && v.nodeType) visit(v, contract);
        }
      };
      visit(ast, null);
      if (found !== attached) {
        for (const m of text.matchAll(TAG_TEXT)) {
          const line = lineAt(text, m.index);
          if (!tags.some((t) => t.file === f && t.line === line)) errors.push({ file: f, line, message: 'a @custom:spec tag that is not in the documentation of a function or an error' });
        }
      }
    }
  }
  return { tags, errors, contracts };
}

/**
 * Resolve each Solidity test tag to the contracts that run it. forge runs a
 * test in every concrete contract that declares or inherits it, and reports it
 * under that contract's name, never under an abstract base's. So a tag on a
 * base's test gets `runs`: every non-abstract contract (kind contract) that is
 * the declaring contract or inherits it, at any depth, with its file. An empty
 * `runs` is a test nothing runs. Tags outside test files are left as they are.
 * `contracts` must cover every test file, tagged or not, since a contract that
 * inherits a tagged base need carry no tag itself.
 */
export function resolveRuns(tags, contracts) {
  const children = new Map();
  for (const c of contracts) for (const b of c.bases) {
    if (!children.has(b)) children.set(b, []);
    children.get(b).push(c);
  }
  const byName = new Map();
  for (const c of contracts) {
    if (!byName.has(c.name)) byName.set(c.name, []);
    byName.get(c.name).push(c);
  }
  const runsOf = (name) => {
    const seen = new Set();
    const runs = [];
    const stack = [...(byName.get(name) ?? [])];
    while (stack.length) {
      const c = stack.pop();
      const k = `${c.file}:${c.name}`;
      if (seen.has(k)) continue;
      seen.add(k);
      if (c.kind === 'contract' && !c.abstract) runs.push({ contract: c.name, file: c.file });
      stack.push(...(children.get(c.name) ?? []));
    }
    return runs.sort((a, b) => `${a.file}:${a.contract}`.localeCompare(`${b.file}:${b.contract}`));
  };
  const memo = new Map();
  for (const t of tags) {
    if (t.on !== 'function' || !isSolidityTest(t.file) || !t.contract) continue;
    if (!memo.has(t.contract)) memo.set(t.contract, runsOf(t.contract));
    t.runs = memo.get(t.contract);
  }
  return tags;
}

/** A forge test function: its name, and visible to the runner. */
export const SOLIDITY_TEST_NAME = /^(test|invariant|statefulFuzz)/;
const isRunnableTest = (t) => SOLIDITY_TEST_NAME.test(t.name ?? '') && (t.visibility === 'public' || t.visibility === 'external');

/**
 * A test's opening: it / test, with any .only, .skip, .concurrent … and, for
 * a table-driven test, .each with its table: `it.each([…])('title', …)` or
 * `test.each`…`('title', …)`.
 */
const LEADING = /^(?:\[[^\]\n]*\]\s*)+/;
const BRACKET = /\[([^\]\n]*)\]/g;
const BRACKET_ID = /\[(?:[A-Z]{3}-\d{3}|model:)/g;

/** The index just past a string literal opened at `i` (', " or `), escapes honoured. */
function skipString(text, i) {
  const q = text[i];
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === '\\') j++;
    else if (text[j] === q) return j + 1;
  }
  return text.length;
}

/** The index just past the bracketed group opened at `i`, strings and comments skipped. */
function skipGroup(text, i) {
  const close = { '(': ')', '[': ']', '{': '}' };
  const stack = [];
  for (let j = i; j < text.length; j++) {
    const c = text[j];
    if (c === "'" || c === '"' || c === '`') j = skipString(text, j) - 1;
    else if (c === '/' && text[j + 1] === '/') j = text.indexOf('\n', j) === -1 ? text.length : text.indexOf('\n', j);
    else if (c === '/' && text[j + 1] === '*') j = text.indexOf('*/', j + 2) === -1 ? text.length : text.indexOf('*/', j + 2) + 1;
    else if (close[c]) stack.push(close[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) return j + 1;
    }
  }
  return text.length;
}

const skipSpace = (text, i) => {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
};

/** The index just past a regular expression literal opened at `i`. */
function skipRegex(text, i) {
  let cls = false;
  for (let j = i + 1; j < text.length; j++) {
    const c = text[j];
    if (c === '\\') j++;
    else if (c === '\n') return j;
    else if (cls) cls = c !== ']';
    else if (c === '[') cls = true;
    else if (c === '/') return j + 1;
  }
  return text.length;
}

/** The title that follows a test opener ending at `i`, or null. */
function titleAfter(text, i, chain) {
  // A curried modifier takes its argument first: it.each(table)('title'),
  // it.skipIf(cond)('title'), test.for(table)('title').
  if (/\.\s*(?:each|skipIf|runIf|for)$/.test(chain)) {
    if (text[i] === '(') i = skipGroup(text, i);
    else if (text[i] === '`') i = skipString(text, i);
    else return null;
    i = skipSpace(text, i);
  }
  if (text[i] !== '(') return null;
  i = skipSpace(text, i + 1);
  if (!["'", '"', '`'].includes(text[i])) return null;
  const end = skipString(text, i);
  return { at: i + 1, title: text.slice(i + 1, end - 1) };
}

/** A string literal's text as the runner sees it: its escapes decoded. */
export function unescapeLiteral(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r?\n|.)/g, (_, e) => {
    if (e[0] === 'u') return String.fromCodePoint(parseInt(e[1] === '{' ? e.slice(2, -1) : e.slice(1), 16));
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === '\n' || e === '\r\n') return '';
    return { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v', 0: '\0' }[e] ?? e;
  });
}

/**
 * Each test title in a file: { at: index of its first character, title }.
 * The source is walked once, skipping comments, string literals and regular
 * expressions, so a commented-out test or a test call quoted in a string is
 * not a test (and a tag left in it is refused as stray).
 */
export function testTitles(text) {
  const out = [];
  // Only a test's own modifiers: a suite (describe), a step or a hook is not a test.
  const opener = /(?:it|test)((?:\s*\.\s*(?:only|skip|todo|fails|fail|fixme|slow|concurrent|sequential|each|skipIf|runIf|for))*)(?![\w$]|\s*\.)\s*/y;
  const word = /[\w$]+/y;
  let prev = ''; // the last significant character, to tell a regex from a division
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      const n = text.indexOf('\n', i);
      i = n === -1 ? text.length : n;
    } else if (c === '/' && text[i + 1] === '*') {
      const n = text.indexOf('*/', i + 2);
      i = n === -1 ? text.length : n + 2;
    } else if (c === "'" || c === '"' || c === '`') {
      i = skipString(text, i);
      prev = 'a';
    } else if (c === '/' && (prev === '' || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev))) {
      i = skipRegex(text, i);
      prev = 'a';
    } else if (/[A-Za-z_$]/.test(c)) {
      word.lastIndex = i;
      const w = word.exec(text)[0];
      if ((w === 'it' || w === 'test') && prev !== '.') {
        opener.lastIndex = i;
        const m = opener.exec(text);
        const t = m && titleAfter(text, i + m[0].length, m[1]);
        if (t) out.push(t);
      }
      i += w.length;
      prev = 'a';
    } else {
      prev = c;
      i++;
    }
  }
  return out;
}

/**
 * Read `[<obligation>]` tags at the start of test titles in script tests.
 * Returns {tags, errors}. Every "[XXX-NNN" or "[model:" in a test file must
 * open such a title, or it is refused. Each tag keeps its test's title as its
 * name, so a result is matched to the test, not to the obligation.
 */
export function readScripts(root, files) {
  const tags = [];
  const errors = [];
  for (const f of files) {
    const text = readFileSync(join(root, f), 'utf8');
    const placed = new Set();
    for (const { at, title } of testTitles(text)) {
      const lead = LEADING.exec(title)?.[0];
      if (!lead) continue;
      for (const b of lead.matchAll(BRACKET)) {
        placed.add(at + b.index);
        tags.push({ file: f, line: lineAt(text, at + b.index), on: 'test', name: unescapeLiteral(title), contract: null, words: parseTagWords(b[1]) });
      }
    }
    for (const m of text.matchAll(BRACKET_ID)) {
      if (!placed.has(m.index)) errors.push({ file: f, line: lineAt(text, m.index), message: 'a specification tag that does not open a test title (it( or test( with the tag first)' });
    }
  }
  return { tags, errors };
}

/** Whether a Solidity file is a test, by where it lives. */
export const isSolidityTest = (file) => /(^|\/)test\//.test(file);

/**
 * Check every tag against the catalogue. `known` is the set of statement ids
 * in the specification (held ones included when read), `retired` the retired
 * ids, `obligations` every obligation the catalogue lists.
 *
 *   - a test tag names an obligation: <id> <kind> [<key>];
 *   - a code tag names a statement: <id> alone;
 *   - the id exists and is not retired, and is not a held id (900 to 999),
 *     whose tests carry their tags in the private records;
 *   - the kind and key match an obligation the catalogue lists. A tag with no
 *     key counts only where that kind's obligation has an empty key, so
 *     several tests of one case never stand in for a case nobody wrote.
 */
export function checkTags(tags, { known, retired, obligations }) {
  const errors = [];
  const byId = new Set(obligations.map(obligationId));
  const statementsWithObligations = new Set(obligations.map((o) => o.id));
  for (const t of tags) {
    const { id, kind, key, extra } = t.words;
    const where = { file: t.file, line: t.line };
    if (!id) {
      errors.push({ ...where, message: 'an empty tag' });
      continue;
    }
    const isModel = MODEL_ID.test(id);
    if (!isModel && !STATEMENT_ID.test(id)) {
      errors.push({ ...where, message: `"${id}" is not a statement id (XXX-NNN) or a model's (model:<name>)` });
      continue;
    }
    if (!isModel && Number(id.slice(4)) >= 900) {
      errors.push({ ...where, message: `${id} is a held statement; its tests carry their tags in the private records` });
      continue;
    }
    if (retired.has(id)) {
      errors.push({ ...where, message: `${id} is retired` });
      continue;
    }
    if (isModel ? !statementsWithObligations.has(id) : !known.has(id)) {
      errors.push({ ...where, message: `${id} does not exist in the specification` });
      continue;
    }
    const code = t.on !== 'test' && !isSolidityTest(t.file);
    if (!code && t.on === 'error') {
      errors.push({ ...where, message: 'an error in a test file is not a test; tag the test that expects it' });
      continue;
    }
    if (!code && t.on === 'function' && !isRunnableTest(t)) {
      errors.push({ ...where, message: `${t.name} is a helper, not a test: forge runs only public or external functions named test…, invariant… or statefulFuzz…; tag the test that calls it` });
      continue;
    }
    if (!code && t.on === 'function' && t.runs && !t.runs.length) {
      errors.push({ ...where, message: `no contract that runs inherits ${t.contract}, so ${t.name} never runs` });
      continue;
    }
    if (code) {
      if (kind) errors.push({ ...where, message: `code names the statement it implements by its id alone ("@custom:spec ${id}"); the kind of test belongs on a test` });
      continue;
    }
    if (!kind) {
      errors.push({ ...where, message: `a test names the obligation it satisfies: "${id} <kind of test> [<key>]"; see the catalogue` });
      continue;
    }
    const oid = [id, kind, key].filter(Boolean).join(' ');
    if (!byId.has(oid)) {
      const near = obligations.filter((o) => o.id === id && o.kind === kind).map(obligationId);
      const hint = near.length ? ` (${id} owes: ${near.slice(0, 6).join('; ')}${near.length > 6 ? '; …' : ''})` : ` (${id} owes no ${kind} test)`;
      errors.push({ ...where, message: `"${oid}" matches no obligation in the catalogue${extra && !key ? '' : ''}${hint}` });
    }
  }
  return errors;
}

/**
 * The gap report: for each statement, each obligation and the tests that carry
 * it, with every obligation that has none listed by its id. Markdown.
 */
export function gapReport(obligations, tags, { title = 'Specification gap report' } = {}) {
  const carried = new Map();
  for (const t of tags) {
    if (t.on !== 'test' && !isSolidityTest(t.file)) continue;
    const oid = [t.words.id, t.words.kind, t.words.key].filter(Boolean).join(' ');
    if (!carried.has(oid)) carried.set(oid, []);
    carried.get(oid).push((t.name ? `${t.file}:${t.line} ${t.contract ? `${t.contract}.` : ''}${t.name}` : `${t.file}:${t.line}`).replace(/[\\|]/g, '\\$&'));
  }
  const groups = new Map();
  for (const o of obligations) {
    const g = o.id.startsWith('model:') ? o.id : o.id.slice(0, 3);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(o);
  }
  // A refusal that lists no parties is never shown as covered: its tests
  // are listed, but the obligation stays open until its parties are split.
  const unsplit = (o) => /parties not split/.test(o.note ?? '');
  const isMet = (o) => carried.has(obligationId(o)) && !unsplit(o);
  const total = obligations.length;
  const met = obligations.filter(isMet).length;
  const lines = [`# ${title}`, '', `${met} of ${total} obligations carry at least one test. Generated from the catalogue and the tags; not committed.`, '', '| Group | Obligations | Carried | Open |', '| --- | --- | --- | --- |'];
  for (const [g, os] of groups) {
    const c = os.filter(isMet).length;
    lines.push(`| ${g} | ${os.length} | ${c} | ${os.length - c} |`);
  }
  for (const [g, os] of groups) {
    lines.push('', `## ${g}`, '', '| Obligation | Tests |', '| --- | --- |');
    for (const o of os) {
      const tests = carried.get(obligationId(o));
      const cell = tests ? tests.join('<br>') : '**none**';
      lines.push(`| \`${obligationId(o)}\` | ${unsplit(o) ? `${cell} (**parties not split**)` : cell} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

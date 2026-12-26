/**
 * #5128 — every path an app calls on the indexer or the agent is served by
 * one of them in the same tree. An app screen merged before its service then
 * fails here instead of showing its user an error.
 *
 * The rule is closed, so nothing has to guess which text is a request: EVERY
 * path-shaped text in an app's source (a string, template or `+` chain that
 * starts with `/word`, after an origin or not) must be one of
 *   1. served: a route of the indexer's or the agent's `src/index.ts`, read
 *      from its tests on the request's own `.pathname`;
 *   2. a page of the app itself, read from its own route table, unless the
 *      text is asked of a service: handed to a function named in `requests`,
 *      or put after the indexer's or the agent's address;
 *   3. a static file (`/logo.svg`);
 *   4. named in `service-paths.json`: `elsewhere` (another site's path, or an
 *      app's own address the route table does not carry; `*` = in any app), `joined` (a path put
 *      together from parts, with the whole paths it calls, each of them
 *      served), or `gaps` (called before its service is in, with its issue).
 * Anything else fails by file and line. An entry nothing needs any more fails
 * too, so the list cannot go stale: the change that adds a service's route
 * removes its gap. A served path handed to a function `requests` does not name
 * fails as well, so a new way of asking is named with its first use.
 *
 * Three limits, stated: it compares paths, not methods; a path no text in
 * the source holds from its first `/` on (`origin + '/' + path`) is seen only
 * as `/*`, which is why `joined` exists; and a path that is also a page of the
 * app passes as the page when it is kept in a name before it is asked for.
 *
 * `node packages/lib/scripts/check-service-paths.mjs`
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '../../..');
export const SERVICES = ['indexer', 'agent'];
/** Each app, and the file that holds its route table (`null` = it has none). */
export const APPS = { app: 'src/App.tsx', alpha05: 'src/routes/pageMap.ts', alpha06: null };

const parse = (name, text) =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** A written part of a path as it stands; a changing one (a template's hole, a
 *  route's parameter) as `*`. */
const segment = (s) => (/^[a-zA-Z\d][\w.-]*$/.test(s) ? s : '*');
/** `/loans/*` as its segments. */
export const segments = (path) => path.split('/').slice(1).map(segment);

const isPathname = (n) => ts.isPropertyAccessExpression(n) && n.name.text === 'pathname';

/** What a test on the request's path accepts: `{ exact }`, `{ prefix }` or
 *  nothing. A test on any other value (a caller budget's `path`) is no route. */
function pathTest(n) {
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
    const [at, text] = isPathname(n.left) ? [n.left, n.right] : [n.right, n.left];
    if (isPathname(at) && ts.isStringLiteralLike(text) && /^\/\w/.test(text.text)) return { exact: segments(text.text) };
  } else if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && isPathname(n.expression.expression)) {
    const [arg] = n.arguments;
    const method = n.expression.name.text;
    if (method === 'match' && arg?.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      // `^\/loans\/(\d+)$`: a part that is not a plain word is a parameter.
      const whole = /^\/\^(\\\/.+)\$\/\w*$/.exec(arg.text);
      if (whole) return { exact: whole[1].split('\\/').slice(1).map(segment) };
    } else if (method === 'startsWith' && arg && ts.isStringLiteralLike(arg) && /^\/\w.*\/$/.test(arg.text)) {
      return { prefix: segments(arg.text.slice(0, -1)) };
    }
  }
  return undefined;
}

/** The routes a service's request handler answers. */
export function servedPaths(text) {
  const exact = [];
  const prefixes = [];
  walk(parse('index.ts', text), (n) => {
    const found = pathTest(n);
    if (found?.exact) exact.push(found.exact);
    if (!ts.isIfStatement(n)) return;
    // A block that tests the path again answers the routes it spells out, and
    // is counted by those. Any other prefix block answers all below it.
    let spelledOut = false;
    walk(n.thenStatement, (inner) => { spelledOut ||= pathTest(inner) !== undefined; });
    if (!spelledOut) walk(n.expression, (c) => { const p = pathTest(c)?.prefix; if (p) prefixes.push(p); });
  });
  return { exact, prefixes };
}

/** A changing part stands for a value (a number, an address, a hash), so it
 *  fits a written part that starts with a digit (`84532`, `1inch`) and never a
 *  word. Two written parts must be the same. */
const isValue = (s) => /^\d/.test(s);
const fits = (a, b) => a === b || (a === '*' && isValue(b)) || (b === '*' && isValue(a));
const same = (called, served) => called.length === served.length && called.every((s, i) => fits(s, served[i]));

export function isServed(path, services) {
  const s = segments(path);
  return services.some(
    ({ exact, prefixes }) =>
      exact.some((e) => same(s, e)) || prefixes.some((p) => s.length > p.length && same(s.slice(0, p.length), p)),
  );
}

/** An app's own pages: every `path="/…"` or `path: '/…'` of its route table,
 *  and the address of the same page in the other app. */
export function pagePaths(name, text) {
  const pages = [];
  walk(parse(name, text), (n) => {
    const at = ts.isJsxAttribute(n) ? n.initializer : ts.isPropertyAssignment(n) ? n.initializer : undefined;
    if (at && /^(path|currentApp)$/.test(n.name.getText()) && ts.isStringLiteralLike(at) && at.text.startsWith('/'))
      pages.push(segments(at.text));
  });
  return pages;
}

const SERVICE_NAME = /indexer|agent|origin|root/i;

/** `+`, `??`, `||` and `&&` give their text on; a comparison does not. */
const JOINS = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.AmpersandAmpersandToken]);

/** The name of the function a text is handed to, itself or as one of its
 *  choices: `getJson` for `getJson(x ? '/one' : '/two')`. */
function handedTo(n) {
  let at = n;
  while (ts.isParenthesizedExpression(at.parent) || ts.isConditionalExpression(at.parent) || (ts.isBinaryExpression(at.parent) && JOINS.has(at.parent.operatorToken.kind)) || ts.isTemplateSpan(at.parent) || ts.isTemplateExpression(at.parent))
    at = at.parent;
  const call = at.parent;
  if (!ts.isCallExpression(call) || !call.arguments.includes(at)) return undefined;
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : undefined;
}

/** Every path-shaped text of a source file: `{ path, line }`, with `to` the
 *  function it is handed to and `service` when a service's address stands
 *  before it. */
export function writtenPaths(name, text) {
  const source = parse(name, text);
  const found = [];
  /** The text of an expression, `*` for each part only known when it runs. */
  const flat = (n) => {
    if (ts.isStringLiteralLike(n)) return n.text;
    if (ts.isParenthesizedExpression(n)) return flat(n.expression);
    if (ts.isTemplateExpression(n)) return n.head.text + n.templateSpans.map((s) => `*${s.literal.text}`).join('');
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) return flat(n.left) + flat(n.right);
    return '*';
  };
  const first = (n) =>
    ts.isBinaryExpression(n) ? first(n.left) : ts.isTemplateExpression(n) && n.head.text === '' ? n.templateSpans[0].expression : n;
  const take = (n) => {
    const whole = flat(n).split(/[?#]/)[0];
    const before = whole.startsWith('*/') ? first(n).getText() : '';
    const toService = SERVICE_NAME.test(before);
    const path = whole.replace(/^\*(?=\/)/, '');
    if (toService ? /^\/[\w*]/.test(path) : /^\/[a-zA-Z]/.test(path))
      found.push({ path, line: source.getLineAndCharacterOfPosition(n.getStart()).line + 1, to: handedTo(n), service: /indexer|agent/i.test(before) });
  };
  const visit = (n) => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    const chain = ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken;
    if (chain || ts.isTemplateExpression(n) || ts.isStringLiteralLike(n)) {
      take(n);
      // The parts of a chain are read as one text; what stands inside a
      // changing part (a choice, a call) is read on its own.
      const inner = (p) => {
        if (ts.isParenthesizedExpression(p)) inner(p.expression);
        else if (ts.isBinaryExpression(p) && p.operatorToken.kind === ts.SyntaxKind.PlusToken) (inner(p.left), inner(p.right));
        else if (ts.isTemplateExpression(p)) p.templateSpans.forEach((s) => inner(s.expression));
        else if (!ts.isStringLiteralLike(p)) ts.forEachChild(p, visit);
      };
      inner(n);
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(source);
  return found;
}

/** `/lend*` is the page `/lend` with something after it, or a part that
 *  starts with the word: both readings count. */
const readings = (path) => [path, path.replace(/\*+$/, ''), path.replace(/(?<=\/)\*+$/, '')].filter((p) => p !== '');
const isPage = (path, pages) => readings(path).some((p) => pages.some((page) => same(segments(p), page)));
const isFile = (path) => /\.[a-z]\w*$/.test(path);

/**
 * `written`: `{ app, file, path, line, to, service }[]`. Returns the problems, one text each.
 */
export function check({ written, services, pages, lists }) {
  const problems = [];
  const used = new Set();
  const entry = (kind, list, w) => {
    const hit = list.find((e) => (e.app === w.app || e.app === '*') && e.path === w.path && (e.file === undefined || e.file === w.file));
    if (hit) used.add(hit);
    return hit && kind;
  };
  const elsewhere = Object.entries(lists.elsewhere).flatMap(([app, paths]) => paths.map((path) => ({ app, path })));
  const asks = new Set();
  for (const w of written) {
    const page = isPage(w.path, pages[w.app]);
    const asked = w.service || lists.requests.includes(w.to);
    if (lists.requests.includes(w.to)) asks.add(w.to);
    if (isServed(w.path, services)) {
      if (w.to !== undefined && !asked && !page)
        problems.push(`apps/${w.app}/${w.file}:${w.line} — ${w.to}() is handed the service path ${w.path}: name it in "requests".`);
      continue;
    }
    if (entry('gap', lists.gaps, w) || entry('joined', lists.joined, w)) continue;
    if ((page && !asked) || isFile(w.path)) continue;
    if (entry('elsewhere', elsewhere, w)) continue;
    problems.push(`apps/${w.app}/${w.file}:${w.line} — ${w.path} is not served by the indexer or the agent, and is ${page ? 'asked of a service here' : 'no page of the app'}.`);
  }
  for (const name of lists.requests)
    if (!asks.has(name)) problems.push(`service-paths.json — requests ${name} is handed no path any more: remove the entry.`);
  for (const j of lists.joined)
    for (const path of j.calls)
      if (!isServed(path, services)) problems.push(`service-paths.json — joined ${j.app} ${j.path} calls ${path}, which nothing serves.`);
  for (const g of lists.gaps)
    if (isServed(g.path, services)) problems.push(`service-paths.json — gap ${g.app} ${g.path} (#${g.issue}) is served now: remove the entry.`);
    else if (!used.has(g)) problems.push(`service-paths.json — gap ${g.app} ${g.path} (#${g.issue}) is not called any more: remove the entry.`);
  for (const e of [...lists.joined, ...elsewhere])
    if (!used.has(e)) problems.push(`service-paths.json — ${e.app} ${e.path} is not needed any more: remove the entry.`);
  return problems;
}

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const at = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(at);
    return /\.tsx?$/.test(e.name) && !/\.test\.tsx?$|\.d\.ts$/.test(e.name) ? [at] : [];
  });
}

export function readTree(root = ROOT) {
  const read = (path) => readFileSync(join(root, path), 'utf8');
  const services = SERVICES.map((s) => servedPaths(read(`apps/${s}/src/index.ts`)));
  const pages = {};
  const written = [];
  for (const [app, table] of Object.entries(APPS)) {
    pages[app] = table === null ? [] : pagePaths(table, read(`apps/${app}/${table}`));
    for (const file of sourceFiles(join(root, 'apps', app, 'src'))) {
      const name = relative(join(root, 'apps', app), file);
      for (const p of writtenPaths(name, readFileSync(file, 'utf8'))) written.push({ app, file: name, ...p });
    }
  }
  return { written, services, pages, lists: JSON.parse(readFileSync(join(HERE, 'service-paths.json'), 'utf8')) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tree = readTree();
  const problems = check(tree);
  // A reader that finds nothing would pass everything.
  if (tree.services.some((s) => s.exact.length < 10)) problems.push('A service has fewer than 10 readable routes: its index.ts no longer has the shape this check reads.');
  if (problems.length > 0) {
    console.error(`[check-service-paths] ${problems.length} problem(s):\n\n${problems.map((p) => `  ${p}`).join('\n')}\n
Serve the path in the same change, or name it in packages/lib/scripts/service-paths.json:
"gaps" (with its issue) when its service comes later, "elsewhere" when it is no path of ours.`);
    process.exit(1);
  }
  console.log(`[check-service-paths] OK — ${tree.written.length} path(s) in ${Object.keys(APPS).length} apps; ${tree.lists.gaps.length} known gap(s).`);
}

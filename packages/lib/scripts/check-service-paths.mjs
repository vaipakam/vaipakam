/**
 * #5128 — every path an app calls on the indexer or the agent is served by
 * one of them in the same tree. An app screen merged before its service then
 * fails here instead of showing its user an error.
 *
 * The rule is closed, so nothing has to guess which text is a request: EVERY
 * path-shaped text in an app's source (a string, template or `+` chain that
 * starts with `/word`, after an origin or not) must be one of
 *   1. served: a route of the indexer's or the agent's `src/index.ts`;
 *   2. a page of the app itself, read from its own route table;
 *   3. a static file (`/logo.svg`);
 *   4. named in `service-paths.json`: `elsewhere` (another site's path, or an
 *      app's own address the route table does not carry; `*` = in any app), `joined` (a path put
 *      together from parts, with the whole paths it calls, each of them
 *      served), or `gaps` (called before its service is in, with its issue).
 * Anything else fails by file and line. An entry nothing needs any more fails
 * too, so the list cannot go stale: the change that adds a service's route
 * removes its gap.
 *
 * Two limits, stated: it compares paths, not methods, and a path no text in
 * the source holds from its first `/` on (`origin + '/' + path`) is seen only
 * as `/*`, which is why `joined` exists.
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

/** `/loans/*` as its segments; a changing part is `*`, a number too. */
export const segments = (path) =>
  path.split('/').slice(1).map((s) => (/^[a-zA-Z][\w.-]*$/.test(s) ? s : '*'));

/** The routes a service's request handler answers. */
export function servedPaths(text) {
  const exact = [];
  const prefixes = [];
  walk(parse('index.ts', text), (n) => {
    if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) {
      for (const side of [n.left, n.right])
        if (ts.isStringLiteralLike(side) && /^\/\w/.test(side.text)) exact.push(segments(side.text));
    } else if (n.kind === ts.SyntaxKind.RegularExpressionLiteral) {
      // `^\/loans\/(\d+)$`: a part that is not a plain word is a parameter.
      const whole = /^\/\^((?:\\\/.+)+)\$\/\w*$/.exec(n.text);
      if (whole) exact.push(whole[1].split('\\/').slice(1).map((s) => (/^[a-zA-Z][\w-]*$/.test(s) ? s : '*')));
    } else if (
      ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) &&
      n.expression.name.text === 'startsWith' && n.arguments[0] && ts.isStringLiteralLike(n.arguments[0]) &&
      /^\/\w.*\/$/.test(n.arguments[0].text)
    ) {
      prefixes.push(segments(n.arguments[0].text.slice(0, -1)));
    }
  });
  // A prefix serves what is below it only when the routes below are not
  // spelled out: otherwise it is just the block those routes stand in.
  const under = (p, e) => p.every((s, i) => s === e[i]);
  return { exact, prefixes: prefixes.filter((p) => !exact.some((e) => under(p, e))) };
}

const same = (called, served) => called.length === served.length && called.every((s, i) => s === served[i]);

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

/** Every path-shaped text of a source file: `{ path, line }`. */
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
    const toService = whole.startsWith('*/') && SERVICE_NAME.test(first(n).getText());
    const path = whole.replace(/^\*(?=\/)/, '');
    if (toService ? /^\/[\w*]/.test(path) : /^\/[a-zA-Z]/.test(path))
      found.push({ path, line: source.getLineAndCharacterOfPosition(n.getStart()).line + 1 });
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
 * `written`: `{ app, file, path, line }[]`. Returns the problems, one text each.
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
  for (const w of written) {
    if (isServed(w.path, services)) continue;
    if (entry('gap', lists.gaps, w) || entry('joined', lists.joined, w)) continue;
    if (isPage(w.path, pages[w.app]) || isFile(w.path)) continue;
    if (entry('elsewhere', elsewhere, w)) continue;
    problems.push(`apps/${w.app}/${w.file}:${w.line} — ${w.path} is not served by the indexer or the agent, and is no page of the app.`);
  }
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

/**
 * #4431 — the modules the chain-only copy can reach, for the reach tests
 * (Security's root rules A and B on #4636). Test-only: it walks the import
 * graph from the app's entry with TypeScript's own module resolution, so
 * a workspace package import (`@vaipakam/lib/...`) is followed into its
 * source the way the bundler follows it. Type-only imports are skipped:
 * they never reach the bundle. node_modules are outside the rule (third
 * party code is the build's, not ours) and are not walked.
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export const APP_ROOT = path.resolve(__dirname, '..', '..');
const REPO_ROOT = path.resolve(APP_ROOT, '..', '..');
const ENTRY = path.join(APP_ROOT, 'src', 'main.tsx');

function compilerOptions(): ts.CompilerOptions {
  const file = path.join(APP_ROOT, 'tsconfig.app.json');
  const read = ts.readConfigFile(file, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, APP_ROOT);
  return parsed.options;
}

/** The module specifiers a file imports or re-exports at run time. */
function runtimeImports(source: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnly =
        clause?.isTypeOnly ||
        (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 &&
          clause.namedBindings.elements.every((e) => e.isTypeOnly));
      if (!typeOnly && ts.isStringLiteral(node.moduleSpecifier)) out.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        out.push(node.moduleSpecifier.text);
      }
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      out.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return out;
}

export function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

let memo: string[] | null = null;

/** Every first-party source file the copy can reach, repo-relative, sorted. */
export function copyReachableFiles(): string[] {
  if (memo) return memo;
  const options = compilerOptions();
  const seen = new Set<string>();
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    if (!/\.(ts|tsx|mts)$/.test(file) || /\.d\.m?ts$/.test(file)) continue;
    for (const spec of runtimeImports(parse(file))) {
      const r = ts.resolveModuleName(spec, file, options, ts.sys).resolvedModule;
      if (!r) continue;
      let resolved = r.resolvedFileName;
      try {
        resolved = fs.realpathSync(resolved);
      } catch {
        continue;
      }
      if (resolved.includes(`${path.sep}node_modules${path.sep}`)) continue;
      if (!resolved.startsWith(REPO_ROOT)) {
        // A worktree whose node_modules links to another checkout resolves a
        // workspace package there; the same file in this checkout is meant.
        const at = resolved.lastIndexOf(`${path.sep}packages${path.sep}`);
        const here = at >= 0 ? path.join(REPO_ROOT, resolved.slice(at + 1)) : '';
        if (!here || !fs.existsSync(here)) continue;
        resolved = here;
      }
      // A declaration file stands for a JavaScript module beside it.
      const js = resolved.replace(/\.d\.(m?)ts$/, '.$1js');
      queue.push(js !== resolved && fs.existsSync(js) ? js : resolved);
    }
  }
  memo = [...seen]
    .filter((f) => /\.(ts|tsx|mts|js|mjs)$/.test(f) && !/\.d\.m?ts$/.test(f))
    .map((f) => path.relative(REPO_ROOT, f).split(path.sep).join('/'))
    .sort();
  return memo;
}

export function repoPath(rel: string): string {
  return path.join(REPO_ROOT, rel);
}

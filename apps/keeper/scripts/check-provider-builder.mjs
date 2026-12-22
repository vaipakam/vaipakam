#!/usr/bin/env node
/**
 * #4921: `src/providers.ts` is the one place a keeper client gets its
 * transport. `ChainConfig` carries no URL, so `http(chain.rpc)` does not
 * compile; this check backs that up, over the source's syntax tree:
 *
 *  1. viem's transport makers (`http`, `fallback`, `webSocket`, `custom`,
 *     `createTransport`) are used only by the builder and by the callers in
 *     SEPARATE_LISTS, whose endpoints (or lack of one) are deliberately not a
 *     network's providers. Each of those may make the stated number of transports.
 *  2. A network's provider setting (every `env.RPC_*` that `env.ts` reads) is
 *     named nowhere else.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const MAKERS = new Set(['http', 'fallback', 'webSocket', 'custom', 'createTransport', 'ipc']);
const BUILDER = 'src/providers.ts';
const SETTINGS = 'src/env.ts';
/** Files with their own endpoint list, and how many transports each makes. */
export const SEPARATE_LISTS = {
  'src/submissionQueue.ts': { uses: 1, why: 'PRIVATE_TX_RPCS: private submission endpoints, never a read' },
  'src/nonceTakeover.ts': { uses: 1, why: 'NONCE_CHECK_RPCS: a second opinion on the nonce' },
  'src/rewardDayClose/peers.ts': { uses: 1, why: 'a client with no endpoint, every request of which fails, for a peer that could not be attested' },
  'host/autoPauseChain.ts': { uses: 1, why: 'AUTO_PAUSE_SECOND_RPC_*: both endpoints must agree, never a failover' },
};

const parse = (file, text) => ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (c) => walk(c, visit));
}

/** The provider settings `env.ts` reads as `env.RPC_*`. */
export function providerSettings(envText) {
  const names = new Set();
  walk(parse(SETTINGS, envText), (n) => {
    if (ts.isPropertyAccessExpression(n) && n.expression.getText() === 'env' && /^RPC_/.test(n.name.text)) names.add(n.name.text);
  });
  return names;
}

/** Problems in one file, as lines. */
export function problemsIn(file, text, settings) {
  const out = [];
  const src = parse(file, text);
  const at = (n) => `${file}:${src.getLineAndCharacterOfPosition(n.getStart()).line + 1}`;
  const makers = new Set();
  const namespaces = new Set();
  walk(src, (n) => {
    if (!ts.isImportDeclaration(n) || !/^viem(\/|$)/.test(n.moduleSpecifier.text)) return;
    const b = n.importClause?.namedBindings;
    if (b && ts.isNamespaceImport(b)) namespaces.add(b.name.text);
    if (b && ts.isNamedImports(b)) {
      for (const e of b.elements) if (MAKERS.has((e.propertyName ?? e.name).text)) makers.add(e.name.text);
    }
  });
  const uses = [];
  walk(src, (n) => {
    if (ts.isIdentifier(n) && makers.has(n.text) && !ts.isImportSpecifier(n.parent) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !(ts.isPropertyAssignment(n.parent) && n.parent.name === n)) uses.push(n);
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression) && namespaces.has(n.expression.text) && MAKERS.has(n.name.text)) uses.push(n);
    if (file !== SETTINGS && (ts.isIdentifier(n) || ts.isStringLiteralLike(n)) && settings.has(n.text)) {
      out.push(`${at(n)}: reads ${n.text}; only ${SETTINGS} reads a network's provider setting`);
    }
  });
  const allowed = SEPARATE_LISTS[file]?.uses ?? 0;
  if (file !== BUILDER && uses.length > allowed) {
    out.push(
      ...uses.map((n) => `${at(n)}: makes a viem transport (${n.getText()}); use readClient / sendTransport from ${BUILDER}${allowed ? ` (this file may make ${allowed}: ${SEPARATE_LISTS[file].why})` : ''}`),
    );
  }
  return out;
}

function main() {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const settings = providerSettings(readFileSync(join(root, SETTINGS), 'utf8'));
  if (settings.size === 0) throw new Error(`${SETTINGS} reads no env.RPC_* setting; this check has lost its anchor`);
  const files = ['src', 'host'].flatMap((d) =>
    readdirSync(join(root, d), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.ts'))
      .map((e) => relative(root, join(e.parentPath, e.name))),
  );
  const problems = files.flatMap((f) => problemsIn(f, readFileSync(join(root, f), 'utf8'), settings));
  if (problems.length > 0) {
    console.error(`check-provider-builder: ${problems.length} problem(s)\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`check-provider-builder: ${files.length} files, ${settings.size} provider settings, one builder`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();

/**
 * #4431 — Security's root rule A on #4636: ONE transport rule.
 *
 * Every chain read the chain-only copy makes goes through one factory
 * (`chain/readTransport.ts`, built on `chainOnly/walletReads.ts`): wallet
 * first, counted, generation-fenced, and handed to the one wagmi config,
 * which keeps no answer between calls. This test walks every first-party
 * module the copy can reach (the import graph from `main.tsx`) and fails on
 * any viem / wagmi client or transport made anywhere else, and on any other
 * way of reaching a network (`fetch`, a socket, a beacon) outside the one
 * off-chain door, `lib/offChainNetwork.ts`, which refuses in the copy.
 *
 * A new entry in either allowlist needs a reason a reviewer can check.
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { copyReachableFiles, parse, repoPath } from './copyReach.testlib';

/** The viem / wagmi names that make a client or a transport. */
const CLIENT_MAKERS = new Set([
  'createPublicClient',
  'createWalletClient',
  'createTestClient',
  'createClient',
  'createConfig',
  'http',
  'fallback',
  'webSocket',
  'custom',
  'ipc',
]);

/** Where each maker may be called, and why. */
const FACTORY_FILES: Readonly<Record<string, { makers: ReadonlySet<string>; reason: string }>> = {
  'apps/app/src/chain/readTransport.ts': {
    makers: new Set(['http', 'fallback', 'webSocket']),
    reason: 'the one read-transport factory',
  },
  'apps/app/src/chainOnly/walletReads.ts': {
    makers: new Set(['custom']),
    reason: 'the wallet-first transport the factory composes',
  },
  'apps/app/src/chain/wagmi.ts': {
    makers: new Set(['createConfig']),
    reason: 'the one wagmi config, built over the factory\'s transports',
  },
};
const allowedMaker = (rel: string, maker: string) => FACTORY_FILES[rel]?.makers.has(maker) ?? false;

/** Global network primitives, and the one file that may use them. */
const NETWORK_PRIMITIVES = new Set(['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest', 'sendBeacon']);
const NETWORK_DOOR: Readonly<Record<string, string>> = {
  'apps/app/src/lib/offChainNetwork.ts': 'the one off-chain door; refuses every request in the copy',
};

const VIEM_MODULE = /^(viem|wagmi|@wagmi\/core)(\/.*)?$/;

interface Finding {
  file: string;
  line: number;
  what: string;
}

/** Local names bound to a client maker by an import from viem or wagmi. */
function makerBindings(src: ts.SourceFile): { named: Map<string, string>; namespaces: Set<string> } {
  const named = new Map<string, string>();
  const namespaces = new Set<string>();
  for (const st of src.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier)) continue;
    if (!VIEM_MODULE.test(st.moduleSpecifier.text)) continue;
    const b = st.importClause?.namedBindings;
    if (!b) continue;
    if (ts.isNamespaceImport(b)) namespaces.add(b.name.text);
    else
      for (const e of b.elements) {
        const imported = (e.propertyName ?? e.name).text;
        if (CLIENT_MAKERS.has(imported)) named.set(e.name.text, imported);
      }
  }
  return { named, namespaces };
}

function scan(rel: string): Finding[] {
  return scanSource(parse(repoPath(rel)), rel);
}

function scanSource(src: ts.SourceFile, rel: string): Finding[] {
  const { named, namespaces } = makerBindings(src);
  const out: Finding[] = [];
  const at = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      // A client maker, called by its imported name or through a namespace.
      if (ts.isIdentifier(callee) && named.has(callee.text) && !allowedMaker(rel, named.get(callee.text)!)) {
        out.push({ file: rel, line: at(node), what: named.get(callee.text)! });
      }
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        namespaces.has(callee.expression.text) &&
        CLIENT_MAKERS.has(callee.name.text) &&
        !allowedMaker(rel, callee.name.text)
      ) {
        out.push({ file: rel, line: at(node), what: callee.name.text });
      }
      // A global network primitive: `fetch(...)`, `new WebSocket(...)`,
      // `globalThis.fetch(...)`, `navigator.sendBeacon(...)`.
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) &&
            ['globalThis', 'window', 'self', 'navigator'].includes(callee.expression.text)
          ? callee.name.text
          : null;
      if (name && NETWORK_PRIMITIVES.has(name) && !NETWORK_DOOR[rel]) {
        out.push({ file: rel, line: at(node), what: name });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return out;
}

describe('#4431 one transport rule (Security root rule A)', () => {
  const files = copyReachableFiles();

  it('walks the copy from its entry into the workspace packages', () => {
    expect(files).toContain('apps/app/src/main.tsx');
    expect(files).toContain('apps/app/src/chain/wagmi.ts');
    expect(files.some((f) => f.startsWith('packages/'))).toBe(true);
    for (const f of [...Object.keys(FACTORY_FILES), ...Object.keys(NETWORK_DOOR)]) expect(files).toContain(f);
  });

  it('makes no viem or wagmi client or transport outside the one factory', () => {
    expect(files.flatMap(scan).filter((f) => CLIENT_MAKERS.has(f.what))).toEqual([]);
  });

  it('reaches no network outside the one off-chain door', () => {
    expect(files.flatMap(scan).filter((f) => NETWORK_PRIMITIVES.has(f.what))).toEqual([]);
  });

  it('the scan sees a maker or a fetch where one is written', () => {
    // The probe the rule stands on: a file outside the allowlists that makes
    // a transport and fetches is reported, so a green run is not a scan that
    // looked at nothing.
    const probe = ts.createSourceFile(
      'probe.ts',
      "import { http as h } from 'viem'; import * as w from 'wagmi'; h('x'); w.fallback([]); fetch('x'); new WebSocket('x');",
      ts.ScriptTarget.Latest,
      true,
    );
    expect(scanSource(probe, 'apps/app/src/probe.ts').map((f) => f.what)).toEqual([
      'http',
      'fallback',
      'fetch',
      'WebSocket',
    ]);
    // The same calls inside the allowlisted files are not reported.
    // In the factory, only the makers it is allowed are passed over.
    expect(scanSource(probe, 'apps/app/src/chain/readTransport.ts').map((f) => f.what)).toEqual(['fetch', 'WebSocket']);
    expect(scanSource(probe, 'apps/app/src/chain/wagmi.ts').map((f) => f.what)).toEqual([
      'http',
      'fallback',
      'fetch',
      'WebSocket',
    ]);
  });
});

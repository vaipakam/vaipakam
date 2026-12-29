/**
 * #4431 — Security's root rule B on #4636: ONE state rule.
 *
 * Module-level state in code the chain-only copy can reach lives for the
 * whole tab, across a read-again and a wallet change. So any of it that can
 * hold something read from the chain is made through one helper,
 * `generationScoped` (`chainOnly/walletReads.ts`): it is made new at every
 * read-again, and a write from a request that began before one is dropped.
 *
 * This test walks every first-party module the copy can reach and fails on
 * any other module-level mutable binding: a top-level `let` or `var`, a
 * `Map`, `Set`, `WeakMap` or `WeakSet`, or an object or array literal the
 * module writes to after load. One that holds nothing read from the chain
 * (a listener registry, a build constant, a UI timer) is listed below with
 * the reason it is not chain data. A new entry needs a reason a reviewer
 * can check.
 */
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { copyReachableFiles, parse, repoPath } from './copyReach.testlib';

/** `file#name` → why that module-level state holds nothing read from the chain. */
const NOT_CHAIN_STATE: Readonly<Record<string, string>> = {
  'apps/app/src/chain/railHealth.ts#state': 'the push-rail health verdict and its listeners: decides only how often to read, never a figure shown',
  'apps/app/src/chain/railHealth.ts#lastComputed': 'the push-rail health verdict and its listeners: decides only how often to read, never a figure shown',
  'apps/app/src/chain/railHealth.ts#listeners': 'the push-rail health verdict and its listeners: decides only how often to read, never a figure shown',
  'apps/app/src/chain/railHealth.ts#lastBlockAtMs': 'the push-rail health verdict and its listeners: decides only how often to read, never a figure shown',
  'apps/app/src/chain/receiptSync.ts#channel': "handles to the tab's BroadcastChannel and its one query cache; they hold no answer (the cache is reset at every read-again by resetCacheOnReadAgain)",
  'apps/app/src/chain/receiptSync.ts#sharedClient': "handles to the tab's BroadcastChannel and its one query cache; they hold no answer (the cache is reset at every read-again by resetCacheOnReadAgain)",
  'apps/app/src/chain/wagmi.ts#generation': "the wallet watcher's own fence, so a late provider lookup never restores a wallet that left",
  'apps/app/src/chainOnly/standingApprovals.ts#entries': 'approvals a stopped cleanup left in force (#4636 r3): addresses only, no amount, and the notice reads the chain afresh; it must outlive the read-again that stopped the cleanup',
  'apps/app/src/chainOnly/standingApprovals.ts#nextId': 'approvals a stopped cleanup left in force (#4636 r3): addresses only, no amount, and the notice reads the chain afresh; it must outlive the read-again that stopped the cleanup',
  'apps/app/src/chainOnly/standingApprovals.ts#openByFlow': 'approvals each step sent and has not settled, keyed by the step (#4636 r10, r14): addresses only, no amount; the read-again records them for the new screen and empties it',
  'apps/app/src/chainOnly/standingApprovals.ts#listeners': 'approvals a stopped cleanup left in force (#4636 r3): addresses only, no amount, and the notice reads the chain afresh; it must outlive the read-again that stopped the cleanup',
  'apps/app/src/contracts/settingsVersion.ts#remembered': 'which vault settings version this page already told the user about, when the browser refuses storage: every step reads the version from the chain afresh, and a wrong entry only repeats or skips the one-time notice',
  'apps/app/src/chainOnly/walletReads.ts#current': 'the wallet-read module itself: the read source, the generation and the public-read record the banner discloses',
  'apps/app/src/chainOnly/walletReads.ts#listeners': 'the wallet-read module itself: the read source, the generation and the public-read record the banner discloses',
  'apps/app/src/chainOnly/walletReads.ts#readAgainListeners': 'the wallet-read module itself: the read source, the generation and the public-read record the banner discloses',
  'apps/app/src/chainOnly/walletReads.ts#publicReads': 'the wallet-read module itself: the read source, the generation and the public-read record the banner discloses',
  'apps/app/src/chainOnly/walletReads.ts#version': 'the wallet-read module itself: the read source, the generation and the public-read record the banner discloses',
  'apps/app/src/chainOnly/walletReads.ts#generation': 'the wallet-read module itself: the read source, the generation and the public-read record the banner discloses',
  'apps/app/src/chainOnly/walletReads.ts#walletAttemptGeneration': 'the generation each failed wallet attempt started in, keyed weakly by its error object; holds no figure, only what stops a dropped attempt reaching the public endpoint',
  'apps/app/src/contracts/approvalFlow.ts#ledgers': 'what each running step approved and how to put it back, keyed weakly by the step; never a figure shown, and a read-again refuses the sends of an older step',
  'apps/app/src/contracts/tosAcceptancePin.ts#pins': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#adoptionCounter': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#witnessWall': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#witnessMono': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#lastFaultMono': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#monoNow': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#lastBeatWall': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#lastBeatMono': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#lastBeatAdoption': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#beatTimer': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#poisonListeners': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#reconciliationHolds': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/tosAcceptancePin.ts#holdListeners': "the Terms acceptance pin (#1961): a record of this tab's own mined acceptance receipt, scoped to chain, Diamond, wallet and version and bounded to 90 seconds, plus its clocks; never a figure read from an endpoint, and it only stops a lagging read re-prompting",
  'apps/app/src/contracts/usePermit2Signing.ts#permit2SessionDisabled': 'set when the wallet refuses Permit2 signing this session; holds no chain answer',
  'apps/app/src/data/networkFeeConfirm.ts#pending': "the network-fee confirmation dialog's queue; screen state only",
  'apps/app/src/data/networkFeeConfirm.ts#nextId': "the network-fee confirmation dialog's queue; screen state only",
  'apps/app/src/data/networkFeeConfirm.ts#listeners': "the network-fee confirmation dialog's queue; screen state only",
  'apps/app/src/data/pastGrace.ts#resumeEpoch': 'page focus and online state, to read again on resume; no chain answer',
  'apps/app/src/data/pastGrace.ts#wasOnline': 'page focus and online state, to read again on resume; no chain answer',
  'apps/app/src/data/pastGrace.ts#wasFocused': 'page focus and online state, to read again on resume; no chain answer',
  'apps/app/src/data/tokenSecurity.ts#GOPLUS_CHAINS': "the token check's networks, widened once at load from the build env; the check never runs in the copy",
  'apps/app/src/diagnostics/lastError.ts#memory': 'the last error shown, for the diagnostics copy button',
  'apps/app/src/i18n/reactiveCopy.ts#subProxyCache': 'translation proxy memos keyed by copy objects',
  'apps/app/src/i18n/reactiveCopy.ts#tmplFnCache': 'translation proxy memos keyed by copy objects',
  'apps/app/src/lib/eraseEpoch.ts#epoch': 'the data-rights erase counter and its listeners',
  'apps/app/src/lib/eraseEpoch.ts#listeners': 'the data-rights erase counter and its listeners',
  'apps/app/src/lib/erasureRun.ts#state': "the data-rights erase run's own progress",
  'apps/app/src/lib/erasureRun.ts#listeners': "the data-rights erase run's own progress",
  'apps/app/src/lib/erasureRun.ts#currentRun': "the data-rights erase run's own progress",
  'apps/app/src/lib/erasureRun.ts#peerFollowUp': "the data-rights erase run's own progress",
  'apps/app/src/lib/erasureRun.ts#reloadQuiet': "the data-rights erase run's own progress",
  'apps/app/src/lib/erasureRun.ts#keptExpiry': "the data-rights erase run's own progress",
  'apps/app/src/lib/idle.ts#lastActivityAt': 'the idle timer',
  'apps/app/src/lib/idle.ts#resumeListeners': 'the idle timer',
  'apps/app/src/lib/readProbe.ts#rpcSeq': 'request counters for the live-review probe',
  'apps/app/src/lib/readProbe.ts#indexerSeq': 'request counters for the live-review probe',
  'apps/app/src/lib/serviceRequest.ts#references': 'service request references attached to error objects',
  'apps/app/src/main.tsx#chunkReloadedThisSession': 'whether a stale code chunk already reloaded the page once',
  'packages/lib/src/d1Maintenance.ts#disclosed': "the Workers' disclosure of a missing database binding, never run by the app",
};

interface Finding {
  key: string;
  line: number;
  kind: string;
}

const COLLECTIONS = new Set(['Map', 'Set', 'WeakMap', 'WeakSet']);

/**
 * Names a file writes through after load: `x.a = …`, `x[i] = …`,
 * `x.push(…)`, `x.set(…)`, `delete x.a`. A collection or literal the module
 * only reads (a constant table) is not state.
 */
function writtenThrough(src: ts.SourceFile): Set<string> {
  const out = new Set<string>();
  const MUTATORS = new Set([
    // arrays
    'push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin',
    // Map, Set, WeakMap, WeakSet
    'set', 'add', 'delete', 'clear',
  ]);
  const root = (e: ts.Expression): string | null => {
    while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e.text : null;
  };
  const visit = (n: ts.Node) => {
    if (
      ts.isBinaryExpression(n) &&
      n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      (ts.isPropertyAccessExpression(n.left) || ts.isElementAccessExpression(n.left))
    ) {
      const r = root(n.left);
      if (r) out.add(r);
    }
    if (ts.isDeleteExpression(n)) {
      const r = root(n.expression);
      if (r) out.add(r);
    }
    if (
      (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
      (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken) &&
      (ts.isPropertyAccessExpression(n.operand) || ts.isElementAccessExpression(n.operand))
    ) {
      const r = root(n.operand);
      if (r) out.add(r);
    }
    if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && MUTATORS.has(n.expression.name.text)) {
      const r = root(n.expression.expression);
      if (r) out.add(r);
    }
    if (
      ts.isCallExpression(n) &&
      ts.isPropertyAccessExpression(n.expression) &&
      ts.isIdentifier(n.expression.expression) &&
      n.expression.expression.text === 'Object' &&
      n.expression.name.text === 'assign' &&
      n.arguments[0]
    ) {
      const r = root(n.arguments[0]);
      if (r) out.add(r);
    }
    ts.forEachChild(n, visit);
  };
  visit(src);
  return out;
}

/** The statements that run once, at load: the top level and the blocks of top-level `if`s and blocks. */
function loadStatements(src: ts.SourceFile): ts.Statement[] {
  const out: ts.Statement[] = [];
  const take = (st: ts.Statement) => {
    out.push(st);
    if (ts.isBlock(st)) st.statements.forEach(take);
    if (ts.isIfStatement(st)) {
      take(st.thenStatement);
      if (st.elseStatement) take(st.elseStatement);
    }
  };
  src.statements.forEach(take);
  return out;
}

export function scanState(src: ts.SourceFile, rel: string): Finding[] {
  const out: Finding[] = [];
  const written = writtenThrough(src);
  const at = (n: ts.Node) => src.getLineAndCharacterOfPosition(n.getStart(src)).line + 1;
  for (const st of loadStatements(src)) {
    if (!ts.isVariableStatement(st)) continue;
    const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
    for (const d of st.declarationList.declarations) {
      const names: string[] = [];
      const collect = (b: ts.BindingName) => {
        if (ts.isIdentifier(b)) names.push(b.text);
        else for (const e of b.elements) if (!ts.isOmittedExpression(e)) collect(e.name);
      };
      collect(d.name);
      let kind: string | null = null;
      if (!isConst) kind = 'let';
      else if (d.initializer) {
        let init: ts.Expression = d.initializer;
        while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init) || ts.isParenthesizedExpression(init))
          init = init.expression;
        if (
          ts.isNewExpression(init) &&
          ts.isIdentifier(init.expression) &&
          COLLECTIONS.has(init.expression.text) &&
          names.some((n) => written.has(n))
        ) {
          kind = init.expression.text;
        } else if (
          (ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init)) &&
          names.some((n) => written.has(n))
        ) {
          kind = 'written literal';
        }
      }
      if (kind) for (const n of names) out.push({ key: `${rel}#${n}`, line: at(d), kind });
    }
  }
  return out;
}

describe('#4431 one state rule (Security root rule B)', () => {
  const files = copyReachableFiles();
  const findings = files.flatMap((rel) => scanState(parse(repoPath(rel)), rel));

  it('holds no module-level mutable state outside generationScoped, except the listed non-chain state', () => {
    expect(findings.filter((f) => !NOT_CHAIN_STATE[f.key])).toEqual([]);
  });

  it('lists nothing that is no longer there', () => {
    const found = new Set(findings.map((f) => f.key));
    expect(Object.keys(NOT_CHAIN_STATE).filter((k) => !found.has(k))).toEqual([]);
  });

  it('the scan sees each kind of module-level state where one is written', () => {
    const probe = ts.createSourceFile(
      'probe.ts',
      [
        'let a = 0;',
        'const b = new Map();',
        'const ro = new Set([1]);',
        'const c: Record<string, number> = {};',
        'const d = [1];',
        'const e = { x: 1 };',
        'if (true) { var f = 1; }',
        'function g() { c.k = 1; d.push(2); b.set(1, 2); ro.has(1); let local = 1; return local; }',
        'export const h = generationScoped(() => new Map());',
      ].join('\n'),
      ts.ScriptTarget.Latest,
      true,
    );
    expect(scanState(probe, 'p').map((f) => `${f.key}:${f.kind}`)).toEqual([
      'p#a:let',
      'p#b:Map',
      'p#c:written literal',
      'p#d:written literal',
      'p#f:let',
    ]);
  });
});

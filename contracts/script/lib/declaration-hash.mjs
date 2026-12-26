/**
 * declaration-hash.mjs — what a contract declaration MEANS, as one hash
 * (#4007, ReviewCoveragePassDesign §2.1), and the resolved syntax tree it is
 * read from.
 *
 * The hash covers the declaration's own code (comments and spacing removed)
 * and the hash of every declaration its unqualified names resolve to, in the
 * order the names appear. The compiler resolves every name; nothing is found
 * by reading text.
 *
 * What a name folds in:
 *   - an unqualified name: the modifier, function, state variable, constant,
 *     type, event or error it resolves to;
 *   - `super.f` and `this.f`: the function they reach in the contract that
 *     carries the code, because neither says which contract that is;
 *   - a function attached by a `using` binding (`x.f()`), and an operator a
 *     binding defines: the function it resolves to;
 *   - a contract, interface or library used as a type, a base or a
 *     constructor: its header (name, kind and bases), never its body. A base
 *     named with constructor arguments also folds in that constructor.
 * A name written with its library or contract in front (`LibX.f`) folds in
 * nothing: the text already says which declaration it is, and that one has a
 * hash of its own. Where an import renamed the library (`T.f`), the text does
 * not say it, so the library's header is folded in. What such names say is
 * answered apart, by `relied(node)`: the second round reads a caller again when
 * the function or constant it calls by a full name was edited (#5016).
 *
 * Code the pass leaves out (an interface, code under src/vendor/ or lib/) has
 * no review of its own, so an edit there would reach nobody. Its hash is
 * therefore folded in wherever it is used, the qualified name (`LibX.f`), the
 * member (`x.f()`, a struct's field) and the whole contract named as a type or
 * a base included: a left-out contract counts with everything it declares.
 *
 * A contract's own code is resolved AS THE COMPILER RESOLVES IT IN EACH
 * CONTRACT THAT CARRIES IT: a virtual function, a virtual modifier and `super`
 * follow that contract's inheritance order. So one inherited function has one
 * hash per contract whose override differs, and one hash where none does.
 *
 * Declarations that reach each other in a circle are hashed as one group: a
 * member's hash covers the whole group's code and the member's own.
 *
 * The tree comes from solc with only the syntax tree asked for: names are
 * resolved, no code is generated. That needs no build, so any commit's tree
 * can be read (about half a minute each, {@link resolvedUnits}).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mostDerived, walk } from '../refactor-reports.mjs';

const BIG = 4 * 1024 * 1024 * 1024;

// ─── Normalized text ─────────────────────────────────────────────────────

/**
 * The code of `text` with comments removed and spacing reduced to what keeps
 * two tokens apart: whitespace is dropped, except one space where both
 * neighbours are word characters (`uint256 a`, `return x`) or both are
 * operator characters (`a - --b` against `a-- - b`, which would otherwise
 * read the same). String literals are kept exactly, so a changed message is
 * a changed declaration.
 */
export function normalize(text) {
  let out = '';
  let pendingSpace = false;
  const isWord = (c) => /[A-Za-z0-9_$]/.test(c);
  const isOp = (c) => /[-+*/%<>=!&|^~?:.]/.test(c);
  const push = (s) => {
    const prev = out[out.length - 1];
    if (pendingSpace && out.length && ((isWord(prev) && isWord(s[0])) || (isOp(prev) && isOp(s[0])))) out += ' ';
    pendingSpace = false;
    out += s;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      pendingSpace = true;
    } else if (c === '/' && n === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      pendingSpace = true;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== c) j += text[j] === '\\' ? 2 : 1;
      push(text.slice(i, j + 1));
      i = j + 1;
    } else if (/\s/.test(c)) {
      pendingSpace = true;
      i++;
    } else {
      push(c);
      i++;
    }
  }
  return out;
}

const sha = (text) => createHash('sha256').update(text).digest('hex');
export const hashOf = sha;

// ─── The hash ────────────────────────────────────────────────────────────

/** The declarations that have a hash of their own: a contract's members and what a file declares outside one. */
export const KINDS = new Set([
  'FunctionDefinition',
  'ModifierDefinition',
  'VariableDeclaration',
  'StructDefinition',
  'EnumDefinition',
  'EventDefinition',
  'ErrorDefinition',
  'UsingForDirective',
  'UserDefinedValueTypeDefinition',
]);

const spanOf = (n) => {
  const [s, l] = n.src.split(':').map(Number);
  return [s, s + l];
};

/** The bytes a node's own entry covers: a contract's is its header, up to the opening brace. */
export function ownSpan(node, bytes) {
  const [s, e] = spanOf(node);
  if (node.nodeType !== 'ContractDefinition') return [s, e];
  const brace = bytes.indexOf('{', s);
  return [s, brace >= 0 && brace < e ? brace : e];
}

/**
 * Hashes for every declaration of `units` (one solc run's resolved trees).
 * `read(path)` returns a file's bytes. Returns `of(node)`:
 * `[{ hash, contracts }]`, one entry per distinct hash, each naming the
 * contracts under src/ that carry the declaration with that meaning (a file's
 * own declaration names the file). `leftOut({ path, contractKind })` says
 * whether the pass leaves out a declaration of src/, given the kind of the
 * contract it is or sits in; code outside src/ always is.
 * `of.relied(node)` is one hash of the text of every function, modifier and
 * constant the declaration names with its library or contract in front, or null
 * when there is none.
 */
export function declarationHashes(units, read, leftOut) {
  const decl = new Map(); // node id → { node, owner, path }
  const partOf = new Map(); // a struct's field or an enum's value → its declaration
  for (const u of units) {
    for (const n of u.nodes ?? []) {
      if (n.nodeType === 'ContractDefinition') {
        decl.set(n.id, { node: n, owner: null, path: u.absolutePath });
        for (const m of n.nodes ?? []) if (KINDS.has(m.nodeType)) decl.set(m.id, { node: m, owner: n, path: u.absolutePath });
      } else if (KINDS.has(n.nodeType)) decl.set(n.id, { node: n, owner: null, path: u.absolutePath });
      else if (n.nodeType === 'ImportDirective' && n.unitAlias && u.absolutePath.startsWith('src/')) {
        throw new Error(`${u.absolutePath} imports a file under a name (${n.unitAlias}): name what it uses instead, so each name says what it is`);
      }
    }
  }
  for (const [id, { node }] of decl) {
    if (node.nodeType === 'StructDefinition' || node.nodeType === 'EnumDefinition') for (const m of node.members) partOf.set(m.id, id);
  }
  const isLeftOut = (id) => {
    const d = decl.get(id);
    return Boolean(d) && (!d.path.startsWith('src/') || Boolean(leftOut({ path: d.path, contractKind: (d.owner ?? d.node).contractKind })));
  };
  const ctx = { byId: new Map([...decl].map(([id, d]) => [id, d.node])) };
  const lineageOf = (cid) => (cid === null ? undefined : ctx.byId.get(cid)?.linearizedBaseContracts);

  const files = new Map();
  const bytesOf = (path) => {
    if (!files.has(path)) files.set(path, read(path));
    return files.get(path);
  };
  const texts = new Map();
  const textHash = (id) => {
    if (!texts.has(id)) {
      const { node, path } = decl.get(id);
      const bytes = bytesOf(path);
      texts.set(id, sha(normalize(bytes.subarray(...ownSpan(node, bytes)).toString('utf8'))));
    }
    return texts.get(id);
  };

  /** The names in one declaration that fold something in, in source order: `{ at, id, how }`. */
  const names = new Map();
  const reliedOn = new Map(); // id → the ids it names in full, types and events left out
  const RELIED = new Set(['FunctionDefinition', 'ModifierDefinition', 'VariableDeclaration']);
  const namesIn = (id) => {
    if (names.has(id)) return names.get(id);
    const { node } = decl.get(id);
    const out = [];
    const relied = new Set();
    const rely = (target) => {
      if (RELIED.has(decl.get(target)?.node.nodeType)) relied.add(target);
    };
    const add = (n, target, how = 'name') => {
      if (decl.has(target)) out.push({ at: Number(n.src.split(':')[0]), id: target, how });
    };
    const isContract = (e) => ctx.byId.get(e?.referencedDeclaration)?.nodeType === 'ContractDefinition';
    // `Q.x`: nothing, unless Q is a name an import gave the contract, or x is
    // code the pass leaves out.
    const qualified = (n, written, contract, target) => {
      if (contract && written !== contract.name) add(n, contract.id);
      if (isLeftOut(target)) add(n, target, 'exact');
    };
    const visit = (n) => {
      switch (n.nodeType) {
        case 'StructuredDocumentation':
          return false;
        case 'Identifier':
          add(n, n.referencedDeclaration);
          return undefined;
        case 'IdentifierPath':
          if (n.name.includes('.')) {
            rely(n.referencedDeclaration);
            qualified(n, n.name.split('.')[0], decl.get(n.referencedDeclaration)?.owner, n.referencedDeclaration);
          } else add(n, n.referencedDeclaration);
          return undefined;
        case 'MemberAccess': {
          const e = n.expression;
          if (e?.nodeType === 'Identifier' && (e.name === 'super' || e.name === 'this')) {
            add(n, n.referencedDeclaration, e.name);
            return false;
          }
          if (isContract(e) && (e.nodeType === 'Identifier' || e.nodeType === 'MemberAccess')) {
            rely(n.referencedDeclaration);
            qualified(e, e.name ?? e.memberName, ctx.byId.get(e.referencedDeclaration), n.referencedDeclaration);
            return false;
          }
          // `x.f()` where f is not a member of x's type but bound to it.
          const t = decl.get(n.referencedDeclaration);
          const whole = partOf.get(n.referencedDeclaration) ?? n.referencedDeclaration;
          if (t?.node.nodeType === 'FunctionDefinition' && (t.owner === null || t.owner.contractKind === 'library')) add(n, n.referencedDeclaration);
          else if (isLeftOut(whole)) add(n, whole, 'alone');
          return undefined;
        }
        case 'BinaryOperation':
        case 'UnaryOperation':
          if (n.function !== undefined) add(n, n.function);
          return undefined;
        case 'InlineAssembly':
          for (const r of n.externalReferences ?? []) add(r, r.declaration);
          return undefined;
        case 'ModifierInvocation': {
          const base = decl.get(n.modifierName?.referencedDeclaration)?.node;
          if (base?.nodeType === 'ContractDefinition') constructorOf(n, base);
          return undefined;
        }
        case 'InheritanceSpecifier': {
          const base = decl.get(n.baseName?.referencedDeclaration)?.node;
          if (n.arguments && base) constructorOf(n, base);
          return undefined;
        }
        default:
          return undefined;
      }
    };
    const constructorOf = (n, base) => {
      const c = (base.nodes ?? []).find((m) => m.nodeType === 'FunctionDefinition' && m.kind === 'constructor');
      if (c) add(n, c.id);
    };
    if (node.nodeType === 'ContractDefinition') {
      walk([node.baseContracts, node.storageLayout], visit);
      if (isLeftOut(id)) for (const m of node.nodes) add(m, m.id, 'alone');
    }
    else walk(node, visit);
    out.sort((a, b) => a.at - b.at || a.id - b.id);
    names.set(id, out);
    reliedOn.set(id, relied);
    return out;
  };

  /**
   * Where a name leads, for code of `fromOwner` carried by contract `cid`: a
   * declaration and the contract that carries it. A base's constructor is no
   * exception: Solidity runs the most derived override from there too.
   */
  const lead = ({ id, how }, fromOwner, cid) => {
    const lineage = lineageOf(cid);
    let { node, owner } = decl.get(id);
    // Code of a left-out contract taken by itself, not as `cid` carries it.
    if (how === 'alone') return { id, cid: owner?.id ?? null };
    if (how === 'this') {
      // An external call goes by selector, so what answers it is the most
      // derived function with a body or public variable (its getter) that has
      // one. An interface's function is overridden without being marked virtual.
      const answers = (lineage ?? []).flatMap((b) => ctx.byId.get(b)?.nodes ?? []).find((n) => n.functionSelector === node.functionSelector && (n.body || n.nodeType === 'VariableDeclaration'));
      node = answers ?? node;
      owner = decl.get(node.id).owner;
    } else if (how !== 'exact' && owner && lineage?.includes(owner.id) && (node.nodeType === 'FunctionDefinition' || node.nodeType === 'ModifierDefinition')) {
      const from = how === 'super' ? lineage.slice(lineage.indexOf(fromOwner.id) + 1) : lineage;
      // `super` skips the caller's own contract whether or not the base marks
      // the function virtual again further down the line.
      node = mostDerived(how === 'super' ? { ...node, virtual: true } : node, from, ctx);
      owner = decl.get(node.id).owner;
    }
    const carried = owner && lineage?.includes(owner.id) ? cid : (owner?.id ?? null);
    return { id: node.id, cid: carried };
  };

  // One node per (declaration, carrying contract); Tarjan's groups come out
  // with everything they lead to already hashed.
  const done = new Map();
  const open = new Map();
  const stack = [];
  const keyOf = (id, cid) => `${id}@${cid}`;
  const close = (group) => {
    const inside = new Set(group.map((g) => g.key));
    const local = (g) => sha([textHash(g.id), ...g.leads.map((l) => (inside.has(l.key) ? `circle:${textHash(l.id)}` : done.get(l.key)))].join('\n'));
    const circle = group.length > 1 || group[0].leads.some((l) => l.key === group[0].key);
    const locals = group.map(local);
    const whole = circle ? sha([...new Set(locals)].sort().join('\n')) : null;
    group.forEach((g, i) => done.set(g.key, circle ? sha(`${whole}\n${locals[i]}`) : locals[i]));
  };
  const hashAt = (id, cid) => {
    const key = keyOf(id, cid);
    if (done.has(key)) return done.get(key);
    const v = { key, id, cid, index: open.size, low: open.size, leads: [] };
    open.set(key, v);
    stack.push(v);
    const { owner } = decl.get(id);
    v.leads = namesIn(id).map((n) => {
      const l = lead(n, owner, cid);
      return { ...l, key: keyOf(l.id, l.cid) };
    });
    for (const l of v.leads) {
      if (done.has(l.key)) continue;
      if (!open.has(l.key)) hashAt(l.id, l.cid);
      const w = open.get(l.key);
      if (w && !done.has(l.key)) v.low = Math.min(v.low, w.low);
    }
    if (v.low === v.index) {
      const group = stack.splice(stack.indexOf(v));
      close(group);
    }
    return done.get(key);
  };

  // The contracts under src/ that carry each contract's code: every one that
  // can be deployed, or the contract itself when none can.
  const carriers = new Map();
  for (const { node, path } of decl.values()) {
    if (node.nodeType !== 'ContractDefinition' || !path.startsWith('src/') || node.contractKind !== 'contract' || node.abstract) continue;
    for (const b of node.linearizedBaseContracts) {
      if (!carriers.has(b)) carriers.set(b, []);
      carriers.get(b).push(node);
    }
  }
  const of = (node) => {
    const { owner, path } = decl.get(node.id);
    if (!owner) return [{ hash: hashAt(node.id, null), contracts: [node.nodeType === 'ContractDefinition' ? node.name : path] }];
    const list = owner.contractKind === 'contract' ? (carriers.get(owner.id) ?? [owner]) : [owner];
    const byHash = new Map();
    for (const c of list) {
      const h = hashAt(node.id, c.id);
      if (!byHash.has(h)) byHash.set(h, []);
      byHash.get(h).push(c.name);
    }
    return [...byHash].map(([hash, contracts]) => ({ hash, contracts: contracts.sort() })).sort((a, b) => (a.contracts[0] < b.contracts[0] ? -1 : 1));
  };
  of.relied = (node) => {
    namesIn(node.id);
    // In the order the declaration names them, so each text stays with its name:
    // two library functions that swap bodies change what the caller does.
    const ids = [...reliedOn.get(node.id)];
    return ids.length ? sha(ids.map(textHash).join('\n')) : null;
  };
  return of;
}

// ─── The resolved tree ───────────────────────────────────────────────────

/** Import prefixes Foundry finds by itself, which remappings.txt therefore does not state. */
const FOUND_BY_FOUNDRY = ['openzeppelin-contracts/=lib/openzeppelin-contracts-upgradeable/lib/openzeppelin-contracts/'];

/** Every .sol path under `root`/src, relative to `root`. */
export function srcFiles(root) {
  const out = [];
  const visit = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) visit(p);
      else if (name.endsWith('.sol')) out.push(relative(root, p).split(sep).join('/'));
    }
  };
  visit(join(root, 'src'));
  return out.sort();
}

/**
 * The syntax trees, names resolved, of every file `root`/src needs, from one
 * solc run. solc finds the imports itself, under `root`. Throws when any does
 * not resolve: a partial tree is never hashed.
 */
export function resolvedUnits(root, solc) {
  const input = {
    language: 'Solidity',
    sources: Object.fromEntries(srcFiles(root).map((p) => [p, { urls: [p] }])),
    settings: {
      evmVersion: 'prague',
      remappings: [...readFileSync(join(root, 'remappings.txt'), 'utf8').split('\n').filter(Boolean), ...FOUND_BY_FOUNDRY],
      outputSelection: { '*': { '': ['ast'] } },
    },
  };
  const r = spawnSync(solc, ['--standard-json', '--base-path', root, '--allow-paths', root], { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: BIG });
  if (!r.stdout) throw new Error(`solc failed: ${(r.stderr || r.error?.message || '').trim()}`);
  const out = JSON.parse(r.stdout);
  const errors = (out.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.slice(0, 5).map((e) => e.formattedMessage ?? e.message).join('\n'));
  return Object.values(out.sources).map((s) => s.ast);
}

/** What the hashes of a commit are read from: two commits with the same answer have the same hashes. */
const SOURCE_PATHS = ['src', 'lib', 'remappings.txt'];

const git = (cwd, args, opts = {}) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: BIG, ...opts });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim().split('\n')[0]}`);
  return r.stdout.trim();
};

/** Make sure `commit` is in the repository at `cwd`: a shallow checkout (CI's) fetches that one commit. */
function ensureCommit(cwd, commit) {
  if (spawnSync('git', ['cat-file', '-e', `${commit}^{commit}`], { cwd }).status === 0) return;
  const f = spawnSync('git', ['fetch', '--quiet', '--no-tags', '--depth=1', 'origin', commit], { cwd, encoding: 'utf8' });
  if (f.status !== 0) throw new Error(`commit ${commit} is not in this checkout and could not be fetched (${(f.stderr || '').trim().split('\n')[0]})`);
}

/** The git object ids of everything a commit's hashes are read from. */
export function sourceIdAt(contractsDir, commit) {
  ensureCommit(contractsDir, commit);
  return git(contractsDir, ['ls-tree', commit, '--', ...SOURCE_PATHS]);
}

/**
 * `use(root)` on a temporary copy of contracts/ as `commit` has it: its
 * sources, its libraries (each linked one at the commit it is pinned to) and
 * its remappings. Nothing in the working tree is read.
 */
export function atCommit(contractsDir, commit, use) {
  ensureCommit(contractsDir, commit);
  const top = git(contractsDir, ['rev-parse', '--show-toplevel']);
  const dir = mkdtempSync(join(tmpdir(), 'declaration-hash-'));
  const checkout = (repo, tree, to, index) => {
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, index) };
    git(repo, ['read-tree', tree], { env });
    git(repo, ['checkout-index', '--all', '--force', `--prefix=${to}/`], { env });
  };
  try {
    const root = join(dir, 'contracts');
    const env = { ...process.env, GIT_INDEX_FILE: join(dir, 'index') };
    git(top, ['read-tree', commit], { env });
    git(top, ['checkout-index', '--force', '-z', '--stdin', `--prefix=${dir}/`], {
      env,
      input: git(top, ['ls-files', '-z', '--', ...SOURCE_PATHS.map((p) => `contracts/${p}`)], { env }),
    });
    const linked = git(top, ['ls-tree', '-r', commit, '--', 'contracts/lib']).split('\n').filter((l) => l.startsWith('160000 '));
    linked.forEach((l, i) => {
      const [meta, path] = l.split('\t');
      const sub = resolve(top, path);
      const at = meta.split(' ')[2];
      if (!existsSync(join(sub, '.git'))) throw new Error(`${path} is not checked out: run git submodule update --init ${path}`);
      ensureCommit(sub, at);
      mkdirSync(join(dir, path), { recursive: true });
      checkout(sub, at, join(dir, path), `index-${i}`);
    });
    return use(root);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

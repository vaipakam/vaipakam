#!/usr/bin/env node
/**
 * review-coverage.mjs — the review coverage record (#3936,
 * ReviewCoveragePassDesign §2, §4).
 *
 * A piece of contract code is COVERED when its present text carries five
 * marks: a first and a second security read and the outside reviewer's
 * converged normal pass, each inside a review no larger than the size limit,
 * the specification mark (design §3.5) and the cross review (§3.6). Coverage is recorded per DECLARATION: each
 * function, modifier, state variable, struct, enum, event, error, `using`
 * directive and contract header under contracts/src, identified by a hash of
 * what it means: its code with comments and spacing removed, and the hash of
 * everything its unqualified names resolve to (lib/declaration-hash.mjs states
 * the rule). So:
 *   - moved code keeps its hash while what it names moved with it unchanged;
 *   - any edit changes the hash of the edited code and of everything that
 *     names it, so changed code loses coverage by itself;
 *   - a comment-only change keeps coverage;
 *   - inherited code that means something else in another contract has a hash,
 *     and owes a review, for each meaning.
 *
 * A struct longer than the size limit is reviewed in parts, cut at its fields
 * (design §3.2). A part's marks name the whole struct's hash, so an edit to one
 * field takes the marks from every part.
 *
 * The declarations come from solc's resolved syntax tree, never from reading
 * text. That tree needs no build, so it can be read for any commit's files
 * (the entry check does).
 *
 * Records, beside the contracts in contracts/review-coverage/:
 *   ledger.json    each hash with its marks: `firstRead`, `secondRead`, `reviewer`,
 *                  `specification` and `crossReview`, each an opaque review
 *                  number, the contract each was made in, and the commit the
 *                  hash was taken at. A struct's part also names the struct's
 *                  hash (`of`) and its fields (`fields`, first and last,
 *                  counted from 1). No finding and no description, ever
 *                  (design §4).
 *   accepted.json  declarations the owner accepted as uncovered, each with a
 *                  reason and a link to the owner's own words (design §8.5).
 *   exclusions     not a file: the excluded paths are {EXCLUDED} below, each
 *                  with its reason, and the report prints them.
 *
 * What the ledger does NOT say (printed first by every report): every piece
 * of code was reviewed, not every combination. A function unchanged since its
 * review may now be called from a new place (design §2.2).
 *
 * CLI:
 *   node contracts/script/review-coverage.mjs report [--json <path>] [--solc <path>]
 *   node contracts/script/review-coverage.mjs check  [--solc <path>]
 *   node contracts/script/review-coverage.mjs hashes [--file <src path>] [--solc <path>]
 *
 * `report --json <path>` writes the shape the launch check reads (#3937):
 *   { commit, countedHash, covered, total, declarations, declarationsCovered,
 *     uncovered: [{ declaration, marks, ownerAcceptance }], ... }
 * where `covered` (code with all five marks) and `total` are amounts of
 * declaration CODE (bytes of normalized text), so the share is code covered
 * over all code (design §10.6). Extra fields (per-mark shares, counts,
 * exclusions) may be added; those named keep their meaning. `commit` and
 * `countedHash` say which code was counted (lib/coverage-identity.mjs): a
 * report is evidence for that commit and no other, so none is written while
 * the sources, the libraries, the remappings or the records differ from it.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { findSolc } from './check-signer-seam.mjs';
import { atCommit, declarationHashes, hashOf, KINDS, normalize, ownSpan, resolvedUnits, sourceIdAt } from './lib/declaration-hash.mjs';
import { commitId, countedOnDisk, uncommitted } from './lib/coverage-identity.mjs';
import { isAccepted, MARKS, THREAD_FIELDS } from './lib/review-marks.mjs';
import { mostDerived, routedCallAt } from './refactor-reports.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
export const CONTRACTS_DIR = join(HERE, '..');
export const RECORD_DIR = join(CONTRACTS_DIR, 'review-coverage');
export const LEDGER_FILE = join(RECORD_DIR, 'ledger.json');
export const ACCEPTED_FILE = join(RECORD_DIR, 'accepted.json');
export const ORDER_FILE = join(RECORD_DIR, 'order.json');

/** Paths under contracts/ left out of the pass, each with its reason (design §6). */
export const EXCLUDED = [
  { prefix: 'src/vendor/', reason: 'code taken from upstream at a pinned commit; checked against upstream, not by review' },
  { prefix: 'src/storage-layout/', reason: 'storage-layout probes; never deployed' },
  { prefix: 'src/interfaces/', reason: "interfaces: an interface's declarations are covered with the code that implements them" },
];

export const LIMIT_LINE =
  'Coverage says every piece of code passed review, not every combination: a declaration unchanged since its review may now be called from a new place (ReviewCoveragePassDesign §2.2).';

export { hashOf, normalize };

// ─── Declarations ────────────────────────────────────────────────────────

const typeText = (t) => {
  if (!t) return '?';
  switch (t.nodeType) {
    case 'ElementaryTypeName':
      return t.name;
    case 'UserDefinedTypeName':
      return t.pathNode?.name ?? t.name ?? '?';
    case 'ArrayTypeName':
      return `${typeText(t.baseType)}[${t.length ? t.length.value ?? t.length.name ?? '?' : ''}]`;
    case 'Mapping':
      return `mapping(${typeText(t.keyType)}=>${typeText(t.valueType)})`;
    case 'FunctionTypeName':
      return 'function';
    default:
      return t.nodeType;
  }
};
const params = (list) => (list?.parameters ?? []).map((p) => typeText(p.typeName)).join(',');

/** The name a declaration is shown under. Not part of its identity. */
function labelOf(node, contract) {
  const c = contract ? `${contract.name}.` : '';
  switch (node.nodeType) {
    case 'ContractDefinition':
      return `${node.name} (header)`;
    case 'FunctionDefinition': {
      const name = node.kind === 'function' || node.kind === 'freeFunction' ? node.name : node.kind;
      return `${c}${name}(${params(node.parameters)})`;
    }
    case 'ModifierDefinition':
      return `${c}modifier ${node.name}(${params(node.parameters)})`;
    case 'EventDefinition':
      return `${c}event ${node.name}(${params(node.parameters)})`;
    case 'ErrorDefinition':
      return `${c}error ${node.name}(${params(node.parameters)})`;
    case 'UsingForDirective':
      return `${c}using ${node.libraryName?.name ?? 'functions'} for ${node.typeName ? typeText(node.typeName) : '*'}`;
    default:
      return `${c}${node.name}`;
  }
}

/** Line numbers of a file's byte offsets, from one pass over its newlines. */
function lineCounter(bytes) {
  const breaks = [];
  for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) breaks.push(i);
  return (offset) => {
    let lo = 0;
    let hi = breaks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid] < offset) lo = mid + 1;
      else hi = mid;
    }
    return lo + 1;
  };
}

/**
 * Where a struct can be cut: one row per field, `{ name, start, end, lineStart,
 * lineEnd, size }`, together covering the whole struct. A row runs from the end
 * of the field before it (so a field keeps the comment above it) to the end of
 * its own line; the first also holds the opening and the last the closing brace.
 */
function fieldRows(node, bytes, line) {
  const [from, to] = ownSpan(node, bytes);
  const members = node.members ?? [];
  const rows = [];
  let at = from;
  members.forEach((m, i) => {
    let end = to;
    if (i + 1 < members.length) {
      const next = Number(members[i + 1].src.split(':')[0]);
      end = bytes.indexOf(';', ownSpan(m, bytes)[1]) + 1;
      const newline = bytes.indexOf(10, end);
      // A comment after the field, on its line, is the field's own.
      if (newline >= 0 && newline < next) end = newline + 1;
    }
    rows.push({ name: m.name, start: at, end, lineStart: line(at), lineEnd: line(end - 1), size: normalize(bytes.subarray(at, end).toString('utf8')).length });
    at = end;
  });
  return rows;
}

/**
 * Every declaration of one source unit: `{ path, label, kind, size, start, end,
 * lineStart, lineEnd, lines, leadLines, tailLines }`, where `size` is the
 * length of the normalized code and `start`/`end` are byte offsets. `lines` is
 * what the size limit counts ({@link countLines}). A contract's header is its text up
 * to the opening brace (name, kind, inheritance); its members are their own
 * entries. A struct also carries its `fields` ({@link fieldRows}).
 *
 * With `hashesFor` ({@link declarationHashes}, which needs a resolved tree)
 * each also carries `hashes`, `[{ hash, contracts }]`: one per meaning, with
 * the contracts it has that meaning in. `hash` stands for the declaration as a
 * whole: its one hash, or a hash of them all. `relied` is the hash of the text
 * of what it calls by a full name; the ledger does not use it, the second round
 * does.
 */
export function declarationsOf(path, ast, bytes, hashesFor) {
  const out = [];
  const line = lineCounter(bytes);
  const take = (node, contract) => {
    const [start, end] = ownSpan(node, bytes);
    const d = {
      path,
      label: labelOf(node, contract),
      kind: node.nodeType,
      size: normalize(bytes.subarray(start, end).toString('utf8')).length,
      start,
      end,
      lineStart: line(start),
      lineEnd: line(end),
      contract: contract?.name ?? null,
      contractKind: contract?.contractKind ?? (node.nodeType === 'ContractDefinition' ? node.contractKind : null),
    };
    if (node.nodeType === 'StructDefinition') d.fields = fieldRows(node, bytes, line);
    if (hashesFor) {
      d.hashes = hashesFor(node);
      d.relied = hashesFor.relied(node);
      d.hash = d.hashes.length === 1 ? d.hashes[0].hash : hashOf(d.hashes.map((h) => h.hash).sort().join('\n'));
    }
    out.push(d);
  };
  for (const n of ast.nodes ?? []) {
    if (n.nodeType === 'ContractDefinition') {
      take(n, null);
      for (const m of n.nodes ?? []) if (KINDS.has(m.nodeType)) take(m, n);
    } else if (KINDS.has(n.nodeType)) take(n, null);
  }
  countLines(out, bytes.length ? line(bytes.length - 1) : 0);
  return out;
}

/**
 * Give each declaration of one file its share of the file's lines as they
 * stand, comments and blank lines included (design §3.2): the lines from the
 * end of the declaration before it to its own end, so the file's head (licence,
 * imports) goes with its first declaration, and what follows the last goes with
 * the last. The shares of a file add up to the file's length, so a file is one
 * unit exactly when it fits the limit, and no line counts twice.
 */
function countLines(list, total) {
  let before = 0;
  for (const d of list) {
    d.leadLines = Math.max(0, d.lineStart - before - 1);
    d.lines = Math.max(0, d.lineEnd - before);
    d.tailLines = 0;
    before = Math.max(before, d.lineEnd);
  }
  const last = list.at(-1);
  if (!last) return;
  last.tailLines = total - before;
  last.lines += last.tailLines;
}

/** The lines a list of declarations holds: text listed twice, once for each meaning, counts once. */
export const linesIn = (list) => [...new Map(list.map((d) => [`${d.path}:${d.start}`, d.lines])).values()].reduce((a, n) => a + n, 0);

// ─── Pieces: what one review marks ───────────────────────────────────────

/** The hash of fields `first` to `last` (from 1) of the struct whose hash is `whole`. The whole hash fixes the text. */
export const partHash = (whole, first, last) => hashOf(`part of ${whole}\nfields ${first}-${last}`);

/**
 * A declaration as what a review can hold at `limit` lines: itself, or, for a
 * struct over the limit, runs of its fields, each as long as the limit allows.
 * The comment above the struct counts with its first part.
 * Each part names the whole's hash in `of` and its fields in `range`.
 */
export function partsOf(d, limit) {
  if (!d.fields?.length || d.lines <= limit) return [d];
  // Each run counts from the end of the run before it, so no line counts twice.
  const linesOf = (first, last) =>
    d.fields[last].lineEnd - (first ? d.fields[first - 1].lineEnd : d.lineStart - 1 - (d.leadLines ?? 0)) + (last === d.fields.length - 1 ? d.tailLines ?? 0 : 0);
  const runs = [];
  for (let i = 0; i < d.fields.length; i++) {
    const f = d.fields[i];
    const run = runs.at(-1);
    if (run && linesOf(run.first, i) <= limit) run.last = i;
    else runs.push({ first: i, last: i });
  }
  return runs.map(({ first, last }) => {
    const rows = d.fields.slice(first, last + 1);
    const lineStart = rows[0].lineStart;
    const lineEnd = rows.at(-1).lineEnd;
    return {
      ...d,
      label: `${d.label} [${first === last ? `field ${first + 1}` : `fields ${first + 1}-${last + 1}`} of ${d.fields.length}: ${first === last ? rows[0].name : `${rows[0].name} to ${rows.at(-1).name}`}]`,
      whole: `${d.path}:${d.label}`,
      of: d.hash,
      range: [first + 1, last + 1],
      hash: d.hash && partHash(d.hash, first + 1, last + 1),
      size: rows.reduce((a, r) => a + r.size, 0),
      start: rows[0].start,
      end: rows.at(-1).end,
      lineStart,
      lineEnd,
      lines: linesOf(first, last),
    };
  });
}

/**
 * Everything that owes its own marks: each meaning of a declaration (one, or
 * one for each contract it means something else in), in parts where it is
 * longer than the limit.
 */
export const piecesOf = (d, limit) => d.hashes.flatMap(({ hash, contracts }) => partsOf({ ...d, hash, contracts }, limit));

/** The size limit the ledger has in force. */
export const limitOf = (ledger) => ledger?.sizeLimit?.lines ?? DEFAULT_LIMIT;

/**
 * Which marks a piece carries. Its own entry gives them; a struct's field also
 * takes a mark from any part it was reviewed in, whatever the size limit was
 * then, as long as that part was cut from the struct's present text. So the
 * marks outlive a change of the limit and never an edit. The cross review is
 * the closing read of the whole struct by one reader (design §3.2), so it is
 * taken from the struct's own entry only, never put together from parts.
 */
export function marksReader(entries = {}) {
  const parts = new Map(); // whole hash → [{ first, last, e }]
  for (const e of Object.values(entries)) {
    if (!e.of || !Array.isArray(e.fields)) continue;
    if (!parts.has(e.of)) parts.set(e.of, []);
    parts.get(e.of).push({ first: e.fields[0], last: e.fields[1], e });
  }
  return (piece) => {
    const whole = piece.of ?? piece.hash;
    const [first, last] = piece.range ?? [1, piece.fields?.length ?? 0];
    const inParts = (m) => {
      if (m === 'crossReview') return false;
      const reviewed = (parts.get(whole) ?? []).filter((p) => p.e[m]);
      if (!reviewed.length || last < first) return false;
      for (let i = first; i <= last; i++) if (!reviewed.some((p) => p.first <= i && i <= p.last)) return false;
      return true;
    };
    return Object.fromEntries(MARKS.map((m) => [m, Boolean((!(piece.of && m === 'crossReview') && entries[piece.hash]?.[m]) || entries[whole]?.[m] || inParts(m))]));
  };
}

/** Parse `{ path: contentBuffer }` with solc's parser; returns Map(path → ast). Names are not resolved, so it gives spans, never hashes. */
export function parseSources(sources, solc) {
  const input = {
    language: 'Solidity',
    sources: Object.fromEntries(Object.entries(sources).map(([p, b]) => [p, { content: b.toString('utf8') }])),
    settings: { stopAfter: 'parsing', outputSelection: { '*': { '': ['ast'] } } },
  };
  const r = spawnSync(solc, ['--standard-json'], { input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (r.status !== 0 && !r.stdout) throw new Error(`solc failed: ${r.stderr}`);
  const out = JSON.parse(r.stdout);
  const errors = (out.errors ?? []).filter((e) => e.severity === 'error');
  if (errors.length) throw new Error(errors.map((e) => e.formattedMessage ?? e.message).join('\n'));
  const asts = new Map();
  for (const [p, v] of Object.entries(out.sources ?? {})) asts.set(p, v.ast);
  return asts;
}

export const INTERFACE_REASON = "an interface's declarations are covered with the code that implements them";

/** Why a declaration is left out of the pass, or undefined. */
export function excludedReason(d) {
  return EXCLUDED.find((x) => d.path.startsWith(x.prefix))?.reason ?? (d.contractKind === 'interface' ? INTERFACE_REASON : undefined);
}

/**
 * Every declaration under contracts/src, with its hashes, from one resolved
 * tree. `units` are its files, libraries included; `read(path)` returns a
 * file's bytes.
 */
export function unitDeclarations(units, read) {
  const hashesFor = declarationHashes(units, read, excludedReason);
  return units
    .filter((u) => u.absolutePath?.startsWith('src/'))
    .sort((a, b) => (a.absolutePath < b.absolutePath ? -1 : 1))
    .flatMap((u) => declarationsOf(u.absolutePath, u, read(u.absolutePath), hashesFor));
}

/** The declarations of the contracts/ tree at `root`. */
export const treeDeclarations = (root, solc) => unitDeclarations(resolvedUnits(root, solc), (p) => readFileSync(join(root, p)));

/** The declarations of contracts/src as `commit` has it. The working tree is not read. */
export const declarationsAtCommit = (commit, solc) => atCommit(CONTRACTS_DIR, commit, (root) => treeDeclarations(root, solc));

/**
 * `declsAt(commit)` for every check that reads several commits: one resolved
 * tree for each different source tree, never a build. The working tree stands
 * for a commit with the same sources.
 */
export function treesAt(solc) {
  const clean = spawnSync('git', ['status', '--porcelain', '--', 'src', 'lib', 'remappings.txt'], { cwd: CONTRACTS_DIR, encoding: 'utf8' }).stdout.trim() === '';
  const now = clean ? sourceIdAt(CONTRACTS_DIR, 'HEAD') : null;
  const trees = new Map();
  return (commit) => {
    const id = sourceIdAt(CONTRACTS_DIR, commit);
    if (!trees.has(id)) trees.set(id, id === now ? treeDeclarations(CONTRACTS_DIR, solc) : declarationsAtCommit(commit, solc));
    return trees.get(id);
  };
}

// ─── Ledger and report ───────────────────────────────────────────────────

export function readJson(p, fallback) {
  return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback;
}

/** The area a path belongs to: its folder under src/ (a top-level file is `src`). */
export const areaOf = (path) => {
  const parts = path.split('/');
  return parts.length > 2 ? parts[1] : 'src';
};

export { MARKS };

/** `secondReadBy` of a second security read made by the outside reviewer's own security pass, once that has finished. */
export const OUTSIDE_REVIEWER = 'outside-reviewer';

/**
 * The coverage report. `ledger.entries` maps hash → its marks and commit;
 * `accepted.declarations` maps a declaration's label → { reason, owner }.
 * A declaration is covered only with all five marks; each mark's share is
 * reported beside it. What is counted is the piece ({@link piecesOf}): a
 * declaration that means two things counts twice, and a struct over the limit
 * counts as its parts. `places` lists every hash that carries a mark and sits
 * in more than one place, so what is counted as one review is visible. Pure.
 */
export function buildReport(decls, ledger, accepted) {
  const entries = ledger?.entries ?? {};
  const acc = accepted?.declarations ?? {};
  const excluded = decls.filter((d) => excludedReason(d));
  const counted = decls.filter((d) => !excludedReason(d)).flatMap((d) => piecesOf(d, limitOf(ledger)));
  const marksOf = marksReader(entries);
  const placed = new Map();
  const z = () => ({ total: 0, firstRead: 0, secondRead: 0, reviewer: 0, specification: 0, crossReview: 0, all: 0, declarations: 0, declarationsAll: 0 });
  const totals = z();
  const byArea = {};
  const byFile = {};
  const uncovered = [];
  for (const d of counted) {
    const marks = marksOf(d);
    const all = MARKS.every((m) => marks[m]);
    for (const t of [totals, (byArea[areaOf(d.path)] ??= z()), (byFile[d.path] ??= z())]) {
      t.total += d.size;
      t.declarations += 1;
      for (const m of MARKS) if (marks[m]) t[m] += d.size;
      if (all) {
        t.all += d.size;
        t.declarationsAll += 1;
      }
    }
    const key = `${d.path}:${d.label}`;
    if (MARKS.some((m) => marks[m])) {
      if (!placed.has(d.hash)) placed.set(d.hash, []);
      placed.get(d.hash).push(...d.contracts.map((c) => ({ declaration: key, contract: c })));
    }
    if (!all) uncovered.push({ declaration: key, contracts: d.contracts, marks, ownerAcceptance: acc[key] ?? acc[d.whole] ?? null });
  }
  const exclusions = EXCLUDED.map((x) => ({
    prefix: x.prefix,
    reason: x.reason,
    declarations: excluded.filter((d) => d.path.startsWith(x.prefix)).length,
  }));
  exclusions.push({
    prefix: '(any interface)',
    reason: INTERFACE_REASON,
    declarations: excluded.filter((d) => !EXCLUDED.some((x) => d.path.startsWith(x.prefix))).length,
  });
  return {
    limit: LIMIT_LINE,
    sizeLimit: ledger?.sizeLimit ?? null,
    unit: 'bytes of declaration code with comments and spacing removed',
    marks: MARKS,
    covered: totals.all,
    total: totals.total,
    coveredFirstRead: totals.firstRead,
    coveredSecondRead: totals.secondRead,
    coveredReviewer: totals.reviewer,
    coveredSpecification: totals.specification,
    coveredCrossReview: totals.crossReview,
    declarations: totals.declarations,
    declarationsCovered: totals.declarationsAll,
    byArea,
    byFile,
    uncovered,
    places: [...placed].filter(([, at]) => at.length > 1).map(([hash, at]) => ({ hash, reviewedIn: entries[hash]?.contracts ?? null, at })),
    exclusions,
  };
}

const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) : '100.0');

export function printReport(r, log = console.log) {
  log(r.limit);
  log(`Size limit: ${r.sizeLimit ? `${r.sizeLimit.lines} lines, set by ${r.sizeLimit.setBy}${r.sizeLimit.provisional ? ', PROVISIONAL until a second qualifying run' : ''}` : 'not yet set by a planted-fault run'}`);
  log(`Covered (all five marks): ${pct(r.covered, r.total)}% of declaration code (${r.declarationsCovered}/${r.declarations} declarations); first security read ${pct(r.coveredFirstRead, r.total)}%, second security read ${pct(r.coveredSecondRead, r.total)}%, reviewer normal pass ${pct(r.coveredReviewer, r.total)}%, specification ${pct(r.coveredSpecification, r.total)}%, cross review ${pct(r.coveredCrossReview, r.total)}%`);
  log('By area (covered / first read / second read / reviewer / specification / cross review):');
  for (const [a, t] of Object.entries(r.byArea).sort()) {
    log(`  ${a.padEnd(14)} ${[t.all, ...MARKS.map((m) => t[m])].map((x) => `${pct(x, t.total).padStart(5)}%`).join(' ')}  (${t.declarations} declarations)`);
  }
  log('Excluded:');
  for (const x of r.exclusions) log(`  ${x.prefix} (${x.declarations} declarations): ${x.reason}`);
  log(`Reviewed once, present in more than one place: ${r.places.length} (listed in the JSON report)`);
  const open = r.uncovered.filter((u) => !isAccepted(u.ownerAcceptance)).length;
  log(`Uncovered: ${r.uncovered.length} declarations (${r.uncovered.length - open} accepted by the owner)`);
}

// ─── The entry check ─────────────────────────────────────────────────────

/**
 * Problems with the ledger itself (design §4, §10.4, §10.11, §10.13). Each
 * entry's hash must be one a declaration has at the commit it names, in the
 * contract each mark names; `declsAt(commit)` returns that tree's declarations
 * (or throws when the commit cannot be read). A first or a
 * second security read whose thread wrote the fix under review is refused,
 * whichever entry of the same fields names the writer. So
 * is a second read by the thread that made the first of the same code, one
 * that carries no date of its own, any made before a planted-fault run caught
 * in full is recorded, and one made since the last such run while the latest
 * run has a miss. A cross-review mark sits on a whole declaration, never on a
 * struct's part, and its thread is none of those that read the declaration or
 * a part of it first, nor one that wrote a fix under review in it.
 */
export function ledgerProblems(ledger, declsAt) {
  const problems = [];
  const entries = ledger?.entries ?? {};
  // The one rule for who worked on the code an entry holds. A struct's marks can sit on
  // its own entry and on its parts' entries, so the threads are those named by the entry
  // itself and by every entry of the same declaration whose fields overlap it.
  const byDeclaration = new Map(); // declaration hash → its own entry and its parts' entries
  for (const [hash, e] of Object.entries(entries)) {
    const whole = e.of ?? hash;
    if (!byDeclaration.has(whole)) byDeclaration.set(whole, []);
    byDeclaration.get(whole).push(e);
  }
  const workedOn = (hash, e) => {
    const span = (x) => (Array.isArray(x.fields) ? x.fields : [1, Infinity]);
    const [first, last] = span(e);
    const same = byDeclaration.get(e.of ?? hash).filter((x) => span(x)[0] <= last && first <= span(x)[1]);
    const threads = (...keys) => new Set(same.flatMap((x) => keys.map((k) => x[k])).filter(Boolean));
    return { wrote: threads('fixThread'), readFirst: threads('firstReaderThread'), read: threads('firstReaderThread', 'secondReaderThread') };
  };
  const cache = new Map();
  const planted = ledger?.plantedRuns ?? [];
  const latestMiss = planted.length && planted[planted.length - 1].missed > 0 ? planted[planted.length - 1] : null;
  const lastFull = lastFullCatch(planted);
  planted.forEach((run, i) => {
    if (instant(run.at) === null) problems.push(`planted-fault run ${run.id}: at is not a UTC date and time`);
    else if (i && !(instant(run.at) > instant(planted[i - 1].at))) problems.push(`planted-fault run ${run.id}: is not later than the run before it`);
  });
  for (const [hash, e] of Object.entries(entries)) {
    if (!/^[0-9a-f]{64}$/.test(hash)) problems.push(`entry ${hash}: not a declaration hash`);
    if (!e.commit || !/^[0-9a-f]{7,40}$/.test(e.commit)) {
      problems.push(`entry ${hash.slice(0, 12)}: names no commit`);
      continue;
    }
    if (!MARKS.some((m) => e[m])) problems.push(`entry ${hash.slice(0, 12)}: carries no mark`);
    for (const k of Object.keys(e)) if (![...MARKS, ...THREAD_FIELDS, 'commit', 'secondReadBy', 'secondReadAt', 'contracts', 'of', 'fields'].includes(k)) problems.push(`entry ${hash.slice(0, 12)}: unknown field ${k} (the ledger holds marks only)`);
    const { wrote, readFirst, read } = workedOn(hash, e);
    if (e.firstRead && !e.firstReaderThread) problems.push(`entry ${hash.slice(0, 12)}: a first security read names no thread`);
    if (e.secondReadBy !== undefined && e.secondReadBy !== OUTSIDE_REVIEWER) problems.push(`entry ${hash.slice(0, 12)}: secondReadBy is only ever ${OUTSIDE_REVIEWER}`);
    if (e.secondRead && Boolean(e.secondReaderThread) === (e.secondReadBy === OUTSIDE_REVIEWER)) {
      problems.push(`entry ${hash.slice(0, 12)}: a second security read names the thread that made it, or the outside reviewer's finished security pass, and never both`);
    }
    if (e.secondRead && readFirst.has(e.secondReaderThread)) {
      problems.push(`entry ${hash.slice(0, 12)}: the second security read was made by the thread that made the first`);
    }
    if (e.secondRead && wrote.has(e.secondReaderThread)) {
      problems.push(`entry ${hash.slice(0, 12)}: the second security read was made by the thread that wrote the fix under review`);
    }
    if (e.crossReview && !e.crossReviewThread) problems.push(`entry ${hash.slice(0, 12)}: a cross-review mark names no thread`);
    if (e.crossReview && e.of !== undefined) problems.push(`entry ${hash.slice(0, 12)}: a cross-review mark on a part: the closing read is of the whole struct, so its mark goes on the struct's own entry`);
    if (e.crossReview && read.has(e.crossReviewThread)) {
      problems.push(`entry ${hash.slice(0, 12)}: the cross review was made by a thread that read the same code in its first review`);
    }
    if (e.firstRead && wrote.has(e.firstReaderThread)) {
      problems.push(`entry ${hash.slice(0, 12)}: the first security read was made by the thread that wrote the fix under review`);
    }
    if (e.crossReview && wrote.has(e.crossReviewThread)) {
      problems.push(`entry ${hash.slice(0, 12)}: the cross review was made by the thread that wrote the fix under review`);
    }
    if (e.secondRead && instant(e.secondReadAt) === null) {
      problems.push(`entry ${hash.slice(0, 12)}: a second security read carries no date of its own (secondReadAt, a UTC date and time)`);
    } else if (e.secondRead && latestMiss && madeSince(e, lastFull)) {
      problems.push(`entry ${hash.slice(0, 12)}: a second security read not covered by a full catch while the latest planted-fault run (${latestMiss.id}) has a miss`);
    }
    if (e.secondRead && !lastFull) problems.push(`entry ${hash.slice(0, 12)}: a second security read before any planted-fault run caught in full is recorded`);
    let at = cache.get(e.commit);
    if (!at) {
      try {
        at = hashIndex(declsAt(e.commit));
      } catch (err) {
        problems.push(`entry ${hash.slice(0, 12)}: commit ${e.commit} cannot be read (${err.message.split('\n')[0]})`);
        continue;
      }
      cache.set(e.commit, at);
    }
    // A part is checked against the struct it was cut from.
    const isPart = e.of !== undefined || e.fields !== undefined;
    const found = at.get(isPart ? e.of : hash);
    if (isPart) {
      const [first, last] = Array.isArray(e.fields) ? e.fields : [];
      const within = Number.isInteger(first) && Number.isInteger(last) && first >= 1 && first <= last && last <= (found?.fields ?? 0);
      if (!within || partHash(e.of, first, last) !== hash) {
        problems.push(`entry ${hash.slice(0, 12)}: is not a run of fields of a struct at ${e.commit}`);
        continue;
      }
    } else if (!found) {
      problems.push(`entry ${hash.slice(0, 12)}: matches no declaration at ${e.commit}`);
      continue;
    }
    for (const m of MARKS) {
      if (!e[m]) continue;
      const c = e.contracts?.[m];
      if (!c) problems.push(`entry ${hash.slice(0, 12)}: the ${m} mark names no contract it was made in`);
      else if (!found.contracts.has(c)) problems.push(`entry ${hash.slice(0, 12)}: ${c} does not carry it at ${e.commit}`);
    }
  }
  return problems;
}

/** A UTC date and time as a number, or null when it is not one: two dates are never compared as text. */
export const instant = (at) => (typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(at) && !Number.isNaN(Date.parse(at)) ? Date.parse(at) : null);

/** The last planted-fault run whose every fault was caught, or undefined. */
const lastFullCatch = (runs) => [...(runs ?? [])].reverse().find((r) => r.missed === 0);

/** Whether an entry's second security read was made after `run`. One with no date, or no run to be measured by, counts as made since. */
function madeSince(e, run) {
  const at = instant(e.secondReadAt);
  return !run || at === null || at > instant(run.at);
}

/** Every hash of `decls`, with the contracts that carry it and, for a struct, how many fields it has. */
function hashIndex(decls) {
  const index = new Map();
  for (const d of decls) {
    for (const { hash, contracts } of d.hashes) {
      if (!index.has(hash)) index.set(hash, { contracts: new Set(), fields: d.fields?.length ?? 0 });
      for (const c of contracts) index.get(hash).contracts.add(c);
    }
  }
  return index;
}

// ─── The unit tool ───────────────────────────────────────────────────────

export const DEFAULT_LIMIT = 1000;

/**
 * The declarations of every src unit of a full build (the AST with
 * references), by `<path>:<start>` and by path. Their hashes are the ones
 * {@link treeDeclarations} computes, because both read the compiler's
 * resolution of the same source bytes.
 */
export function buildDeclarations(units, read) {
  const byKey = new Map();
  const byPath = new Map();
  for (const d of unitDeclarations(units.filter((u) => typeof u.absolutePath === 'string'), read)) {
    if (!byPath.has(d.path)) byPath.set(d.path, []);
    byPath.get(d.path).push(d);
    byKey.set(`${d.path}:${d.start}`, d);
  }
  return { byKey, byPath };
}

const startOf = (node) => Number(node.src.split(':')[0]);

/**
 * The functions and modifiers a body calls directly, by node id: internal
 * calls, library calls and modifiers. Routed self-calls through the Diamond
 * are another facet's unit, so they are listed as outside calls by selector.
 * `lineage` is the contract the code is dispatched in: a virtual function or
 * modifier resolves to its override there, as `reach` resolves it (an
 * abstract base declaration has no body; its override does).
 */
function directCallees(fn, ctx, walk, lineage = ctx.contractOf.get(fn.id)?.linearizedBaseContracts) {
  const ids = new Set();
  const selectors = new Set();
  for (const m of fn.modifiers ?? []) {
    const d = mostDerived(ctx.byId.get(m.modifierName?.referencedDeclaration), lineage, ctx);
    if (d?.nodeType === 'ModifierDefinition') ids.add(d.id);
  }
  // The body and the arguments of its modifier invocations (`guard(LibArg.prepare())`
  // runs prepare before the body).
  const code = [fn.body, ...(fn.modifiers ?? []).flatMap((m) => m.arguments ?? [])];
  for (const c of code) walk(c, (n) => {
    if (n.nodeType === 'FunctionCall') {
      const e = n.expression;
      let d = e?.referencedDeclaration === undefined ? undefined : ctx.byId.get(e.referencedDeclaration);
      // `super.f()` names the base it means; any other virtual call dispatches.
      const viaSuper = e?.nodeType === 'MemberAccess' && e.expression?.nodeType === 'Identifier' && e.expression.name === 'super';
      if (d?.nodeType === 'FunctionDefinition' && !viaSuper) d = mostDerived(d, lineage, ctx);
      if (d?.nodeType === 'FunctionDefinition' && d.body) {
        const lib = ctx.contractOf.get(d.id)?.contractKind === 'library';
        const ext = d.visibility === 'external' && e.nodeType === 'MemberAccess';
        if (!ext || lib) ids.add(d.id);
      }
    }
    // A self-call of a standalone contract lands in its own code (part of the
    // unit); a facet's goes through the Diamond.
    const owner = ctx.contractOf.get(fn.id);
    const r = routedCallAt(n, ctx, ctx.selfRoutes ? ctx.selfRoutes(lineage) : ctx.routes);
    // A hit in the contract's own table is its own code; a facet's is another unit.
    if (r && owner && r.contract === owner && !ctx.facetIds?.has(owner.id)) ids.add(r.fn.id);
    else if (r) selectors.add(`${r.contract.name}.${r.fn.name}`);
    return undefined;
  });
  return { ids, selectors };
}

/**
 * Derive the review unit for one facet or standalone contract (design §3.2):
 * its own declarations (and those of its non-library bases), plus the library
 * functions and modifiers it reaches that are not covered yet and do not
 * belong to a shared library (which is reviewed in slices of its own).
 * Covered declarations are dropped. Lines are the files' own as they stand,
 * comments included. Over `limit` lines, the unit is split into slices of whole
 * declarations, the contract's own first, in file order, and one file's
 * declarations stay in one slice where they fit; a struct over the limit is listed as its parts. Inherited code is taken as it
 * means in this contract, so a review here never stands for another meaning.
 *
 * `ctx` comes from refactor-reports' makeContext; `reachFn` is its reach.
 */
export function deriveUnit(name, { ctx, reachFn, walk, decls, ledger, shared = [], limit = DEFAULT_LIMIT }) {
  // A source file is a unit of its own when its file-level declarations
  // (types, constants, free functions) have no contract to go with.
  const asFile = name.endsWith('.sol');
  const c = asFile ? undefined : ctx.contracts.get(name);
  if (asFile) {
    if (!decls.byPath.has(name)) throw new Error(`no source file ${name} in the build`);
    const owner = fileLevelOwner(decls, name);
    if (owner) throw new Error(`the file-level declarations of ${name} are reviewed with ${owner}: derive that unit`);
  } else if (!c) throw new Error(`no contract ${name} in the build`);
  const entries = ledger?.entries ?? {};
  const marksOf = marksReader(entries);
  const covered = (d) => {
    const m = marksOf(d);
    return m.firstRead && m.secondRead && m.reviewer;
  };
  // A contract that cannot be deployed carries nothing itself: its code is
  // listed with each meaning it has.
  const pieces = (d) => {
    const here = d.hashes.filter((h) => h.contracts.includes(c?.name));
    return piecesOf({ ...d, hashes: here.length ? here : d.hashes }, limit);
  };
  const sharedSet = new Set(shared);
  const own = [];
  const ownIds = new Set();
  const bases = asFile ? [] : (c.linearizedBaseContracts ?? [c.id]).map((id) => ctx.byId.get(id)).filter(Boolean);
  if (asFile) own.push(...fileLevelDeclarations(decls, name));
  else if (fileLevelOwner(decls, ctx.pathOf(c.id)) === c.name) own.push(...fileLevelDeclarations(decls, ctx.pathOf(c.id)));
  for (const b of bases) {
    if (b.contractKind === 'interface' || (b.contractKind === 'library' && b.id !== c.id)) continue;
    const header = decls.byKey.get(`${ctx.pathOf(b.id)}:${startOf(b)}`);
    if (header) own.push(header);
    for (const m of b.nodes ?? []) {
      const d = decls.byKey.get(`${ctx.pathOf(b.id)}:${startOf(m)}`);
      if (d) {
        own.push(d);
        ownIds.add(m.id);
      }
    }
  }
  // Library functions reached from the contract's own code, without crossing
  // a routed self-call.
  const reachedLib = new Map();
  for (const b of bases) {
    for (const m of b.nodes ?? []) {
      if (m.nodeType !== 'FunctionDefinition' && m.nodeType !== 'ModifierDefinition') continue;
      if (!m.body) continue;
      const { functions } = reachFn(m, c, ctx, undefined, { selfCalls: false });
      for (const id of functions) {
        const owner = ctx.contractOf.get(id);
        // A library's own functions are already among `own`; listing them
        // again would put one declaration in two slices.
        if (owner?.contractKind !== 'library' || sharedSet.has(owner.name) || ownIds.has(id)) continue;
        const node = ctx.byId.get(id);
        const d = decls.byKey.get(`${ctx.pathOf(owner.id)}:${startOf(node)}`);
        if (d && !excludedReason(d)) reachedLib.set(d.path + ':' + d.start, { d, id });
      }
    }
  }
  const libs = [...reachedLib.values()].sort((a, b) => (a.d.path === b.d.path ? a.d.start - b.d.start : a.d.path < b.d.path ? -1 : 1));
  const all = [...own.filter((d) => !excludedReason(d)), ...libs.map((x) => x.d)].flatMap(pieces);
  let members = all.filter((d) => !covered(d));
  // A library too long for one slice has its storage structs and enums read
  // first, as their own slice, because every later slice depends on them
  // (design §3.2).
  const typeSlice = c?.contractKind === 'library' && linesIn(members) > limit;
  if (typeSlice) {
    const types = members.filter((d) => d.kind === 'StructDefinition' || d.kind === 'EnumDefinition');
    if (types.length) members = [...types, ...members.filter((d) => !types.includes(d))];
  }
  const inFile = new Map(); // path → its lines in this unit
  for (const p of new Set(members.map((d) => d.path))) inFile.set(p, linesIn(members.filter((d) => d.path === p)));
  const slices = [];
  let cur = [];
  for (const d of members) {
    const isType = d.kind === 'StructDefinition' || d.kind === 'EnumDefinition';
    const endTypes = typeSlice && cur.length && !isType && (cur[cur.length - 1].kind === 'StructDefinition' || cur[cur.length - 1].kind === 'EnumDefinition');
    const nextFile = cur.length && cur[cur.length - 1].path !== d.path && !cur.some((x) => x.path === d.path);
    const splitsFile = nextFile && inFile.get(d.path) <= limit && linesIn(cur) + inFile.get(d.path) > limit;
    if (cur.length && (linesIn([...cur, d]) > limit || endTypes || splitsFile)) {
      slices.push(cur);
      cur = [];
    }
    cur.push(d);
  }
  if (cur.length) slices.push(cur);
  return {
    name,
    limit,
    dropped: all.length - members.length,
    lines: linesIn(members),
    slices: slices.map((s) => ({ lines: linesIn(s), declarations: s, oversize: linesIn(s) > limit })),
    sharedSkipped: [...sharedSet],
  };
}

/** A file's file-level declarations (not inside any contract). */
export const fileLevelDeclarations = (decls, path) => (decls.byPath.get(path) ?? []).filter((d) => d.contract === null && d.kind !== 'ContractDefinition');

/**
 * The contract a file's file-level declarations are reviewed with: the first
 * non-interface contract in the file, or undefined when it has none (the file
 * is then a unit of its own, named by its path).
 */
export function fileLevelOwner(decls, path) {
  const list = decls.byPath.get(path) ?? [];
  return list.filter((d) => d.kind === 'ContractDefinition' && d.contractKind !== 'interface').sort((a, b) => a.start - b.start)[0]?.label.replace(/ \(header\)$/, '');
}

/** The pull request description for one slice (design §3.2). */
export function describeSlice(unit, index, { ctx, walk, decls }) {
  const slice = unit.slices[index];
  const inUnit = new Set(slice.declarations.map((d) => `${d.path}:${d.start}`));
  // Code the unit's contract inherits is dispatched in that contract; any
  // other code in its own.
  const unitLineage = ctx.contracts.get(unit.name)?.linearizedBaseContracts ?? [];
  const lineageOf = (node) => {
    const owner = ctx.contractOf.get(node.id);
    return owner && unitLineage.includes(owner.id) ? unitLineage : owner?.linearizedBaseContracts;
  };
  // Callers across the tree, by declaration key.
  const callers = new Map();
  const nodeOf = new Map();
  for (const [id, node] of ctx.byId) {
    if ((node.nodeType === 'FunctionDefinition' || node.nodeType === 'ModifierDefinition') && node.body) {
      const owner = ctx.contractOf.get(id);
      if (!owner) continue;
      const key = `${ctx.pathOf(owner.id)}:${startOf(node)}`;
      nodeOf.set(key, node);
      for (const cid of directCallees(node, ctx, walk, lineageOf(node)).ids) {
        const co = ctx.contractOf.get(cid);
        if (!co) continue;
        const ck = `${ctx.pathOf(co.id)}:${startOf(ctx.byId.get(cid))}`;
        if (!callers.has(ck)) callers.set(ck, new Set());
        const caller = decls.byKey.get(key);
        if (caller) callers.get(ck).add(`${caller.path}:${caller.label}`);
      }
    }
  }
  const out = [];
  out.push(`Review unit ${unit.name}, slice ${index + 1} of ${unit.slices.length}: ${slice.declarations.length} declarations, ${slice.lines} lines (limit ${unit.limit}).`);
  out.push('');
  out.push(LIMIT_LINE);
  out.push('');
  for (const d of slice.declarations) {
    out.push(`- \`${d.path}:${d.lineStart}-${d.lineEnd}\` ${d.label}`);
    if (d.hashes?.length > 1) out.push(`  - as it means in: ${d.contracts.join(', ')}`);
    const node = nodeOf.get(`${d.path}:${d.start}`);
    if (node) {
      const { ids, selectors } = directCallees(node, ctx, walk, lineageOf(node));
      const outside = [];
      for (const cid of ids) {
        const co = ctx.contractOf.get(cid);
        const ck = co && `${ctx.pathOf(co.id)}:${startOf(ctx.byId.get(cid))}`;
        if (ck && !inUnit.has(ck)) outside.push(decls.byKey.get(ck)?.label ?? ck);
      }
      for (const sel of selectors) outside.push(`${sel} (through the Diamond)`);
      if (outside.length) out.push(`  - calls outside the unit: ${[...new Set(outside)].sort().join(', ')}`);
    }
    const by = callers.get(`${d.path}:${d.start}`);
    if (by?.size) out.push(`  - called by: ${[...by].sort().join(', ')}`);
  }
  return out.join('\n');
}

// ─── The size ladder and the planted-fault run (design §2.3, §7.1) ─────

export const RUNGS = [1000, 1500, 2000];
export const PLANTED_INTERVAL = 10;

/** The five lenses of the review policy and the three depths of a planted fault (design §2.3, §7.1). */
export const LENSES = ['funds', 'access', 'reentry', 'upgrade', 'offchain'];
export const DEPTHS = ['single', 'pair', 'library'];

/**
 * Apply one planted-fault run to the ledger (design §2.3). Pure: returns
 * `{ ledger, changed: string[], reReview: string[] }`. A run records its
 * size, how many faults were planted and missed, how many were of the
 * missing-rule kind, and the lenses and depths its faults covered.
 * - A fault is missed when neither security read reported it.
 * - A miss at any size steps the limit down one rung (not below the first),
 *   and every second security read recorded since the last run caught in full is
 *   removed: those units, including any converged at a provisional size,
 *   are reviewed again at the smaller size.
 * - A run qualifies toward a step up only when it is caught in full and
 *   carries at least one missing-rule fault (§10.20).
 * - The first qualifying run at the next rung makes that rung the limit,
 *   PROVISIONAL. A second qualifying run at the same rung confirms it, when
 *   the two runs' faults between them cover all five lenses and all three
 *   depths. A step up is never taken any other way.
 */
export function applyPlantedRun(ledger, run) {
  const lenses = run?.lenses ?? [];
  const depths = run?.depths ?? [];
  if (!run?.id || instant(run.at) === null || !(run.size > 0) || !(run.planted > 0) || !(run.missed >= 0) || run.missed > run.planted) {
    throw new Error('a planted-fault run needs id, at (a UTC date and time), size, planted > 0 and 0 <= missed <= planted');
  }
  if (!(Number.isInteger(run.missingRule) && run.missingRule >= 0 && run.missingRule <= run.planted)) {
    throw new Error('a planted-fault run states how many of its faults were of the missing-rule kind (0..planted)');
  }
  const unknown = [...lenses.filter((l) => !LENSES.includes(l)), ...depths.filter((d) => !DEPTHS.includes(d))];
  if (unknown.length) throw new Error(`unknown lens or depth: ${unknown.join(', ')} (lenses ${LENSES.join('/')}, depths ${DEPTHS.join('/')})`);
  // One run counts once: a retried record must not confirm a limit on its own.
  if ((ledger.plantedRuns ?? []).some((r) => r.id === run.id)) throw new Error(`planted-fault run ${run.id} is already recorded: each run counts once`);
  const before = (ledger.plantedRuns ?? []).at(-1);
  if (before && !(instant(run.at) > instant(before.at))) throw new Error(`planted-fault run ${run.id} is not later than ${before.id}: runs are recorded in order`);
  const next = structuredClone(ledger);
  const record = { id: run.id, ...(run.unit ? { unit: run.unit } : {}), at: run.at, size: run.size, planted: run.planted, missed: run.missed, missingRule: run.missingRule, lenses: [...new Set(lenses)].sort(), depths: [...new Set(depths)].sort() };
  next.plantedRuns = [...(next.plantedRuns ?? []), record];
  const limit = next.sizeLimit ?? { lines: RUNGS[0], setBy: null };
  const idx = Math.max(0, RUNGS.indexOf(limit.lines));
  const changed = [];
  const reReview = [];
  if (run.missed > 0) {
    const lower = RUNGS[Math.max(0, idx - 1)];
    const lastFull = lastFullCatch(ledger.plantedRuns);
    for (const [hash, e] of Object.entries(next.entries ?? {})) {
      if (e.secondRead && madeSince(e, lastFull)) {
        reReview.push(e.secondRead);
        for (const k of ['secondRead', 'secondReaderThread', 'secondReadBy', 'secondReadAt']) delete e[k];
        if (e.contracts) delete e.contracts.secondRead;
        if (!MARKS.some((m) => e[m])) delete next.entries[hash];
      }
    }
    next.sizeLimit = { lines: lower, setBy: run.id };
    changed.push(`a miss in ${run.id}: the limit is ${lower} lines`);
    return { ledger: next, changed, reReview: [...new Set(reReview)].sort() };
  }
  const qualifies = run.missingRule > 0;
  if (!qualifies) changed.push(`${run.id} carried no missing-rule fault: it does not count toward a step up`);
  if (qualifies && limit.provisional && run.size === limit.lines) {
    const first = (ledger.plantedRuns ?? []).find((r) => r.id === limit.setBy);
    const covered = (key) => new Set([...(first?.[key] ?? []), ...record[key]]);
    const missingLenses = LENSES.filter((l) => !covered('lenses').has(l));
    const missingDepths = DEPTHS.filter((d) => !covered('depths').has(d));
    if (!missingLenses.length && !missingDepths.length) {
      next.sizeLimit = { lines: run.size, setBy: run.id, confirmedBy: [limit.setBy, run.id] };
      changed.push(`a second qualifying run at ${run.size} lines (${limit.setBy}, ${run.id}): the limit is confirmed`);
    } else {
      changed.push(`${run.id} and ${limit.setBy} do not yet cover ${[...missingLenses, ...missingDepths].join(', ')}: the limit stays provisional`);
    }
  } else if (qualifies && !limit.provisional && RUNGS[idx + 1] !== undefined && run.size === RUNGS[idx + 1]) {
    next.sizeLimit = { lines: run.size, setBy: run.id, provisional: true };
    changed.push(`a qualifying run at ${run.size} lines in ${run.id}: the limit steps up, provisional until a second`);
  } else if (!next.sizeLimit) {
    next.sizeLimit = { lines: limit.lines, setBy: run.id };
  }
  return { ledger: next, changed, reReview };
}

/** Whether a planted-fault run is due: ten units had their second security read since the last one. */
export function plantedRunDue(ledger, interval = PLANTED_INTERVAL) {
  const last = (ledger.plantedRuns ?? []).at(-1);
  const since = new Set();
  for (const e of Object.values(ledger.entries ?? {})) {
    if (e.secondRead && madeSince(e, last)) since.add(e.secondRead);
  }
  return { due: !last || since.size >= interval, unitsSince: since.size, interval };
}

// ─── Review branches and the one-way copy (design §3, §3.1) ────────────

export const REVIEW_PREFIX = 'claude/review-';
export const PLANTED_PREFIX = 'claude/planted-';

/** A review-only pull request is recognised by its base branch's name, never a label. */
export const isReviewOnlyBase = (ref) => typeof ref === 'string' && ref.startsWith(REVIEW_PREFIX) && ref !== 'main';
export const isPlantedBase = (ref) => typeof ref === 'string' && ref.startsWith(PLANTED_PREFIX);

/**
 * The base tree of a review: each file of the unit with the unit's
 * declarations removed (the base need not compile). `files` maps path →
 * Buffer of the head. Returns path → Buffer for the changed files only.
 */
export function baseFiles(files, declarations) {
  const byPath = new Map();
  for (const d of declarations) {
    if (!byPath.has(d.path)) byPath.set(d.path, []);
    byPath.get(d.path).push(d);
  }
  const out = {};
  for (const [path, list] of byPath) {
    const head = files[path];
    if (!head) throw new Error(`no head text for ${path}`);
    // What stays is the text no span covers. Two entries may cover the same
    // text (a declaration listed once for each meaning), and it goes once.
    const kept = [];
    let from = 0;
    for (const d of [...list].sort((a, b) => a.start - b.start)) {
      if (d.start > from) kept.push(head.subarray(from, d.start));
      from = Math.max(from, d.end);
    }
    out[path] = Buffer.concat([...kept, head.subarray(from)]);
  }
  return out;
}

/**
 * Refusals before a review-only pull request is opened (design §10.3,
 * §10.9, §10.12). `diff(a, b)` returns the paths that differ between two
 * trees; `fixPaths` are the paths the unit's fix branch changes.
 */
export function reviewPrProblems({ base, head, pinned, baseTree, headTree, unitPaths, fixPaths = [], diff }) {
  const p = [];
  if (!isReviewOnlyBase(base)) p.push(`base ${base} is not a ${REVIEW_PREFIX} branch: a review-only pull request is never opened against main or another branch`);
  if (!head?.startsWith(REVIEW_PREFIX)) p.push(`head ${head} is not a ${REVIEW_PREFIX} branch`);
  const headVsPinned = diff(pinned, headTree).filter((x) => !fixPaths.includes(x));
  if (headVsPinned.length) p.push(`the head differs from the pinned commit outside the unit's fix branch: ${headVsPinned.slice(0, 5).join(', ')}`);
  const baseVsHead = diff(headTree, baseTree).filter((x) => !unitPaths.includes(x));
  if (baseVsHead.length) p.push(`the base differs from the head outside the unit's files: ${baseVsHead.slice(0, 5).join(', ')}`);
  return p;
}

/** The two branch names `branches` cuts for one slice. */
export function reviewBranchNames(unitName, slice) {
  const tag = `${unitName.toLowerCase()}-${slice}`;
  return { head: `${REVIEW_PREFIX}${tag}-head`, base: `${REVIEW_PREFIX}${tag}-base` };
}

/**
 * Refusals before `open` posts a review-only pull request: the base and head
 * must be the pair `branches` cut for this slice, and the pull request's own
 * diff (`changed`, the paths that differ between them) must be exactly the
 * slice's files, so the reviewer sees the slice's declarations and nothing
 * else. `slicePaths` are repository-relative.
 */
export function openProblems({ base, head, unitName, slice, changed, slicePaths }) {
  const p = [];
  const want = reviewBranchNames(unitName, slice);
  if (base !== want.base) p.push(`base ${base} is not ${want.base}, the base cut for ${unitName} slice ${slice}`);
  if (head !== want.head) p.push(`head ${head} is not ${want.head}, the head cut for ${unitName} slice ${slice}`);
  const expected = new Set(slicePaths);
  const extra = changed.filter((x) => !expected.has(x));
  const missing = [...expected].filter((x) => !changed.includes(x));
  if (extra.length) p.push(`the pull request would show files outside the slice: ${extra.slice(0, 5).join(', ')}`);
  if (missing.length) p.push(`the pull request would not show the slice's files: ${missing.slice(0, 5).join(', ')}`);
  return p;
}

/**
 * Refusals before the one-way copy of a pinned commit to the review
 * repository (design §3.1, §10.16): its workflows must be switched off, and
 * the target is the review repository's own `main`, set to the commit and
 * nothing else. `actions` is the repository's Actions permission answer.
 */
export function copyProblems({ actions, commit, repo }) {
  const p = [];
  if (!/^[0-9a-f]{40}$/.test(commit ?? '')) p.push('the copy takes a full pinned commit hash');
  if (!repo || repo === 'vaipakam/vaipakam') p.push('the copy goes to the private review repository, never this one');
  if (!actions) p.push('no answer about the review repository\'s workflows: refusing (no answer is a refusal)');
  else if (actions.enabled !== false) p.push('workflows are enabled in the review repository: switch Actions off before any copy');
  return p;
}

/**
 * What the copy to the review repository leaves out (#3944): the workflow
 * files and the dependency-update config, so nothing in the review
 * repository can run or open pull requests on its own, whatever its settings
 * say. A path ending in `/` is a directory.
 */
export const COPY_STRIPPED = ['.github/workflows/', '.github/dependabot.yml'];
const isStripped = (path) => COPY_STRIPPED.some((s) => (s.endsWith('/') ? path.startsWith(s) : path === s));

/**
 * The copy must differ from the pinned commit by exactly the stripped paths,
 * each deleted. `diff` is `[{ status, path }]` from `git diff --name-status
 * <pinned> <copy>`; `pinnedPaths` is every file of the pinned tree.
 */
export function strippedCopyProblems({ diff, pinnedPaths }) {
  const p = [];
  const expected = new Set(pinnedPaths.filter(isStripped));
  const seen = new Set();
  for (const { status, path } of diff) {
    if (!isStripped(path)) p.push(`the copy changes ${path}, which is not a stripped path`);
    else if (status !== 'D') p.push(`the copy ${status === 'A' ? 'adds' : 'changes'} ${path} instead of leaving it out`);
    seen.add(path);
  }
  for (const path of expected) if (!seen.has(path)) p.push(`the copy still carries ${path}`);
  return p;
}

// ─── Git and GitHub glue (the review repository) ────────────────────────

const run = (cmd, args, opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1024 * 1024 * 256, ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${(r.stderr || r.stdout).trim().split('\n')[0]}`);
  // A patch keeps its trailing context lines: trimming one corrupts the hunk.
  return opts.raw ? r.stdout : r.stdout.trim();
};
const gh = (args) => JSON.parse(run('gh', ['api', ...args]) || 'null');
/** Every page of a list endpoint as one array: `--paginate` alone prints one JSON array per page. */
const ghList = (path) => (JSON.parse(run('gh', ['api', '--paginate', '--slurp', path]) || '[]')).flat();
const gitDiffNames = (clone) => (a, b) => run('git', ['diff', '--name-only', a, b], { cwd: clone }).split('\n').filter(Boolean);

/**
 * Make the two branches of one review slice in a local clone of the review
 * repository: the head at the pinned commit (plus the unit's fix branch, when
 * given, merged on top), and the base: the head with the slice's
 * declarations removed. Checked against {reviewPrProblems} before anything
 * is pushed.
 */
export function makeReviewBranches({ clone, unit, slice, pinned, fix, fixBase, solc, parse = (fs) => parseSources(fs, solc) }) {
  const tag = `${unit.name.toLowerCase()}-${slice + 1}`;
  const { head, base } = reviewBranchNames(unit.name, slice + 1);
  const git = (args, opts = {}) => run('git', args, { cwd: clone, ...opts });
  const commit = (msg) => git(['-c', 'user.name=review-coverage', '-c', 'user.email=review-coverage@invalid', 'commit', '-q', '--allow-empty', '-m', msg]);
  const work = `${REVIEW_PREFIX}${tag}-work`;
  git(['checkout', '-q', '-B', work, pinned]);
  // The reviewed tree: the pinned copy, plus the unit's fix. The fix comes
  // from the production repository, whose history the copy does not carry
  // (the copy is a root commit), so it is transplanted as a diff against the
  // production commit the copy was made from, never merged.
  let fixPaths = [];
  if (fix) {
    const from = fixBase ?? copiedFrom(git(['log', '-1', '--format=%B', pinned]));
    if (!from) throw new Error(`--fix needs --fix-base <production commit>: ${pinned} does not say which commit it copies`);
    const exclude = COPY_STRIPPED.map((x) => `:(exclude)${x}`);
    fixPaths = git(['diff', '--name-only', from, fix, '--', '.', ...exclude]).split('\n').filter(Boolean);
    const patch = git(['diff', '--binary', from, fix, '--', '.', ...exclude], { raw: true });
    if (patch) {
      git(['apply', '--index', '--whitespace=nowarn', '-'], { input: patch });
      commit(`The unit's fix (${fix}), transplanted from ${from}`);
    }
  }
  const reviewed = git(['rev-parse', 'HEAD']);
  const files = {};
  for (const d of unit.slices[slice].declarations) files[d.path] ??= readFileSync(join(clone, 'contracts', d.path));
  // The slice's spans were taken from the tree the unit was derived from. A
  // fix moves offsets, so each declaration is found again, by file and
  // label, in the reviewed tree, and cut there.
  const decls = locateInHead(unit.slices[slice].declarations, files, parse, unit.limit);
  // The size bound holds on the tree actually reviewed: a fix may have grown
  // a declaration past it.
  const headLines = linesIn(decls);
  if (headLines > unit.limit) {
    git(['checkout', '-q', '--detach', pinned]);
    git(['branch', '-q', '-D', work]);
    throw new Error(`slice ${slice + 1} is ${headLines} lines in the reviewed tree, over the ${unit.limit}-line limit: derive the unit again from the reviewed tree`);
  }
  const cut = baseFiles(files, decls);
  const unitPaths = Object.keys(cut).map((p) => `contracts/${p}`);
  // The base: the reviewed tree with the slice's declarations removed.
  git(['checkout', '-q', '-B', base, reviewed]);
  for (const [path, buf] of Object.entries(cut)) writeFileSync(join(clone, 'contracts', path), buf);
  git(['add', '-A', '--', ...unitPaths]);
  commit(`Review base for ${unit.name} slice ${slice + 1}: its declarations removed`);
  // The head: a child of the base that restores the reviewed tree, so the
  // pull request shows exactly the slice's declarations as new code.
  git(['checkout', '-q', '-B', head, base]);
  git(['checkout', reviewed, '--', ...unitPaths]);
  // The head records the slice it was cut for, so `open` describes exactly
  // these declarations, never a slice derived again from the reviewed tree
  // (a fix that adds or removes declarations repartitions the unit).
  commit(`Review head for ${unit.name} slice ${slice + 1}: the code as reviewed\n\n${sliceRecordLine({ unit: unit.name, slice: slice + 1, of: unit.slices.length, limit: unit.limit, members: decls.map((d) => [d.path, d.label, ...(d.contracts ? [d.contracts] : [])]) })}`);
  git(['branch', '-q', '-D', work]);
  const problems = reviewPrProblems({
    base,
    head,
    pinned,
    baseTree: base,
    headTree: head,
    unitPaths,
    fixPaths,
    diff: gitDiffNames(clone),
  });
  const isAncestor = spawnSync('git', ['merge-base', '--is-ancestor', base, head], { cwd: clone }).status === 0;
  if (!isAncestor) problems.push(`the base ${base} is not an ancestor of the head ${head}: the pull request would not show the slice as new code`);
  if (git(['rev-parse', `${head}^{tree}`]) !== git(['rev-parse', `${reviewed}^{tree}`])) problems.push('the head does not restore the reviewed tree exactly');
  return { head, base, problems };
}

/**
 * The paths under contracts/src where this workspace and `ref` in `clone`
 * differ (changed, only here, or only there), compared by git blob hash.
 */
export function sourcesDifferFromTree(clone, ref, root = CONTRACTS_DIR) {
  const tree = new Map(run('git', ['ls-tree', '-r', ref, '--', 'contracts/src'], { cwd: clone }).split('\n').filter(Boolean)
    .map((l) => { const [meta, path] = l.split('\t'); return [path.slice('contracts/'.length), meta.split(' ')[2]]; }));
  const local = [];
  const walk = (dir) => {
    for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory()) walk(p);
      else local.push(p);
    }
  };
  walk('src');
  const hashes = local.length ? run('git', ['hash-object', '--stdin-paths'], { cwd: root, input: local.join('\n') }).split('\n') : [];
  const out = [];
  local.forEach((p, i) => { if (tree.get(p) !== hashes[i]) out.push(p); tree.delete(p); });
  return [...out, ...tree.keys()].sort();
}

/**
 * Push arguments that let a re-cut slice replace its branches (each is made
 * fresh from the pinned tree, so it never extends the old tip), but only
 * over the tip seen now: `--force-with-lease=<ref>:<that tip>`, or an empty
 * expected value when the branch does not exist yet.
 */
export function leaseArgs(clone, branches, lsRemote = (b) => run('git', ['ls-remote', 'origin', `refs/heads/${b}`], { cwd: clone })) {
  return branches.map((b) => `--force-with-lease=refs/heads/${b}:${(lsRemote(b).split(/\s/)[0] || '')}`);
}

const SLICE_RECORD = 'review-slice: ';

/** The line a review head's message carries: the slice it was cut for. */
export const sliceRecordLine = (record) => `${SLICE_RECORD}${JSON.stringify(record)}`;

/** The slice a review head's message records, or undefined. */
export function readSliceRecord(message) {
  const line = message.split('\n').find((l) => l.startsWith(SLICE_RECORD));
  if (!line) return undefined;
  const r = JSON.parse(line.slice(SLICE_RECORD.length));
  if (typeof r?.unit !== 'string' || !Number.isInteger(r.slice) || !Number.isInteger(r.of) || !Array.isArray(r.members)) return undefined;
  return r;
}

/** The declarations, or parts of a struct cut at `limit`, that `label` names in one file's list. */
const named = (list, label, limit = DEFAULT_LIMIT) => (list ?? []).flatMap((d) => (label === d.label ? [d] : label.startsWith(`${d.label} [`) ? partsOf(d, limit) : [])).filter((d) => d.label === label);

/**
 * The unit as a review head recorded it: the recorded slice's declarations,
 * found by path and label among `decls` (built from the head's own sources),
 * each with the meaning it was listed for: the one its recorded contracts
 * carry. Throws when the record is for another unit or slice, or a member is
 * missing, not unique, or no longer has one meaning in those contracts.
 */
export function unitFromRecord(record, { unit, slice }, decls) {
  if (record.unit !== unit || record.slice !== slice) throw new Error(`the head was cut for ${record.unit} slice ${record.slice}, not ${unit} slice ${slice}`);
  const problems = [];
  const declarations = record.members.map(([path, label, contracts]) => {
    const meant = (d) => {
      if (!d.hashes) return [d];
      const here = d.hashes.length === 1 && !contracts ? d.hashes : d.hashes.filter((h) => h.contracts.some((c) => contracts?.includes(c)));
      return here.map((h) => ({ ...d, ...h }));
    };
    const found = named(decls.byPath.get(path)?.flatMap(meant), label, record.limit);
    if (found.length !== 1) problems.push(`${path}:${label} (${found.length ? 'not unique' : 'not found'})`);
    return found[0];
  });
  if (problems.length) throw new Error(`the head's recorded slice does not match its sources: ${problems.join('; ')}`);
  const lines = linesIn(declarations);
  const slices = Array.from({ length: record.of }, () => undefined);
  slices[slice - 1] = { lines, declarations, oversize: record.limit !== undefined && lines > record.limit };
  return { name: unit, limit: record.limit, slices };
}

/** The production commit a review copy names in its message, or undefined. */
export const copiedFrom = (message) => message.match(/^Review copy of ([0-9a-f]{7,40})\b/m)?.[1];

/**
 * Each of `decls` found again in `files` (path → Buffer of the head), by
 * path and label, with the head's spans (a struct's part is found by cutting
 * the head's struct at the same limit). Throws when a declaration is missing from the head or its label is not unique there: the slice must be
 * derived again from the head rather than cut at stale offsets.
 */
export function locateInHead(decls, files, parse, limit = DEFAULT_LIMIT) {
  const asts = parse(files);
  const byPath = new Map(Object.keys(files).map((p) => [p, declarationsOf(p, asts.get(p), files[p])]));
  const missing = [];
  const out = decls.map((d) => {
    const found = named(byPath.get(d.path), d.label, limit);
    if (found.length !== 1) {
      missing.push(`${d.path}:${d.label} (${found.length ? 'not unique' : 'not found'} in the head)`);
      return d;
    }
    // The head's hash is not known here: a parse alone resolves no name.
    const { start, end, lineStart, lineEnd, lines, leadLines, tailLines } = found[0];
    return { ...d, start, end, lineStart, lineEnd, lines, leadLines, tailLines, hash: undefined };
  });
  if (missing.length) throw new Error(`the slice no longer matches the head: ${missing.join('; ')}. Derive the unit again from the head`);
  return out;
}

/**
 * Refuses a slice over the size limit (design §3.2): one declaration bigger
 * than the limit is never reviewed whole. A struct reaches here already cut
 * at its fields, so what is left is a function, or one field: each is split in
 * the source.
 */
export function requireReviewableSlice(unit, index) {
  const s = unit.slices[index];
  if (s?.oversize) {
    const d = s.declarations[0];
    throw new Error(`slice ${index + 1} is one declaration over the ${unit.limit}-line limit (${d.path}:${d.label}, ${s.lines} lines): split it in the source`);
  }
}

/** A review-only pull request's description: the slice, then the rules checklist. */
export const reviewDescription = (slice, checklistText) => `${slice}\n\n${checklistText}\n`;

/**
 * Refusals for a hand-supplied description (design §10.19): it must be
 * exactly what the slice and the rules file generate, trailing spaces aside.
 */
export function descriptionProblems(given, expected) {
  const norm = (t) => t.replace(/[ \t]+$/gm, '').trimEnd();
  if (norm(given) === norm(expected)) return [];
  const g = norm(given).split('\n');
  const e = norm(expected).split('\n');
  let i = 0;
  while (i < g.length && i < e.length && g[i] === e[i]) i++;
  return [`the description differs from the generated one at line ${i + 1}: expected ${JSON.stringify(e[i] ?? '(end)')}, found ${JSON.stringify(g[i] ?? '(end)')}`];
}

/** Branches under the review prefixes that no open pull request uses (design §7.1, §10.14). */
export function strayBranches(branches, openPulls) {
  const used = new Set();
  for (const pr of openPulls) {
    used.add(pr.base);
    used.add(pr.head);
  }
  return branches.filter((b) => (b.startsWith(REVIEW_PREFIX) || b.startsWith(PLANTED_PREFIX)) && !used.has(b)).sort();
}

// ─── CLI ─────────────────────────────────────────────────────────────────

function flags(rest) {
  const f = { _: [] };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) f[rest[i].slice(2)] = rest[i + 1] !== undefined && !rest[i + 1].startsWith('--') ? rest[++i] : true;
    else f._.push(rest[i]);
  }
  return f;
}

/**
 * The commands that act on the review repository or the ladder:
 *   planted record --id <id> --size <lines> --planted <n> --missed <n> --missing-rule <n>
 *                  --lenses <a,b,..> --depths <a,b,..> [--at <iso>] [--unit <contracts>]
 *   planted due
 *   branches <Unit> --slice <n> --clone <dir> --pinned <copy sha> [--fix <production ref> [--fix-base <production sha>]] [--push]
 *   open --repo <owner/name> --base <branch> --head <branch> --title <text> --unit <Contract> --slice <n> --clone <dir>
 *        [--rules <file>] [--body-file <path>]   (the description is generated; a body file must equal it)
 *   close --repo <owner/name> --pr <n>          (closes, then deletes both branches)
 *   strays --repo <owner/name>                  (review branches with no open pull request)
 *   copy --repo <owner/name> --commit <sha> --clone <dir>
 */
async function reviewRepoCommand(cmd, rest) {
  const f = flags(rest);
  try {
    if (['open', 'close', 'strays', 'copy'].includes(cmd) && !/^[\w.-]+\/[\w.-]+$/.test(f.repo ?? '')) throw new Error(`${cmd} needs --repo <owner/name> (the private review repository)`);
    if (cmd === 'planted') {
      const ledger = readJson(LEDGER_FILE, { entries: {} });
      if (f._[0] === 'due') {
        const d = plantedRunDue(ledger);
        console.log(d.due ? `  ⚠ a planted-fault run is due (${d.unitsSince} units since the last, interval ${d.interval})` : `  ✓ not due (${d.unitsSince} of ${d.interval} units since the last run)`);
        return 0;
      }
      if (f._[0] !== 'record') throw new Error('planted record ... | planted due');
      const r = applyPlantedRun(ledger, {
        id: f.id,
        unit: typeof f.unit === 'string' ? f.unit : undefined,
        at: f.at ?? new Date().toISOString(),
        size: Number(f.size),
        planted: Number(f.planted),
        missed: Number(f.missed),
        missingRule: Number(f['missing-rule']),
        lenses: typeof f.lenses === 'string' ? f.lenses.split(',').filter(Boolean) : [],
        depths: typeof f.depths === 'string' ? f.depths.split(',').filter(Boolean) : [],
      });
      writeFileSync(LEDGER_FILE, `${JSON.stringify(r.ledger, null, 2)}\n`);
      for (const c of r.changed) console.log(`  · ${c}`);
      if (r.reReview.length) console.log(`  ⚠ second security reads removed, to read again at the smaller size: ${r.reReview.join(', ')}`);
      return 0;
    }
    if (cmd === 'branches') {
      if (!f._[0] || !f.slice || !f.clone || !f.pinned) throw new Error('branches <Unit> --slice <n> --clone <dir> --pinned <sha>');
      const g = await loadGraph();
      const ledger = readJson(LEDGER_FILE, { entries: {} });
      const order = readJson(ORDER_FILE, { sharedLibraries: [] });
      const decls = buildDeclarations(g.units, (p) => readFileSync(join(CONTRACTS_DIR, p)));
      const unit = deriveUnit(f._[0], { ...g, decls, ledger, shared: order.sharedLibraries ?? [], limit: ledger.sizeLimit?.lines ?? DEFAULT_LIMIT });
      requireReviewableSlice(unit, Number(f.slice) - 1);
      const solc = f.solc || findSolc();
      if (!solc) throw new Error('no solc 0.8.29 found (run forge build once, or pass --solc)');
      const { head, base, problems } = makeReviewBranches({ clone: f.clone, unit, slice: Number(f.slice) - 1, pinned: f.pinned, fix: f.fix, fixBase: f['fix-base'], solc });
      for (const p of problems) console.error(`  ✗ ${p}`);
      if (problems.length) return 1;
      if (f.push) run('git', ['push', '-q', ...leaseArgs(f.clone, [head, base]), 'origin', head, base], { cwd: f.clone });
      console.log(`  ✓ ${base} and ${head}${f.push ? ' pushed' : ' made (not pushed)'}`);
      return 0;
    }
    if (cmd === 'open') {
      if (!isReviewOnlyBase(f.base) || f.repo === 'vaipakam/vaipakam') throw new Error(`refusing: a review-only pull request needs a ${REVIEW_PREFIX} base, in the review repository`);
      if (!f.unit || !f.slice) throw new Error('open needs --unit <Contract> --slice <n>: the description is generated, never written by hand');
      if (!f.clone) throw new Error('open needs --clone <dir>: the description is generated from this workspace, which must match the head being opened');
      // The description is generated from this workspace's build, so the
      // workspace's sources must be the head's, byte for byte.
      const differs = sourcesDifferFromTree(f.clone, f.head);
      if (differs.length) throw new Error(`this workspace's contracts/src differs from ${f.head} (${differs.slice(0, 3).join(', ')}${differs.length > 3 ? ', ...' : ''}): check out the reviewed head and build it before opening`);
      // The description: the slice and the cross-cutting rules checklist,
      // generated from the rules file (design §3.4, §10.19).
      const gates = await import('./check-entry-gates.mjs');
      const rulesPath = typeof f.rules === 'string' ? f.rules : gates.RULES_FILE;
      if (!existsSync(rulesPath)) throw new Error(`no rules file at ${rulesPath}: a review-only pull request carries the checklist generated from it (pass --rules)`);
      const doc = JSON.parse(readFileSync(rulesPath, 'utf8'));
      const g = await loadGraph();
      const decls = buildDeclarations(g.units, (p) => readFileSync(join(CONTRACTS_DIR, p)));
      // The slice is the one the head was cut for, as its message records it.
      const record = readSliceRecord(run('git', ['log', '-1', '--format=%B', f.head], { cwd: f.clone }));
      if (!record) throw new Error(`${f.head} records no slice: cut it again with \`branches\``);
      const index = Number(f.slice) - 1;
      const unit = unitFromRecord(record, { unit: f.unit, slice: index + 1 }, decls);
      requireReviewableSlice(unit, index);
      // The base actually named here, against the head: the pull request
      // shows their diff, so it must be the slice's files and nothing else.
      const slicePaths = [...new Set(unit.slices[index].declarations.map((d) => `contracts/${d.path}`))];
      const opened = openProblems({ base: f.base, head: f.head, unitName: unit.name, slice: index + 1, changed: run('git', ['diff', '--name-only', `${f.base}...${f.head}`], { cwd: f.clone }).split('\n').filter(Boolean), slicePaths });
      if (opened.length) {
        for (const p of opened) console.error(`  ✗ ${p}`);
        return 1;
      }
      const { entryPoints } = await import('./check-permissionless-steps.mjs');
      const shipped = [...g.manifest.facets, ...g.manifest.standalone, ...(g.manifest.proxy ?? [])];
      const entries = entryPoints(g.units, shipped, g.ctx.byId, { special: true }).entries.filter((e) => e.contract === unit.name);
      const body = reviewDescription(describeSlice(unit, index, { ...g, decls }), gates.checklist(doc, entries, { shipped, ctx: g.ctx }));
      if (typeof f['body-file'] === 'string') {
        const problems = descriptionProblems(readFileSync(f['body-file'], 'utf8'), body);
        for (const p of problems) console.error(`  ✗ ${p}`);
        if (problems.length) return 1;
      }
      const bodyFile = join(mkdtempSync(join(tmpdir(), 'review-pr-')), 'body.md');
      writeFileSync(bodyFile, body);
      const pr = gh(['-X', 'POST', `repos/${f.repo}/pulls`, '-f', `title=${f.title}`, '-f', `head=${f.head}`, '-f', `base=${f.base}`, '-F', `body=@${bodyFile}`]);
      console.log(`  ✓ opened ${pr.html_url}`);
      return 0;
    }
    if (cmd === 'close') {
      const pr = gh([`repos/${f.repo}/pulls/${f.pr}`]);
      if (!isReviewOnlyBase(pr.base.ref) && !isPlantedBase(pr.base.ref)) throw new Error(`refusing: #${f.pr} is not a review-only or planted-fault pull request`);
      gh(['-X', 'PATCH', `repos/${f.repo}/pulls/${f.pr}`, '-f', 'state=closed']);
      for (const ref of [pr.head.ref, pr.base.ref]) gh(['-X', 'DELETE', `repos/${f.repo}/git/refs/heads/${ref}`]);
      console.log(`  ✓ closed #${f.pr} and deleted ${pr.base.ref}, ${pr.head.ref}`);
      return 0;
    }
    if (cmd === 'strays') {
      const branches = ghList(`repos/${f.repo}/branches?per_page=100`).map((b) => b.name);
      const open = ghList(`repos/${f.repo}/pulls?state=open&per_page=100`).map((p) => ({ base: p.base.ref, head: p.head.ref }));
      const stray = strayBranches(branches, open);
      for (const b of stray) console.log(`  ⚠ ${b}: no open pull request`);
      if (!stray.length) console.log('  ✓ every review branch belongs to an open pull request');
      return 0;
    }
    if (cmd === 'copy') {
      let actions = null;
      try {
        actions = gh([`repos/${f.repo}/actions/permissions`]);
      } catch {
        actions = null;
      }
      const problems = copyProblems({ actions, commit: f.commit, repo: f.repo });
      for (const p of problems) console.error(`  ✗ ${p}`);
      if (problems.length) return 1;
      // The copy: the pinned tree without the stripped paths, as a commit of
      // its own (no parent, so no history travels with it).
      const env = { ...process.env, GIT_INDEX_FILE: resolve(f.clone, '.git', 'review-copy-index') };
      run('git', ['read-tree', f.commit], { cwd: f.clone, env });
      run('git', ['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ...COPY_STRIPPED], { cwd: f.clone, env });
      const tree = run('git', ['write-tree'], { cwd: f.clone, env });
      const full = run('git', ['rev-parse', `${f.commit}^{commit}`], { cwd: f.clone });
      const copy = run('git', ['commit-tree', tree, '-m', `Review copy of ${full}, without workflows or the dependency-update config`], { cwd: f.clone });
      const diff = run('git', ['diff', '--no-renames', '--name-status', f.commit, copy], { cwd: f.clone })
        .split('\n').filter(Boolean).map((l) => ({ status: l.split('\t')[0], path: l.split('\t')[1] }));
      const pinnedPaths = run('git', ['ls-tree', '-r', '--name-only', f.commit], { cwd: f.clone }).split('\n').filter(Boolean);
      const stripped = strippedCopyProblems({ diff, pinnedPaths });
      for (const p of stripped) console.error(`  ✗ ${p}`);
      if (stripped.length) return 1;
      run('git', ['push', '-q', '--force', `https://github.com/${f.repo}.git`, `${copy}:refs/heads/main`], { cwd: f.clone });
      console.log(`  ✓ ${f.repo} main is ${copy}: ${f.commit} without ${COPY_STRIPPED.join(', ')}`);
      console.log(`    pass ${copy} as --pinned to \`branches\`: review slices are cut from the copy`);
      return 0;
    }
  } catch (e) {
    console.error(`  ✗ ${e.message}`);
    return 1;
  }
  return 2;
}

/** The full build's units and a context for the call graph (unit tool only). */
export async function loadGraph() {
  const { BUILD_OUT_DIR, loadOneJobBuild } = await import('./check-measured-delivery.mjs');
  const rr = await import('./refactor-reports.mjs');
  // One compilation job only: AST ids are numbered per job.
  const { units, problems } = loadOneJobBuild(BUILD_OUT_DIR);
  if (problems.length) throw new Error(`${problems[0]} (run check-measured-delivery.mjs first)`);
  // The Diamond's routing table: a selector the unit's code names resolves to
  // the facet that hosts it.
  const manifest = JSON.parse(readFileSync((await import('./storage-layout-guard.mjs')).FACETS_FILE, 'utf8'));
  const ctx = rr.makeContext(units, manifest.facets);
  const pathOfContract = new Map();
  for (const u of units) for (const n of u.nodes ?? []) if (n.nodeType === 'ContractDefinition') pathOfContract.set(n.id, u.absolutePath);
  ctx.pathOf = (id) => pathOfContract.get(id);
  return { units, ctx, manifest, reachFn: rr.reach, walk: rr.walk };
}

export async function main(argv = process.argv.slice(2)) {
  const [cmd, ...rest] = argv;
  if (['planted', 'branches', 'open', 'close', 'strays', 'copy'].includes(cmd)) return reviewRepoCommand(cmd, rest);
  let solc;
  let jsonOut;
  let file;
  let unitName;
  let slice;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--solc' && rest[i + 1]) solc = rest[++i];
    else if (rest[i] === '--json' && rest[i + 1]) jsonOut = rest[++i];
    else if (rest[i] === '--file' && rest[i + 1]) file = rest[++i];
    else if (rest[i] === '--slice' && rest[i + 1]) slice = Number(rest[++i]);
    else if (cmd === 'unit' && !unitName && !rest[i].startsWith('--')) unitName = rest[i];
    else {
      console.error(`review-coverage: unknown argument ${rest[i]}`);
      return 2;
    }
  }
  if (!['report', 'check', 'hashes', 'unit'].includes(cmd)) {
    console.error('usage: review-coverage.mjs report [--json <path>] | check | hashes [--file <src path>] | unit <Contract> [--slice <n>]  [--solc <path>]');
    return 2;
  }
  if (cmd === 'unit') {
    if (!unitName) {
      console.error('review-coverage unit: name the facet or contract');
      return 2;
    }
    let g;
    try {
      g = await loadGraph();
    } catch (e) {
      console.error(`  ✗ ${e.message}`);
      return 1;
    }
    const ledger = readJson(LEDGER_FILE, { entries: {} });
    const order = readJson(ORDER_FILE, { sharedLibraries: [] });
    const decls = buildDeclarations(g.units, (p) => readFileSync(join(CONTRACTS_DIR, p)));
    const unit = deriveUnit(unitName, { ...g, decls, ledger, shared: order.sharedLibraries ?? [], limit: ledger.sizeLimit?.lines ?? DEFAULT_LIMIT });
    if (slice === undefined) {
      console.log(`${unit.name}: ${unit.lines} uncovered lines in ${unit.slices.length} slice(s) at the ${unit.limit}-line limit; ${unit.dropped} covered declaration(s) dropped`);
      unit.slices.forEach((s, i) => console.log(`  slice ${i + 1}: ${s.declarations.length} declarations, ${s.lines} lines${s.oversize ? ' (one declaration over the limit)' : ''}`));
      return 0;
    }
    if (!(slice >= 1 && slice <= unit.slices.length)) {
      console.error(`review-coverage unit: slice must be 1..${unit.slices.length}`);
      return 2;
    }
    console.log(describeSlice(unit, slice - 1, { ...g, decls }));
    return 0;
  }
  solc ||= findSolc();
  if (!solc) {
    console.error('  ✗ no solc 0.8.29 found (run forge build once, or pass --solc)');
    return 1;
  }
  const here = () => treeDeclarations(CONTRACTS_DIR, solc);

  if (cmd === 'hashes') {
    for (const d of here()) {
      if (file && d.path !== file) continue;
      for (const h of d.hashes) console.log(`${h.hash}  ${d.size.toString().padStart(6)}  ${d.path}:${d.label}  (${h.contracts.join(', ')})`);
    }
    return 0;
  }
  const ledger = readJson(LEDGER_FILE, { entries: {} });
  if (cmd === 'report') {
    const root = join(CONTRACTS_DIR, '..');
    const changed = jsonOut ? uncommitted(root) : [];
    if (changed.length) {
      console.error(`  ✗ the JSON report is evidence for a commit, and ${changed.length} of its inputs are not that commit's:`);
      for (const l of changed) console.error(`    ${l}`);
      return 1;
    }
    const r = {
      commit: commitId(root),
      countedHash: countedOnDisk(root),
      ...buildReport(here(), ledger, readJson(ACCEPTED_FILE, { declarations: {} })),
    };
    printReport(r);
    if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(r, null, 2)}\n`);
    return 0;
  }
  const problems = ledgerProblems(ledger, treesAt(solc));
  for (const p of problems) console.error(`  ✗ ${p}`);
  if (!problems.length) console.log(`  ✓ review-coverage ledger: ${Object.keys(ledger.entries ?? {}).length} entries, every hash a declaration at its commit`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => {
    process.exitCode = code;
  });
}

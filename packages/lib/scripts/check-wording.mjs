#!/usr/bin/env node
/**
 * The one wording check (#3886). Every app's typecheck runs it over its own
 * copy; what it refuses is DATA, not code:
 *
 *  - `wording/rules.json` — each rule names its terms, the decision it comes
 *    from, what to write instead, which text it reads, the language it binds
 *    and (optionally) the part of the repository it applies to. The rules
 *    folded in here were three checks before: the retired product label
 *    (#3317, #4305: every language, every text file), the vault wording
 *    (#4310: English copy) and the leverage wording (owner rule 2026-12-02:
 *    English copy). The site rules (#3886) bind the website's and the
 *    connected app's copy; the escrow, syndicated, pool and trust-guarantee
 *    rules read their English terms in every language, since translations
 *    carry them as loanwords (owner, 2026-12-09).
 *  - `wording/exceptions.json` — the files allowed to carry a refused term
 *    for now, each naming the rule, a reason and its kind:
 *      `not-yet-reworded` old wording waiting for its rewrite. This list may
 *        only SHRINK: its length must equal NOT_YET_REWORDED_CEILING below, so
 *        adding an entry needs a reviewed change to this script, and
 *        removing one needs the ceiling lowered with it.
 *      `quote` text that must quote the term (the Terms, a legal page), per
 *        file and per rule, with its reason.
 *    An entry that no longer matches anything in a file the run read fails,
 *    so a fixed file cannot keep its exception.
 *
 * A translation gets its own rules (language "de", "ja" and so on) in the
 * change that brings them; until then an English rule binds English text
 * only, because a word list guessed in ten languages would be wrong.
 *
 * The text a rule reads (`reads`):
 *   text        every line of every text file given (code and comments too:
 *               the label reaches readers through titles and descriptions)
 *   locale      the string values of a locale file (`locales/<lang>.json`,
 *               or `en.json`), reported by key path
 *   page        a content page: `*.<lang>.md`, or a plain `.md` under a
 *               `content/` or `pages/` folder (English); code spans, fenced
 *               blocks and anchor ids are blanked first. It is read twice:
 *               as its source, and as the prose a reader sees (each block's
 *               rendered text, from `markdownProse.mjs`), so a phrase split
 *               by emphasis or a link (`Earn **passive** income`) is still
 *               one phrase
 *   (jsx text and literal attributes are read with their character
 *   references decoded, as React renders them: `&nbsp;` is a space)
 *   copyModule  an app's `copy.ts` (English), every line
 *   jsx         a `.tsx` file's copy (English), read with the TypeScript
 *               parser: text between tags, string children, and the title,
 *               alt, aria-label and placeholder attributes
 *
 * Usage: node check-wording.mjs <file-or-dir>...
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, basename } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { decodeHTML } from 'entities';
import { readProse } from '../src/markdownProse.mjs';

const require = createRequire(import.meta.url);

/**
 * The number of `not-yet-reworded` exceptions. It may only come DOWN: a new
 * entry needs this number raised in a reviewed change, which is the point.
 */
export const NOT_YET_REWORDED_CEILING = 1;

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..', '..');

const TEXT = /\.(json|ts|tsx|js|mjs|cjs|md|svg|html|txt)$/;
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'coverage', 'out']);
const HEADLINE_KEY = /(title|heading|headline|tagline)/i;
const LANG = /^[a-z]{2}(?:-[A-Z]{2})?$/;

/** Blanks every character but line breaks, so line numbers stay true. */
const blank = (m) => m.replace(/[^\n]/g, ' ');

/** Blanks code spans, fenced blocks and anchor ids in a content page. */
export function maskCode(text) {
  return text
    .replace(/```[\s\S]*?```/g, blank)
    .replace(/`[^`\n]*`/g, blank)
    // An anchor id is a link target kept stable for old links, not copy.
    .replace(/<a\s+id="[^"]*"\s*><\/a>/g, blank);
}

/**
 * The copy in a .tsx file, read with the TypeScript parser (never a pattern
 * over the source): each run of text between tags, and each string a child
 * expression of an element or a fragment, or an attribute a reader sees
 * (title, alt, aria-label, placeholder), can render, however the expression
 * chooses it. Each piece keeps the line it starts on.
 *
 * An element's children are also read as the one run of text React renders
 * from them (a `run` piece): text, what each child expression can render and
 * nested elements' own runs, one after another, so a phrase split across
 * inline formatting (`Earn passive <strong>income</strong>`) or an explicit
 * `{" "}` is still one phrase. The run follows React's whitespace rule for
 * text between tags (a line break and the indentation around it is dropped,
 * and lines are joined by one space), so text in two separate block children
 * does not read as one sentence. A run piece carries `cuts`, where each of its
 * parts starts and on which source line, so a hit is reported on the line of
 * the part it starts in.
 */
/** How many rendered forms of one JSX tree the check reads before it refuses the tree as unreadable. */
export const MAX_RENDERED_FORMS = 64;

export function jsxPieces(source, fileName = 'x.tsx') {
  const ts = require('typescript');
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out = [];
  // A JsxText node's text keeps its leading whitespace, so its line is
  // counted from where that whitespace begins (node.pos), not from the first
  // visible character (getStart), or a hit's line offset counts the leading
  // line breaks twice.
  //
  // Only a JsxText node's text is the source itself, character for character,
  // so only its hits may be placed by their line within the text (`exact`).
  // A string literal's text is decoded (an escaped "\n" becomes a line break
  // the source does not have), so its hits are all reported on the line the
  // literal starts.
  const add = (node, text) => {
    const exact = ts.isJsxText(node);
    const start = exact ? node.pos : node.getStart(sf);
    out.push({ text, line: sf.getLineAndCharacterOfPosition(start).line + 1, exact });
  };
  // What React renders for text between tags and a literal attribute: the
  // source with its character references decoded (`&nbsp;` is a no-break
  // space, which a phrase's whitespace still matches). A reference that
  // decodes to a line break reads as a space, so the text keeps its source
  // line breaks and a hit's line within it is unchanged.
  const rendered = (text) => text.replace(/&[^;\s&]{1,32};/g, (r) => decodeHTML(r).replace(/[\r\n]/g, ' '));
  const READ_ATTRS = new Set(['title', 'alt', 'aria-label', 'placeholder']);
  // The strings an expression can render, following only the operands that
  // become its value: both branches of a conditional (never its test), the
  // right of `&&`, and both sides of `||` and `??`. A `+` chain or a template
  // literal renders ONE string, so its parts (a template's fixed parts and
  // what each substitution can render) are joined before matching, and a
  // multiword phrase split across them is still one phrase. An array literal
  // renders its elements in order, so it is joined the same way. A comparison, a
  // call or a name renders no string of its own, so a word used there as a
  // code value is not copy. Nested JSX is left to the main walk.
  const MAX_ALTERNATIVES = MAX_RENDERED_FORMS;
  // Set when a join drops alternatives past the cap, so a tree whose runs
  // are not all read falls back to reading its parts one by one.
  let capped = false;
  // The nodes a tree's runs read (its children, and every element an
  // expression in it renders), and, once a tree's runs were all read, the
  // nodes whose text is already in a run.
  let reading = new Set();
  const inRun = new Set();
  // Every way two renderable parts read one after the other (capped). A part
  // with nothing literal to render stands as a space, since it may render
  // empty: a phrase split around it is still read.
  const join = (left, right) => {
    const l = left.length ? left : [' '];
    const r = right.length ? right : [' '];
    const out = [];
    for (const a of l) for (const b of r) if (out.length < MAX_ALTERNATIVES) out.push(a + b);
    if (l.length * r.length > MAX_ALTERNATIVES) capped = true;
    return out;
  };
  // An expression React renders as nothing at all.
  const rendersNothing = (n) => {
    const K = ts.SyntaxKind;
    while (ts.isParenthesizedExpression(n)) n = n.expression;
    return (
      n.kind === K.NullKeyword ||
      n.kind === K.TrueKeyword ||
      n.kind === K.FalseKeyword ||
      (ts.isIdentifier(n) && n.text === 'undefined') ||
      ts.isVoidExpression(n)
    );
  };
  const alternatives = (n) => {
    if (ts.isStringLiteralLike(n)) return [n.text];
    if (ts.isTemplateExpression(n)) {
      // A template is a concatenation: its fixed parts joined with what each
      // substitution can render.
      let acc = [n.head.text];
      for (const span of n.templateSpans) acc = join(join(acc, alternatives(span.expression)), [span.literal.text]);
      return acc;
    }
    if (ts.isArrayLiteralExpression(n)) {
      // React renders an array child's elements one after another, so an
      // array reads like a concatenation of what each element can render
      // (a spread array inlines its own elements; a JSX element reads as the
      // run of text it renders), and a phrase split across two elements is
      // still one phrase.
      const parts = n.elements.map((e) => (ts.isSpreadElement(e) ? alternatives(e.expression) : alternatives(e)));
      if (parts.every((p) => p.length === 0)) return [];
      // Read only as React renders it: the elements one after another, with
      // no space between them. An element is not read alone, or it would lose
      // the words around it that an allowed use needs.
      return parts.reduce((acc, p) => join(acc, p), ['']);
    }
    // An element in an expression ({ok && <b>x</b>}, an array element)
    // renders its own run of text; one that renders no text stands as a space.
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) {
      reading.add(n);
      return elementRuns(n).map((r) => r.text).filter((t) => t.replaceAll(BLOCK, '').trim());
    }
    if (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression?.(n)) return alternatives(n.expression);
    if (ts.isConditionalExpression(n)) {
      // Each branch renders, so each is read; a branch that renders nothing
      // (null, undefined, a boolean) is the empty string, and the text around
      // the conditional is read without it too.
      const t = alternatives(n.whenTrue);
      const f = alternatives(n.whenFalse);
      if (!t.length && !f.length) return [];
      const branch = (b, alts) => (alts.length ? alts : rendersNothing(b) ? [''] : [' ']);
      return [...new Set([...branch(n.whenTrue, t), ...branch(n.whenFalse, f)])];
    }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      const K = ts.SyntaxKind;
      // `a && x` renders x, or nothing when a is falsy.
      if (op === K.AmpersandAmpersandToken) {
        const r = alternatives(n.right);
        return r.length ? [...new Set([...r, ''])] : [];
      }
      if (op === K.BarBarToken || op === K.QuestionQuestionToken) return [...alternatives(n.left), ...alternatives(n.right)];
      if (op === K.PlusToken) {
        const out = join(alternatives(n.left), alternatives(n.right));
        return out.every((x) => !x.trim()) ? [] : out;
      }
    }
    return [];
  };
  // A run alternative: its text and `cuts`, where each part starts in the
  // text and the source line it came from.
  const lineOf = (pos) => sf.getLineAndCharacterOfPosition(pos).line + 1;
  const part = (text, line) => ({ text, cuts: [{ at: 0, line }] });
  const joinRuns = (left, right) => {
    const out = [];
    for (const a of left)
      for (const b of right)
        if (out.length < MAX_ALTERNATIVES)
          out.push({ text: a.text + b.text, cuts: [...a.cuts, ...b.cuts.map((c) => ({ at: c.at + a.text.length, line: c.line }))] });
    if (left.length * right.length > MAX_ALTERNATIVES) capped = true;
    return out;
  };
  // React's rule for text between tags: a line break and the whitespace
  // around it are dropped, a line that is then empty is dropped, and the
  // lines left are joined by one space. Each kept line is its own part, so it
  // keeps its source line.
  const textRun = (node) => {
    const first = lineOf(node.pos);
    const raw = rendered(node.text).split('\n');
    const parts = [];
    raw.forEach((l, i) => {
      let t = l;
      if (i > 0) t = t.replace(/^[ \t]+/, '');
      if (i < raw.length - 1) t = t.replace(/[ \t]+$/, '');
      if (!t) return;
      parts.push(part(parts.length ? ' ' + t : t, first + i));
    });
    return parts.reduce((acc, p) => joinRuns(acc, [p]), [part('', first)]);
  };
  // Every run of text an element's children can render, in order (capped).
  // A child expression renders what `alternatives` reads from it, or stands
  // as a space when it renders nothing literal; a self-closing element
  // renders no text and stands as a space.
  // The elements whose text flows on in its line (HTML's inline elements,
  // a fragment, and a link or translation component); every other element
  // starts its own block.
  const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'del', 'dfn', 'em', 'i', 'ins', 'kbd', 'mark', 'q', 's', 'samp', 'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'Trans']);
  const BLOCK = '\u0000';
  const isInline = (el) => {
    if (ts.isJsxFragment(el)) return true;
    const name = el.openingElement.tagName.getText(sf);
    return INLINE.has(name) || /(^|\.)\w*Link$/.test(name);
  };
  // The runs one element renders where it stands, wherever it is reached
  // (a child, or an element an expression renders): an inline element's
  // text flows on with the text around it; any other element is a block of
  // its own, set apart by a break no phrase or word runs across.
  const elementRuns = (el) => {
    const runs = runsOf(el);
    return isInline(el) ? runs : joinRuns(joinRuns([part(BLOCK, lineOf(el.getStart(sf)))], runs), [part(BLOCK, lineOf(el.getEnd()))]);
  };
  const runsOf = (el) => {
    let acc = [part('', lineOf(el.getStart(sf)))];
    for (const child of el.children) {
      reading.add(child);
      let alts;
      if (ts.isJsxText(child)) alts = textRun(child);
      else if (ts.isJsxExpression(child)) {
        const line = lineOf(child.getStart(sf));
        const a = child.expression ? alternatives(child.expression) : [''];
        alts = a.length ? a.map((t) => part(t, line)) : [part(' ', line)];
      } else if (ts.isJsxElement(child) || ts.isJsxFragment(child)) {
        alts = elementRuns(child);
      } else alts = [part(' ', lineOf(child.getStart(sf)))];
      acc = joinRuns(acc, alts);
    }
    return acc;
  };
  // An expression read on its own (an attribute, a child no run reached).
  // Like a tree, one with more rendered forms than the cap is refused as
  // unread rather than read in part.
  const strings = (n) => {
    const outer = capped;
    capped = false;
    for (const text of alternatives(n)) if (text.trim()) add(n, text);
    if (capped) out.push({ text: '', line: lineOf(n.getStart(sf)), exact: false, incomplete: true });
    capped = outer;
  };
  const isChild = (node) => ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent);
  // A node in `inRun` has its text in a complete run read from the element
  // around it, so it is not read again on its own: a part alone loses the
  // words around it (an allowed "no pooled liquidity" split by <strong>
  // would read as "pooled liquidity"). An element the run does not reach
  // (one returned by a call, or in an attribute) is the outermost of its own
  // tree. An attribute is never in a run, so it is always read.
  const visit = (node) => {
    if ((ts.isJsxElement(node) || ts.isJsxFragment(node)) && !isChild(node) && !inRun.has(node)) {
      // The outermost element of a tree: its whole rendered run. When every
      // run it can render was read, its parts are in the run; when the cap
      // dropped some, its parts are also read alone so nothing goes unread.
      capped = false;
      reading = new Set();
      for (const r of runsOf(node)) if (r.text.trim()) out.push({ text: r.text, line: r.cuts[0].line, exact: false, cuts: r.cuts });
      if (!capped) for (const n of reading) inRun.add(n);
      // A tree with more rendered forms than the cap is not fully read: a
      // phrase spanning parts may be in a form that was dropped, and reading
      // its parts alone cannot find it. Say so, so the check fails closed.
      else out.push({ text: '', line: lineOf(node.getStart(sf)), exact: false, incomplete: true });
    }
    if (ts.isJsxText(node)) {
      if (node.text.trim() && !inRun.has(node)) add(node, rendered(node.text));
    } else if (ts.isJsxExpression(node) && node.expression && isChild(node)) {
      // A child expression: every string it can render ({"x"},
      // {ok ? "x" : "y"}, {a ?? "x"}) is copy.
      if (!inRun.has(node)) strings(node.expression);
    } else if (ts.isJsxAttribute(node) && READ_ATTRS.has(node.name.getText(sf)) && node.initializer) {
      const init = node.initializer;
      if (ts.isStringLiteral(init)) add(init, rendered(init.text));
      else if (ts.isJsxExpression(init) && init.expression) strings(init.expression);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

/** What a file is, for the rules: its kind of copy and its language. */
export function classify(rel) {
  const name = basename(rel);
  const parts = rel.split('/');
  const out = { kinds: new Set(['text']), lang: null };
  const jsonLang = name.replace(/\.json$/, '');
  if (name.endsWith('.json') && LANG.test(jsonLang) && (parts.includes('locales') || jsonLang === 'en')) {
    out.kinds.add('locale');
    out.lang = jsonLang;
  }
  const md = /\.([a-z]{2}(?:-[A-Z]{2})?)\.md$/.exec(name);
  if (md) {
    out.kinds.add('page');
    out.lang = md[1];
  } else if (name.endsWith('.md') && (parts.includes('content') || parts.includes('pages'))) {
    out.kinds.add('page');
    out.lang = 'en';
  }
  if (name === 'copy.ts') {
    out.kinds.add('copyModule');
    out.lang = 'en';
  }
  if (name.endsWith('.tsx')) {
    out.kinds.add('jsx');
    out.lang = 'en';
  }
  return out;
}

function compile(rule) {
  return {
    ...rule,
    termReG: new RegExp(rule.terms.join('|'), 'gi'),
    allowedRe: (rule.allowed ?? []).map((a) => new RegExp(a, 'gi')),
    allowedKeyRe: (rule.allowedKeys ?? []).map((k) => new RegExp(k)),
    keyRe: (rule.keys ?? []).map((k) => new RegExp(k)),
  };
}

function stringsOf(value, path, out) {
  if (typeof value === 'string') out.push({ path, value });
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) stringsOf(v, path ? `${path}.${k}` : k, out);
  return out;
}

/**
 * The places in `text` (allowed uses blanked) where the rule's terms match.
 * The whole text is matched at once, so a phrase wrapped across lines is
 * still found; each hit is reported on the line where it starts.
 * `headingLine` (for headingsOnly rules) decides whether that line counts.
 */
function textHits(rule, text, headingLine) {
  let masked = text;
  for (const a of rule.allowedRe) masked = masked.replace(a, blank);
  const lines = text.split('\n');
  const seen = new Set();
  const out = [];
  for (const m of masked.matchAll(rule.termReG)) {
    const line = text.slice(0, m.index).split('\n').length;
    if (seen.has(line)) continue;
    if (rule.headingsOnly && !(headingLine && headingLine(lines[line - 1]))) continue;
    seen.add(line);
    out.push({ line, text: lines[line - 1].trim(), index: m.index });
  }
  return out;
}

const mdHeading = (line) => /^\s*#{1,6}\s/.test(line);

/**
 * A content page's rendered prose: one segment per block a reader sees, with
 * each character's source offset (`map`). A character whose source maskCode
 * blanks (code, an anchor id) is blanked, keeping offsets.
 */
function proseSegments(text, masked) {
  return readProse(text, 'markdown')
    .segments.filter((s) => s.kind === 'prose')
    .map((s) => ({
      text: s.text.replace(/[^]/g, (ch, i) => (masked[s.map[i]] !== text[s.map[i]] ? ' ' : ch)),
      map: s.map,
    }));
}

/** Whether an allowed use covers the match starting at `index`. */
function allowedAt(re, text, index) {
  for (const a of text.matchAll(re)) if (a.index <= index && index < a.index + a[0].length) return true;
  return false;
}

/** Whether a rule reads this file at all. */
function applies(rule, rel, info) {
  if (rule.where && !rule.where.some((w) => rel.startsWith(w))) return false;
  return rule.reads.some((r) => info.kinds.has(r) && (r === 'text' || rule.language === 'all' || rule.language === info.lang));
}

/**
 * Every hit of every rule in one file. `rel` is the repository-relative path
 * the rules' `where` and the exceptions name.
 */
export function checkFile(rules, rel, text) {
  const info = classify(rel);
  const hits = [];
  const push = (rule, at, line) => hits.push({ file: rel, rule: rule.id, at: String(at), text: line.slice(0, 160) });
  let localeStrings = null;
  let pieces = null;
  let prose = null;
  let proseOffsets = null;
  let unreadReported = false;
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  const lineAt = (offset) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  for (const rule of rules) {
    if (!applies(rule, rel, info)) continue;
    const reads = new Set(rule.reads.filter((r) => info.kinds.has(r)));
    if (reads.has('text') || reads.has('copyModule')) {
      // Every line counts; no line of a code file is a heading.
      for (const h of textHits(rule, text, null)) push(rule, h.line, h.text);
      continue;
    }
    if (reads.has('locale')) {
      localeStrings ??= stringsOf(JSON.parse(text), '', []);
      for (const s of localeStrings) {
        if (rule.allowedKeyRe.some((k) => k.test(s.path))) continue;
        if (rule.keyRe.length && !rule.keyRe.some((k) => k.test(s.path))) continue;
        const heading = HEADLINE_KEY.test(s.path.split('.').pop() ?? '');
        if (textHits(rule, s.value, () => heading).length) push(rule, s.path, s.value);
      }
    }
    if (reads.has('page')) {
      const lines = text.split('\n');
      const masked = maskCode(text);
      const reported = new Set();
      const report = (line) => {
        if (reported.has(line)) return;
        reported.add(line);
        push(rule, line, lines[line - 1].trim());
      };
      // The prose a reader sees, block by block. A character that came from
      // a code span, a fenced block or an anchor id (one maskCode blanks) is
      // blanked here too, so the two reads agree on what is code.
      prose ??= proseSegments(text, masked);
      // The source read covers only what is not read as prose (front matter,
      // raw HTML): a source character that reaches the prose is judged there,
      // in the words the reader sees, so emphasis or a link splitting an
      // allowed phrase ("**no** pooled liquidity") does not refuse it.
      proseOffsets ??= new Set(prose.flatMap((seg) => seg.map));
      let sourceText = masked;
      for (const a of rule.allowedRe) sourceText = sourceText.replace(a, blank);
      for (const m of sourceText.matchAll(rule.termReG)) {
        if (proseOffsets.has(m.index)) continue;
        const line = lineAt(m.index);
        if (rule.headingsOnly && !mdHeading(lines[line - 1])) continue;
        report(line);
      }
      for (const seg of prose)
        for (const m of seg.text.matchAll(rule.termReG)) {
          if (rule.allowedRe.some((a) => allowedAt(a, seg.text, m.index))) continue;
          const line = lineAt(seg.map[m.index]);
          if (rule.headingsOnly && !mdHeading(lines[line - 1])) continue;
          report(line);
        }
    }
    if (reads.has('jsx') && !rule.headingsOnly) {
      pieces ??= jsxPieces(text, rel);
      const lines = text.split('\n');
      // A tree the check could not read in full is refused once, under its
      // own name, whatever the rule: its copy is unchecked until it is split.
      if (!unreadReported) {
        unreadReported = true;
        for (const p of pieces) if (p.incomplete) hits.push({ file: rel, rule: 'unreadable-copy', at: String(p.line), text: `more than ${MAX_RENDERED_FORMS} rendered forms; split this element so each can be read` });
      }
      // A phrase is often both in a part and in the run around it: report
      // each rule once per line.
      const reported = new Set();
      for (const p of pieces)
        for (const h of textHits(rule, p.text, null)) {
          const line = p.cuts
            ? p.cuts.reduce((at, c) => (c.at <= h.index ? c.line : at), p.line)
            : p.exact ? p.line + h.line - 1 : p.line;
          if (reported.has(line)) continue;
          reported.add(line);
          push(rule, line, lines[line - 1].trim());
        }
    }
  }
  return hits;
}

/**
 * Applies the exceptions to the hits of the files read. Returns the hits
 * still refused and the problems with the exceptions list itself.
 */
export function applyExceptions(hits, exceptions, readFiles, rules, ceiling = NOT_YET_REWORDED_CEILING) {
  const problems = [];
  const ruleIds = new Set(rules.map((r) => r.id));
  const pending = exceptions.filter((e) => e.kind === 'not-yet-reworded').length;
  if (pending > ceiling)
    problems.push(`${pending} not-yet-reworded exceptions, but the ceiling is ${ceiling}: the list may only shrink`);
  if (pending < ceiling)
    problems.push(`${pending} not-yet-reworded exceptions: lower NOT_YET_REWORDED_CEILING in check-wording.mjs to ${pending}`);
  const used = new Set();
  const refused = [];
  for (const h of hits) {
    const i = exceptions.findIndex((e) => e.file === h.file && e.rule === h.rule);
    if (i === -1) refused.push(h);
    else used.add(i);
  }
  exceptions.forEach((e, i) => {
    const name = `${e.file} (${e.rule})`;
    if (!ruleIds.has(e.rule)) problems.push(`exception ${name}: no such rule`);
    if (!['not-yet-reworded', 'quote'].includes(e.kind)) problems.push(`exception ${name}: kind must be not-yet-reworded or quote`);
    if (!e.reason || !String(e.reason).trim()) problems.push(`exception ${name}: no reason`);
    if (!existsSync(join(REPO_ROOT, e.file))) problems.push(`exception ${name}: the file does not exist`);
    else if (readFiles.has(e.file) && !used.has(i)) problems.push(`exception ${name}: the file no longer carries the term; remove the exception`);
  });
  return { refused, problems };
}

/** Lists a directory's entries, or null when the path is not a directory. */
function listDir(path) {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOTDIR') return null;
    throw err;
  }
}

function walk(entries, dir, out) {
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.')) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(readdirSync(p, { withFileTypes: true }), p, out);
    else if (e.isFile() && TEXT.test(e.name)) out.push(p);
  }
  return out;
}

export function loadData() {
  const rules = JSON.parse(readFileSync(join(HERE, 'wording', 'rules.json'), 'utf8')).rules.map(compile);
  const exceptions = JSON.parse(readFileSync(join(HERE, 'wording', 'exceptions.json'), 'utf8')).exceptions;
  return { rules, exceptions };
}

function main(targets) {
  if (targets.length === 0) {
    console.error('[check-wording] no files given');
    return 2;
  }
  const { rules, exceptions } = loadData();
  const hits = [];
  const readFiles = new Set();
  for (const t of targets) {
    const entries = listDir(t);
    for (const f of entries ? walk(entries, t, []) : [t]) {
      const rel = relative(REPO_ROOT, resolve(f)).split('\\').join('/');
      readFiles.add(rel);
      hits.push(...checkFile(rules, rel, readFileSync(f, 'utf8')));
    }
  }
  const { refused, problems } = applyExceptions(hits, exceptions, readFiles, rules);
  for (const rule of rules) {
    const mine = refused.filter((h) => h.rule === rule.id);
    if (!mine.length) continue;
    console.error(`[check-wording] ${rule.id}: ${rule.why}`);
    for (const h of mine) console.error(`  ${h.file}:${h.at}: ${h.text}`);
    console.error(`  Write instead: ${rule.say}`);
  }
  // A refusal no rule names (the check's own, such as unreadable-copy) is
  // printed the same way, so a failing run always says where and why.
  const known = new Set(rules.map((r) => r.id));
  for (const h of refused.filter((x) => !known.has(x.rule))) console.error(`[check-wording] ${h.rule}: ${h.file}:${h.at}: ${h.text}`);
  for (const p of problems) console.error(`[check-wording] ${p}`);
  if (refused.length || problems.length) return 1;
  console.log(`[check-wording] OK — ${rules.length} rules over ${readFiles.size} file(s) in ${targets.length} source(s).`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exit(main(process.argv.slice(2)));
}

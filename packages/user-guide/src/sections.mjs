/**
 * The guide's sections (#4518): one reader of a guide file's structure,
 * shared by the site, the app's info icons, the help desk and the check.
 *
 * A section is a `##` chapter or a `###` section at the document root whose
 * heading is immediately preceded by its anchor marker:
 *
 *     <a id="dashboard.your-vault"></a>
 *
 *     ### Your Vaipakam Vault
 *
 *     <!-- statements: PLT-001, VLT-080 -->
 *
 *     <!-- summary -->
 *
 *     One short paragraph that opens the section.
 *
 * Two optional markers may follow the heading, in that order:
 *
 *   - `<!-- statements: ID, ID -->` names the canonical statements the
 *     section describes. The check binds each one to its approval hash in
 *     `statements.lock.json`, so a section whose statement changes is
 *     rechecked (#4516 item 6).
 *   - `<!-- summary -->` marks the next paragraph as the section's summary:
 *     at most 280 characters, shown first on the site and alone in the
 *     app's info-icon sheet. It must open the section.
 *
 * Read with `mdast-util-from-markdown`, the parser the site renders with,
 * so code blocks, nesting and comments are CommonMark's, never a line scan.
 */
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString } from 'mdast-util-to-string';

/** The longest summary, in characters (code points). */
export const SUMMARY_MAX = 280;

const ANCHOR_ONLY_RE = /^<a id="([^"]+)"><\/a>$/;
const SUMMARY_RE = /^<!--\s*summary\s*-->$/;
const STATEMENTS_RE = /^<!--\s*statements\s*:(.*)-->$/s;
const STATEMENTS_LOOSE_RE = /^<!--\s*statements\b/;
const STATEMENT_ID_RE = /^[A-Z]{3}-\d{3}$/;

/** The anchor id when `node` is an anchor-only paragraph, else null. */
export function anchorOf(node) {
  if (node?.type !== 'paragraph' || node.children.length === 0) return null;
  if (!node.children.every((c) => c.type === 'html')) return null;
  const m = ANCHOR_ONLY_RE.exec(node.children.map((c) => c.value).join('').trim());
  return m ? m[1] : null;
}

const htmlValue = (node) => (node?.type === 'html' ? node.value.trim() : null);

/**
 * Read a guide file.
 *
 * Returns `{ sections, errors }`. Each section is
 * `{ anchor, heading, depth, line, start, end, summary, statements }`, where
 * `start`/`end` are source offsets (from the anchor marker to the next
 * section of the same or a higher level), `summary` is the summary text or
 * null and `statements` the named statement ids. Each error is
 * `{ line, message }`; a file with errors still yields its sections.
 */
export function parseGuide(text) {
  const root = fromMarkdown(text);
  const kids = root.children;
  const errors = [];
  const heads = [];
  kids.forEach((node, i) => {
    if (node.type !== 'heading' || (node.depth !== 2 && node.depth !== 3)) return;
    const anchor = anchorOf(kids[i - 1]);
    if (anchor === null) return;
    heads.push({ i, anchor, depth: node.depth, node });
  });

  const seen = new Map();
  const sections = heads.map((h, k) => {
    const line = h.node.position.start.line;
    if (seen.has(h.anchor)) {
      errors.push({ line, message: `anchor #${h.anchor} is used twice (also line ${seen.get(h.anchor)})` });
    } else seen.set(h.anchor, line);

    // The section's own nodes: after its heading, up to the next anchored
    // heading (whose marker is excluded). Its extent: up to the next heading
    // of the same or a higher level.
    const next = heads[k + 1];
    const ownEnd = next ? next.i - 1 : kids.length;
    const own = kids.slice(h.i + 1, ownEnd);
    const closer = heads.slice(k + 1).find((x) => x.depth <= h.depth);
    const start = kids[h.i - 1].position.start.offset;
    const end = closer ? kids[closer.i - 1].position.start.offset : text.length;

    let statements = [];
    let summary = null;
    let j = 0;
    const stm = htmlValue(own[j]) !== null ? STATEMENTS_RE.exec(htmlValue(own[j])) : null;
    if (stm) {
      statements = readIds(stm[1], line, errors);
      j++;
    }
    if (htmlValue(own[j]) !== null && SUMMARY_RE.test(htmlValue(own[j]))) {
      const para = own[j + 1];
      if (para?.type !== 'paragraph') {
        errors.push({ line: own[j].position.start.line, message: `#${h.anchor}: the summary marker must be followed by a paragraph` });
      } else {
        summary = toString(para).replace(/\s+/g, ' ').trim();
        const n = [...summary].length;
        if (n > SUMMARY_MAX) {
          errors.push({ line: para.position.start.line, message: `#${h.anchor}: summary is ${n} characters; the most is ${SUMMARY_MAX}` });
        }
      }
      j += 2;
    }
    // A marker anywhere else in the section is misplaced.
    own.forEach((node, idx) => {
      const v = htmlValue(node);
      if (v === null) return;
      const at = node.position.start.line;
      if (SUMMARY_RE.test(v) && idx >= j) {
        errors.push({ line: at, message: `#${h.anchor}: the summary must open its section (after the heading and any statements marker)` });
      } else if (STATEMENTS_LOOSE_RE.test(v) && (idx > 0 || !stm)) {
        errors.push({ line: at, message: `#${h.anchor}: a statements marker must come right after the heading, as <!-- statements: ID, ID -->` });
      }
    });

    return { anchor: h.anchor, heading: toString(h.node).trim(), depth: h.depth, line, start, end, summary, statements };
  });

  // Markers outside any section (before the first anchored heading).
  const firstSection = heads.length ? heads[0].i - 1 : kids.length;
  for (const node of kids.slice(0, firstSection)) {
    const v = htmlValue(node);
    if (v !== null && (SUMMARY_RE.test(v) || STATEMENTS_LOOSE_RE.test(v))) {
      errors.push({ line: node.position.start.line, message: 'a summary or statements marker outside any anchored section' });
    }
  }
  return { sections, errors };
}

function readIds(list, line, errors) {
  const ids = list.split(',').map((s) => s.trim()).filter(Boolean);
  if (ids.length === 0) errors.push({ line, message: 'a statements marker that names no statement' });
  const out = [];
  for (const id of ids) {
    if (!STATEMENT_ID_RE.test(id)) errors.push({ line, message: `"${id}" is not a statement id (three capitals, a dash, three digits)` });
    else if (out.includes(id)) errors.push({ line, message: `${id} is named twice` });
    else out.push(id);
  }
  return out;
}

/** The markdown of one section (its anchor marker, heading and body, with
 *  any subsections of a chapter), or undefined when the file has no such
 *  anchored section. */
export function sectionMarkdown(text, anchor) {
  const s = parseGuide(text).sections.find((x) => x.anchor === anchor);
  return s === undefined ? undefined : text.slice(s.start, s.end).trimEnd() + '\n';
}

/**
 * The depth of every heading in `text`, in order, as the parser reads them:
 * ATX (`## x`) and Setext (`x` over `---`) alike, at any nesting, outside
 * code. A translation must keep this list unchanged; counting headings with
 * a line scan misses Setext ones and miscounts code blocks.
 */
export function headingDepths(text) {
  const depths = [];
  const walk = (node) => {
    if (node.type === 'heading') depths.push(node.depth);
    for (const child of node.children ?? []) walk(child);
  };
  walk(fromMarkdown(text));
  return depths;
}

/** `Advanced.en.md` → `{ mode: 'Advanced', locale: 'en' }`, else null. */
export function guideFileName(file) {
  const m = /^(Basic|Advanced)\.([a-z]{2})\.md$/.exec(file);
  return m ? { mode: m[1], locale: m[2] } : null;
}

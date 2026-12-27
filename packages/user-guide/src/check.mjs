/**
 * The guide package's check (#4518, #4516 item 6). Pure: it is given the
 * files, the canonical record and the lock, and returns what it finds.
 * `bin/check.mjs` reads them from disk.
 *
 * What it refuses:
 *
 *  1. Structure, per file: an anchor used twice, a misplaced or malformed
 *     marker, a summary over 280 characters (`parseGuide`).
 *  2. Parity, per mode, against the English file: every root chapter
 *     anchored, and each section a translation HAS known to the English,
 *     with the same headings, the same statements, and a summary wherever
 *     English has one. A section it does not have is not translated yet:
 *     it is noted, and readers get the English one (`segments.mjs`).
 *  3. Statements, on the English file: an id in the held range, an id the
 *     canonical record does not list or has not approved, and an id whose
 *     lock entry is missing or names a different approval hash than the
 *     record (the statement changed since the section was checked). A recheck
 *     entry (`{ "recheck": <issue> }`) is accepted with a note, and refused
 *     in pre-mainnet mode. A lock entry no section names is refused.
 *
 * What it reports without refusing: the sections that name no statement.
 */
import { parseGuide, guideFileName, headingDepths } from './sections.mjs';
import { PREAMBLE, segments, untranslatedKeys } from './segments.mjs';
import { fromMarkdown } from 'mdast-util-from-markdown';

/** Statement numbers kept off every public page. */
export const HELD_RANGE = [900, 999];

const ANCHOR_ONLY_RE = /^<a id="[^"]+"><\/a>$/;

const isAnchorMarker = (node) =>
  node?.type === 'paragraph' &&
  node.children.length > 0 &&
  node.children.every((c) => c.type === 'html') &&
  ANCHOR_ONLY_RE.test(node.children.map((c) => c.value).join('').trim());

const held = (id) => {
  const n = Number(id.slice(4));
  return n >= HELD_RANGE[0] && n <= HELD_RANGE[1];
};

/**
 * @param {object} input
 * @param {{name: string, text: string}[]} input.files  guide files by base name
 * @param {Map<string, string>} input.records  statement id → its approval hash in the record ('' when unapproved)
 * @param {{sections?: Record<string, Record<string, string | {recheck: number}>>}} input.lock
 * @param {boolean} [input.preMainnet]  refuse recheck entries
 */
export function checkGuides({ files, records, lock, preMainnet = false }) {
  const problems = [];
  const notes = [];
  const report = (kind, text) => problems.push({ kind, text });

  const byMode = new Map();
  const parsed = new Map();
  for (const f of files) {
    const n = guideFileName(f.name);
    if (!n) continue;
    if (!byMode.has(n.mode)) byMode.set(n.mode, new Map());
    byMode.get(n.mode).set(n.locale, f);
    const p = parseGuide(f.text);
    parsed.set(f.name, p);
    for (const e of p.errors) report('structure', `${f.name}:${e.line}: ${e.message}`);
    const kids = fromMarkdown(f.text).children;
    kids.forEach((node, i) => {
      if (node.type === 'heading' && node.depth === 2 && !isAnchorMarker(kids[i - 1])) {
        const title = node.children.map((c) => c.value ?? '').join('').trim();
        report('chapter-unanchored', `${f.name}: chapter "${title}" has no <a id> marker on the line before it`);
      }
    });
  }

  const lockSections = lock?.sections ?? {};
  const named = new Set();

  for (const [mode, locales] of byMode) {
    const en = locales.get('en');
    if (!en) {
      report('setup', `${mode}: no English edition to compare against`);
      continue;
    }
    const enSections = new Map(parsed.get(en.name).sections.map((s) => [s.anchor, s]));
    let enPieces;
    try {
      enPieces = new Map(segments(en.text).map((s) => [s.key, s.text]));
    } catch (error) {
      report('structure', `${en.name}: ${error.message}`);
      continue;
    }

    for (const [locale, f] of locales) {
      if (locale === 'en') continue;
      let pieces;
      try {
        pieces = segments(f.text);
      } catch (error) {
        report('structure', `${f.name}: ${error.message}`);
        continue;
      }
      // A section this edition does not have is not translated yet: readers
      // get the English one (`completeGuide`).
      const waiting = untranslatedKeys(en.text, f.text);
      if (waiting.length > 0) notes.push(`${f.name}: ${waiting.length} section(s) shown in English until translated`);

      // A section it does have must match the English one: known there, with
      // the same headings, the same statements, and a summary wherever
      // English has one. A lost or damaged anchor leaves its heading in the
      // section before it, so the headings show it.
      const ownSections = new Map(parsed.get(f.name).sections.map((s) => [s.anchor, s]));
      for (const piece of pieces) {
        const english = enPieces.get(piece.key);
        const at = piece.key === PREAMBLE ? 'the opening text' : `#${piece.key}`;
        if (english === undefined) {
          report('anchor', `${f.name}: has anchor ${at} the English edition doesn't`);
          continue;
        }
        const want = headingDepths(english).join(', ');
        const got = headingDepths(piece.text).join(', ');
        if (want !== got) {
          report('headings', `${f.name}: ${at} has headings of level [${got}], ${en.name} has [${want}]`);
        }
        const e = enSections.get(piece.key);
        if (!e) continue;
        const s = ownSections.get(piece.key);
        if (!s) {
          report('markers', `${f.name}: ${at} is not a section here (its anchor must sit on the line before a ## or ### heading, as in ${en.name})`);
          continue;
        }
        if (e.statements.join(',') !== s.statements.join(',')) {
          report('markers', `${f.name}:${s.line}: ${at} names statements [${s.statements.join(', ')}], ${en.name} names [${e.statements.join(', ')}]`);
        }
        if ((e.summary === null) !== (s.summary === null)) {
          report('markers', `${f.name}:${s.line}: ${at} ${s.summary === null ? 'has no summary; ' + en.name + ' has one' : 'has a summary ' + en.name + ' does not'}`);
        }
      }
    }

    // Statements, read from the English edition.
    let unbound = 0;
    for (const s of enSections.values()) {
      const key = `${mode}:${s.anchor}`;
      if (s.statements.length === 0) {
        unbound++;
        continue;
      }
      const locked = lockSections[key] ?? {};
      for (const id of s.statements) {
        named.add(`${key} ${id}`);
        const where = `${en.name}:${s.line}: #${s.anchor} names ${id}`;
        if (held(id)) {
          report('statement', `${where}, a held statement; held statements are never cited in public text`);
          continue;
        }
        if (!records.has(id)) {
          report('statement', `${where}, which the canonical record does not list`);
          continue;
        }
        const approved = records.get(id);
        if (!approved) {
          report('statement', `${where}, which the owner has not approved yet`);
          continue;
        }
        const entry = locked[id];
        if (entry === undefined) {
          report('lock', `${where} with no lock entry; after checking the section against it, add "${key}": { "${id}": "${approved}" } to statements.lock.json`);
        } else if (typeof entry === 'string') {
          if (entry !== approved) {
            report('lock', `${where}: the statement changed since the section was checked (lock ${entry}, record ${approved}); recheck the section, then update the lock`);
          }
        } else if (entry && Number.isInteger(entry.recheck) && entry.recheck > 0) {
          if (preMainnet) report('lock', `${where}: recheck #${entry.recheck} is still open, and no recheck may stand before mainnet`);
          else notes.push(`${key} ${id}: recheck pending (#${entry.recheck})`);
        } else {
          report('lock', `${where}: its lock entry must be the approval hash or { "recheck": <issue number> }`);
        }
      }
    }
    notes.push(`${mode}: ${enSections.size} sections, ${unbound} name no statement yet`);
  }

  for (const [key, ids] of Object.entries(lockSections)) {
    for (const id of Object.keys(ids ?? {})) {
      if (!named.has(`${key} ${id}`)) report('lock', `statements.lock.json: ${key} ${id} is locked, but no section names it; remove the entry`);
    }
  }
  return { problems, notes };
}

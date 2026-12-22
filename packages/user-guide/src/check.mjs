/**
 * The guide package's check (#4518, #4516 item 6). Pure: it is given the
 * files, the canonical record and the lock, and returns what it finds.
 * `bin/check.mjs` reads them from disk.
 *
 * What it refuses:
 *
 *  1. Structure, per file: an anchor used twice, a misplaced or malformed
 *     marker, a summary over 280 characters (`parseGuide`).
 *  2. Parity, per mode, against the English file (ported from the site's
 *     former `check-guide-anchor-parity.mjs`, #1561 / #1594 / #1597): every
 *     anchor in every language, every root chapter anchored, the same chapter
 *     count, and now the same markers (the same statements per section, and a
 *     summary wherever English has one).
 *  3. Statements, on the English file: an id in the held range, an id the
 *     canonical record does not list or has not approved, and an id whose
 *     lock entry is missing or names a different approval hash than the
 *     record (the statement changed since the section was checked). A recheck
 *     entry (`{ "recheck": <issue> }`) is accepted with a note, and refused
 *     in pre-mainnet mode. A lock entry no section names is refused.
 *
 * What it reports without refusing: the sections that name no statement.
 */
import { parseGuide, guideFileName } from './sections.mjs';
import { fromMarkdown } from 'mdast-util-from-markdown';

/** Statement numbers kept off every public page. */
export const HELD_RANGE = [900, 999];

/** Anchor divergences that predate the check, `<Mode>:<anchor>` → locales.
 *  Empty: a new entry is a regression and needs the issue that closes it. */
export const KNOWN_GAPS = {};
/** Editions short of the English chapter list, `<Mode>:<locale>` → count. Empty. */
export const KNOWN_CHAPTER_GAPS = {};

const ANCHOR_RE = /<a id="([^"]+)"><\/a>/g;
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
 * @param {object} [input.knownGaps]
 * @param {object} [input.knownChapterGaps]
 */
export function checkGuides({ files, records, lock, preMainnet = false, knownGaps = KNOWN_GAPS, knownChapterGaps = KNOWN_CHAPTER_GAPS }) {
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

  const chapters = (f) => fromMarkdown(f.text).children.filter((n) => n.type === 'heading' && n.depth === 2).length;
  const anchors = (f) => new Set([...f.text.matchAll(ANCHOR_RE)].map((m) => m[1]));
  const seenGaps = new Set();
  const seenChapterGaps = new Set();
  const lockSections = lock?.sections ?? {};
  const named = new Set();

  for (const [mode, locales] of byMode) {
    const en = locales.get('en');
    if (!en) {
      report('setup', `${mode}: no English edition to compare against`);
      continue;
    }
    const enAnchors = anchors(en);
    const enChapters = chapters(en);
    const enSections = new Map(parsed.get(en.name).sections.map((s) => [s.anchor, s]));

    for (const [locale, f] of locales) {
      if (locale === 'en') continue;
      const key = `${mode}:${locale}`;
      const count = chapters(f);
      const short = enChapters - count;
      const allowed = knownChapterGaps[key] ?? 0;
      if (short < 0) {
        report('chapter-extra', `${f.name}: has ${count} chapters, ${en.name} has ${enChapters}; the translation carries a section the source does not`);
        if (allowed > 0) seenChapterGaps.add(key);
      } else if (short > allowed) {
        report('chapter-missing', `${f.name}: has ${count} chapters, ${en.name} has ${enChapters}${allowed ? ` (${allowed} recorded as a known gap)` : ''}`);
        if (allowed > 0) seenChapterGaps.add(key);
      } else if (short < allowed) {
        report('chapter-stale', `KNOWN_CHAPTER_GAPS ${key} records ${allowed} missing chapter(s) but only ${short} are; ${short === 0 ? 'remove it' : 'lower it'}`);
        seenChapterGaps.add(key);
      } else if (allowed > 0) seenChapterGaps.add(key);

      const theirs = anchors(f);
      const known = (a) => (knownGaps[`${mode}:${a}`] ?? []).includes(locale);
      for (const a of enAnchors) {
        if (theirs.has(a)) continue;
        if (known(a)) seenGaps.add(`${mode}:${a}:${locale}`);
        else report('anchor', `${f.name}: missing anchor #${a} (present in ${en.name})`);
      }
      for (const a of theirs) {
        if (enAnchors.has(a)) continue;
        if (known(a)) seenGaps.add(`${mode}:${a}:${locale}`);
        else report('anchor', `${f.name}: has anchor #${a} the English edition doesn't`);
      }

      // Marker parity: the same statements per section, and a summary
      // wherever English has one (a translation follows the English text).
      // Every English section must also be a section here (its anchor on a
      // `##` or `###` heading), or its markers are never compared and the
      // shared reader cannot find it. A missing anchor is reported above.
      const ownSections = new Map(parsed.get(f.name).sections.map((s) => [s.anchor, s]));
      for (const e of enSections.values()) {
        if (!ownSections.has(e.anchor) && theirs.has(e.anchor)) {
          report('markers', `${f.name}: #${e.anchor} is not a section here (its anchor must sit on the line before a ## or ### heading, as in ${en.name})`);
        }
      }
      for (const s of ownSections.values()) {
        const e = enSections.get(s.anchor);
        if (!e) continue;
        if (e.statements.join(',') !== s.statements.join(',')) {
          report('markers', `${f.name}:${s.line}: #${s.anchor} names statements [${s.statements.join(', ')}], ${en.name} names [${e.statements.join(', ')}]`);
        }
        if ((e.summary === null) !== (s.summary === null)) {
          report('markers', `${f.name}:${s.line}: #${s.anchor} ${s.summary === null ? 'has no summary; ' + en.name + ' has one' : 'has a summary ' + en.name + ' does not'}`);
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
            report('lock', `${where}: the statement changed since the section was checked (lock ${entry}, record ${approved}); recheck the section in every language, then update the lock`);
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
  for (const [key, locales] of Object.entries(knownGaps)) {
    for (const locale of locales) {
      if (!seenGaps.has(`${key}:${locale}`)) report('anchor', `KNOWN_GAPS entry ${key}:${locale} no longer diverges; remove it`);
    }
  }
  for (const key of Object.keys(knownChapterGaps)) {
    if (!seenChapterGaps.has(key)) report('chapter-stale', `KNOWN_CHAPTER_GAPS entry ${key} no longer diverges; remove it`);
  }
  return { problems, notes };
}

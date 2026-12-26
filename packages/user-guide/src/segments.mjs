/**
 * A guide cut at its anchors, and the one rule for a section that is not
 * translated yet: IT IS ABSENT from the language's edition, and every
 * reader gets the English section in its place (`completeGuide`). A section
 * that is present translates the English as it stands, so the check still
 * refuses anything wrong with it.
 *
 * `english.lock.json` holds a hash of each English section as the present
 * translations were made from. When an English section changes,
 * `pnpm --filter @vaipakam/i18n sync-english` takes its translations out
 * and updates the lock; the check refuses a guide whose lock is behind.
 * The app's strings follow the same rule (`@vaipakam/i18n` followEnglish).
 */
import { guideFileName } from './sections.mjs';

const ANCHOR_LINE_RE = /^<a id="([^"]+)"><\/a>\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
/** The key of the text before the first anchor. */
export const PREAMBLE = '';

/**
 * Cut a guide at its anchor lines: `{ key, text }` per piece, the text
 * before the first anchor under `PREAMBLE`. Anchors inside fenced code are
 * text. Throws on an anchor used twice (the guide check refuses that too).
 */
export function segments(text) {
  const out = [{ key: PREAMBLE, lines: [] }];
  const seen = new Set();
  let fenced = false;
  for (const line of text.split('\n')) {
    if (FENCE_RE.test(line)) fenced = !fenced;
    const m = fenced ? null : ANCHOR_LINE_RE.exec(line);
    if (m) {
      if (seen.has(m[1])) throw new Error(`anchor #${m[1]} is used twice`);
      seen.add(m[1]);
      out.push({ key: m[1], lines: [] });
    }
    out[out.length - 1].lines.push(line);
  }
  return out
    .map((s) => ({ key: s.key, text: s.lines.join('\n').trim() }))
    .filter((s) => s.key !== PREAMBLE || s.text !== '');
}

/** Join segments back into a guide file. */
export function joinSegments(segs) {
  return segs.map((s) => s.text).join('\n\n') + '\n';
}

/** The English sections `translated` does not have yet, by key, in order. */
export function untranslatedKeys(english, translated) {
  const have = new Set(segments(translated).map((s) => s.key));
  return segments(english).filter((s) => !have.has(s.key)).map((s) => s.key);
}

/**
 * A language's edition as a reader gets it: every section of the English
 * edition, in its order, in the language where it is translated and in
 * English where it is not yet.
 */
export function completeGuide(english, translated) {
  if (untranslatedKeys(english, translated).length === 0) return translated;
  const own = new Map(segments(translated).map((s) => [s.key, s]));
  return joinSegments(segments(english).map((s) => own.get(s.key) ?? s));
}

/**
 * Every guide file as a reader gets it. `files` is keyed by a path that
 * ends in `<Mode>.<locale>.md`; the keys are kept.
 */
export function completeGuides(files) {
  const nameOf = (path) => guideFileName(path.split('/').pop());
  const english = new Map();
  for (const [path, text] of Object.entries(files)) {
    const n = nameOf(path);
    if (n?.locale === 'en') english.set(n.mode, text);
  }
  return Object.fromEntries(
    Object.entries(files).map(([path, text]) => {
      const n = nameOf(path);
      const en = n && n.locale !== 'en' ? english.get(n.mode) : undefined;
      return [path, en === undefined ? text : completeGuide(en, text)];
    }),
  );
}

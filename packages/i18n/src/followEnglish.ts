/**
 * The one rule for a string that is not translated yet: IT IS ABSENT from
 * the language's bundle, and the reader sees the English (i18next's
 * per-key fallback). A string that is present is a translation of the
 * English as it stands, so everything else a check finds wrong with it is
 * a real fault.
 *
 * `followEnglish` is what keeps that true when the English moves: it takes
 * out of a bundle every string whose English changed and every string the
 * English no longer has. The user guides follow the same rule section by
 * section (`packages/user-guide/src/segments.mjs`).
 */
import type { Bundle } from './bundleOps';

const isBranch = (v: unknown): v is Bundle =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The leaves of `now` whose value differs from the same leaf in `old`,
 * keeping the nesting. A leaf `old` lacks is not "changed" (a locale that
 * lacks it is caught as missing); an array is one leaf.
 */
export function changedLeaves(old: Bundle, now: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(now)) {
    if (!Object.hasOwn(old, key)) continue;
    const before = old[key];
    if (isBranch(value)) {
      if (!isBranch(before)) {
        out[key] = value; // a leaf became a section: all of it is new text
        continue;
      }
      const sub = changedLeaves(before, value);
      if (Object.keys(sub).length > 0) out[key] = sub;
    } else if (JSON.stringify(before) !== JSON.stringify(value)) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * `subject` less every key `source` does not have, in `subject`'s own
 * order (unlike `orderLike`, it reorders nothing, so the diff shows only
 * the removals).
 */
export function pruneTo(source: Bundle, subject: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(subject)) {
    if (!Object.hasOwn(source, key)) continue;
    const counterpart = source[key];
    out[key] = isBranch(value) && isBranch(counterpart) ? pruneTo(counterpart, value) : value;
  }
  return out;
}

/** `source` less every leaf `drop` holds (by path), with empty sections removed. */
export function withoutLeaves(source: Bundle, drop: Bundle): Bundle {
  const out: Bundle = {};
  for (const [key, value] of Object.entries(source)) {
    const d = Object.hasOwn(drop, key) ? drop[key] : undefined;
    if (d === undefined) {
      out[key] = value;
    } else if (isBranch(value) && isBranch(d)) {
      const sub = withoutLeaves(value, d);
      if (Object.keys(sub).length > 0) out[key] = sub;
    }
    // A leaf in `drop`, or a section `drop` holds as a leaf: removed.
  }
  return out;
}

/**
 * `bundle` after the English went from `before` to `after`: less the
 * strings whose English changed, and less those `after` no longer has.
 */
export function followEnglish(before: Bundle, after: Bundle, bundle: Bundle): Bundle {
  return pruneTo(after, withoutLeaves(bundle, changedLeaves(before, after)));
}

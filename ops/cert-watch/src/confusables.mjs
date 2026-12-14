/**
 * Unicode's confusables table (confusables.txt, Unicode Technical Standard
 * 39), reduced to what the look-alike rule needs: each NON-ASCII character
 * whose look-alike is made only of ASCII letters and digits, mapped to that
 * look-alike. ASCII characters are left to the rule's own sequences, and a
 * character that only looks like something outside ASCII cannot spell the
 * brand, so neither is kept.
 */

/** @returns {Map<string, string>} */
export function parseConfusables(text) {
  const map = new Map();
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/#.*/, '').trim();
    if (!line) continue;
    const [src, dst] = line.split(';').map((f) => f.trim());
    if (!src || !dst) continue;
    const from = String.fromCodePoint(...src.split(/\s+/).map((h) => parseInt(h, 16)));
    const to = String.fromCodePoint(...dst.split(/\s+/).map((h) => parseInt(h, 16)));
    if ([...from].length !== 1 || /^[\x00-\x7f]$/.test(from)) continue;
    if (!/^[A-Za-z0-9]+$/.test(to)) continue;
    map.set(from, to.toLowerCase());
  }
  if (map.size < 100) throw new Error(`confusables table too small (${map.size} entries): refusing it`);
  return map;
}

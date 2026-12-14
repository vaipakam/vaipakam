/**
 * The public suffix list, both its sections: the domain registries' own
 * suffixes and the private ones (hosting platforms whose customers each get
 * a name under one suffix, where a copy of a site is often put first). It
 * answers how many trailing labels of a name are its public suffix, by the
 * list's own algorithm: the longest matching rule wins, an exception rule
 * (`!`) beats a wildcard (`*`), and a name no rule matches has a one-label
 * suffix.
 */
import { domainToASCII } from 'node:url';

/** @returns {{suffixLength(labels: string[]): number, size: number}} */
export function parsePsl(text) {
  const rules = new Set();
  const wild = new Set();
  const exceptions = new Set();
  for (const raw of String(text).split('\n')) {
    const line = raw.trim().split(/\s/)[0];
    if (!line || line.startsWith('//')) continue;
    // The list writes internationalized suffixes in Unicode; names reach the
    // rule decoded, so keep both spellings.
    for (const form of new Set([line.toLowerCase(), toAscii(line)])) {
      if (form.startsWith('!')) exceptions.add(form.slice(1));
      else if (form.startsWith('*.')) wild.add(form.slice(2));
      else rules.add(form);
    }
  }
  const size = rules.size + wild.size + exceptions.size;
  if (size < 1000) throw new Error(`public suffix list too small (${size} rules): refusing it`);
  return {
    size,
    suffixLength(labels) {
      if (!labels.length) return 0;
      let best = 1;
      for (let i = labels.length - 1; i >= 0; i--) {
        const s = labels.slice(i).join('.');
        const n = labels.length - i;
        if (exceptions.has(s)) return n - 1;
        if (rules.has(s)) best = Math.max(best, n);
        if (i > 0 && wild.has(s)) best = Math.max(best, n + 1);
      }
      return Math.min(best, labels.length);
    },
  };
}

function toAscii(rule) {
  const bang = rule.startsWith('!') ? '!' : '';
  const body = bang ? rule.slice(1) : rule;
  const star = body.startsWith('*.') ? '*.' : '';
  const name = star ? body.slice(2) : body;
  return `${bang}${star}${(domainToASCII(name) || name).toLowerCase()}`;
}

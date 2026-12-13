/**
 * The look-alike rule of the certificate watch (#4460 part 3), as the card
 * states it. Pure: every input it needs (the confusables table, the public
 * suffix list, our own names) is passed in, so the live watch, the backtest
 * and the tests run the same code.
 *
 * For every DNS name on a certificate:
 *   1. lower-case it and decode an internationalized label (`xn--`);
 *   2. map each character to its Latin look-alike (Unicode's confusables
 *      table), then the common look-alike sequences (`rn`->m, `vv`->w,
 *      0->o, 1->l, 3->e, 4->a, 5->s), and remove hyphens;
 *   3. match where any label then contains the brand, or where the
 *      registrable label (the one before the public suffix) is within one
 *      edit of it (one letter added, removed or changed, or two neighbours
 *      swapped);
 *   4. leave out our own names: the official domains, their subdomains, and
 *      the look-alikes the owner registered in advance.
 */
import { domainToUnicode } from 'node:url';

export const BRAND = 'vaipakam';

/** The look-alike sequences of step 2, applied after the per-character map. */
const SEQUENCES = [
  ['rn', 'm'],
  ['vv', 'w'],
  ['0', 'o'],
  ['1', 'l'],
  ['3', 'e'],
  ['4', 'a'],
  ['5', 's'],
];

/** Step 1 for one name: lower-case, drop a wildcard label, decode `xn--`. */
export function decodeName(name) {
  let n = String(name).trim().toLowerCase().replace(/\.$/, '');
  if (n.startsWith('*.')) n = n.slice(2);
  if (!n) return '';
  const unicode = n.split('.').some((l) => l.startsWith('xn--')) ? domainToUnicode(n) : n;
  // domainToUnicode answers '' for a name it cannot decode; keep the raw form
  // then, so a malformed label is still matched on what it says.
  return (unicode || n).toLowerCase();
}

/** Step 2 for one label: confusables, then the sequences, then no hyphens. */
export function skeletonLabel(label, confusables) {
  let out = '';
  for (const ch of label.normalize('NFC')) out += confusables.get(ch) ?? ch;
  out = out.toLowerCase();
  for (const [from, to] of SEQUENCES) out = out.split(from).join(to);
  return out.replace(/-/g, '');
}

/**
 * Whether `a` is within one edit of `b`: one letter added, removed or
 * changed, or two neighbours swapped (optimal string alignment distance <= 1).
 */
export function withinOneEdit(a, b) {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  if (la === lb) {
    const diff = [];
    for (let i = 0; i < la; i++) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]];
  }
  const [s, l] = la < lb ? [a, b] : [b, a];
  let i = 0;
  while (i < s.length && s[i] === l[i]) i++;
  return s.slice(i) === l.slice(i + 1);
}

/**
 * The registrable domain of a decoded name and its registrable label, by the
 * public suffix list (`psl.suffixLength(labels)` gives how many trailing
 * labels are the public suffix). A name that is itself a public suffix has
 * neither.
 */
export function registrable(decoded, psl) {
  const labels = decoded.split('.').filter(Boolean);
  const n = psl.suffixLength(labels);
  if (labels.length <= n) return { domain: null, label: null };
  return { domain: labels.slice(-n - 1).join('.'), label: labels[labels.length - n - 1] };
}

/**
 * Whether a decoded name is one of ours (step 4). Our names are decoded the
 * same way first, so a pre-registered look-alike listed in its `xn--` form
 * matches the certificate name it decodes to.
 */
export function isOwn(decoded, ownDomains) {
  return ownDomains.some((raw) => {
    const d = decodeName(raw);
    return d && (decoded === d || decoded.endsWith(`.${d}`));
  });
}

/**
 * Steps 1 to 4 for one DNS name. Returns null for no match, else what
 * matched: the registrable domain the alert is keyed by, and the step.
 *
 * @param {string} name
 * @param {{confusables: Map<string,string>, psl: {suffixLength(labels: string[]): number}, ownDomains: string[], narrow?: boolean}} ctx
 */
export function matchName(name, ctx) {
  const decoded = decodeName(name);
  if (!decoded || isOwn(decoded, ctx.ownDomains)) return null;
  const { domain, label } = registrable(decoded, ctx.psl);
  const labels = decoded.split('.').filter(Boolean);
  const key = domain ?? decoded;
  if (labels.some((l) => skeletonLabel(l, ctx.confusables).includes(BRAND))) {
    return { name: decoded, domain: key, step: 'contains' };
  }
  const skeleton = label === null ? null : skeletonLabel(label, ctx.confusables);
  // The narrowing rule (README): with ctx.narrow, the one-edit step keeps
  // only labels of at least the brand's length, which drops the deletions.
  if (skeleton !== null && (!ctx.narrow || skeleton.length >= BRAND.length) && withinOneEdit(skeleton, BRAND)) {
    return { name: decoded, domain: key, step: 'one edit' };
  }
  return null;
}

/**
 * Every match on one certificate's names, one per registrable domain (a
 * certificate naming `a.copy.com` and `copy.com` is one finding).
 */
export function matchCertificate(names, ctx) {
  const byDomain = new Map();
  for (const n of names) {
    const m = matchName(n, ctx);
    if (m && !byDomain.has(m.domain)) byDomain.set(m.domain, m);
  }
  return [...byDomain.values()];
}

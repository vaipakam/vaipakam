/**
 * #4431 — the page the chain-only build serves, made from the hosted
 * `index.html` at build time (`vite.config.ts`).
 *
 *   - Every INLINE script is removed. The copy's policy allows scripts from
 *     its own files only, and the hosted page's inline scripts (theme and
 *     language bootstraps, the slow-boot message) read browser storage
 *     before the copy knows it may (`boot.ts` carries the slow-boot message).
 *   - The entry becomes `boot.ts`, which decides whether the copy starts
 *     before it loads the app.
 *
 * It refuses a page it cannot transform as stated (no entry, or an inline
 * script left behind), so a change to `index.html` cannot quietly ship a
 * copy that runs the hosted entry or an inline script.
 */
export const HOSTED_ENTRY = '/src/main.tsx';
export const CHAIN_ONLY_ENTRY = '/src/chainOnly/boot.ts';

/** A script element with no `src`: an inline script. */
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>\s*/gi;

export function chainOnlyHtml(html: string): string {
  const entryTag = `src="${HOSTED_ENTRY}"`;
  if (!html.includes(entryTag)) {
    throw new Error(`[chain-only] index.html has no ${HOSTED_ENTRY} entry to replace`);
  }
  // Remove inline scripts until none is left: one pass can join the halves
  // of a split tag (`<scr<script></script>ipt>`) into a new one.
  let stripped = html;
  for (let previous = ''; stripped !== previous; ) {
    previous = stripped;
    stripped = stripped.replace(INLINE_SCRIPT, '');
  }
  const out = stripped.replace(entryTag, `src="${CHAIN_ONLY_ENTRY}"`);
  const leftover = out.match(/<script\b[^>]*>/gi)?.filter((tag) => !/\bsrc=/.test(tag)) ?? [];
  if (leftover.length > 0) {
    throw new Error(`[chain-only] an inline script survived: ${leftover[0]}`);
  }
  return out;
}

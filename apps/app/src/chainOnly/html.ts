/**
 * #4431 — the page the chain-only build serves, made from the hosted
 * `index.html` at build time (`vite.config.ts`).
 *
 *   - Every INLINE script is removed. The copy's policy allows scripts from
 *     its own files only, and the hosted page's inline scripts (theme and
 *     language bootstraps) read browser storage before the copy knows it
 *     may, and its slow-boot script is replaced as below.
 *   - The slow-start notice is kept WITHOUT script: a stylesheet reveals
 *     it after the hosted page's 20 s, with a plain link that reloads the
 *     page. It must not depend on the boot module, because a gateway that
 *     serves the page and then stalls on the module is the case it is for.
 *     When the app mounts it replaces the splash, notice and all.
 *   - The entry becomes `boot.ts`, which decides whether the copy starts
 *     before it loads the app.
 *
 * It refuses a page it cannot transform as stated (no entry, no splash or
 * head to carry the notice, or an inline script left behind), so a change to `index.html` cannot quietly ship a
 * copy that runs the hosted entry or an inline script.
 */
export const HOSTED_ENTRY = '/src/main.tsx';
export const CHAIN_ONLY_ENTRY = '/src/chainOnly/boot.ts';

/** The hosted page's splash element, which the notice is added to. */
const SPLASH_OPEN = '<div id="boot-splash">';

/** After how long the notice shows: the hosted page's own 20 s. */
export const STALL_AFTER_S = 20;

/** The notice's text: fixed English, as the boot notices are (`bootCopy.ts`). */
export const STALL_TEXT = 'This is taking longer than it should — check your connection and reload.';
export const STALL_RELOAD = 'Reload';

/**
 * The notice, hidden until the stylesheet reveals it. `href=""` is the
 * page's own address, so following it reloads the page with no script.
 */
const STALL_NOTICE =
  `<div class="boot-stalled" role="status"><p class="boot-hint">${STALL_TEXT}</p>` +
  `<a class="boot-reload" href="">${STALL_RELOAD}</a></div>`;

/**
 * Reveals the notice and hides the spinner and "Starting up" line after
 * the wait. A zero-length animation with a delay is a timer in CSS alone;
 * the reduced-motion rule turns the spinner's spin off but not this.
 */
const STALL_STYLE = `<style>
      #boot-splash .boot-stalled { order: 1; display: flex; flex-direction: column; align-items: center; gap: 12px; visibility: hidden; animation: boot-stall-show 0s ${STALL_AFTER_S}s forwards; }
      #boot-splash .boot-stalled .boot-hint { opacity: 1; }
      #boot-splash .boot-stalled .boot-reload { text-decoration: none; }
      #boot-splash > .boot-spinner { animation: boot-spin 0.8s linear infinite, boot-stall-hide 0s ${STALL_AFTER_S}s forwards; }
      #boot-splash > .boot-hint { animation: boot-stall-hide 0s ${STALL_AFTER_S}s forwards; }
      @media (prefers-reduced-motion: reduce) { #boot-splash > .boot-spinner, #boot-splash > .boot-hint { animation: boot-stall-hide 0s ${STALL_AFTER_S}s forwards; } }
      @keyframes boot-stall-show { to { visibility: visible; } }
      @keyframes boot-stall-hide { to { visibility: hidden; } }
    </style>
`;

/** A script element with no `src`: an inline script. */
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)[^>]*>[\s\S]*?<\/script>\s*/gi;

export function chainOnlyHtml(html: string): string {
  const entryTag = `src="${HOSTED_ENTRY}"`;
  if (!html.includes(entryTag)) {
    throw new Error(`[chain-only] index.html has no ${HOSTED_ENTRY} entry to replace`);
  }
  // Removed until nothing more is removed: one pass can join the halves of
  // a split tag into a new inline script, and a second pass removes that.
  let stripped = html;
  for (let prev = ''; prev !== stripped; ) {
    prev = stripped;
    stripped = stripped.replace(INLINE_SCRIPT, '');
  }
  if (!stripped.includes(SPLASH_OPEN) || !stripped.includes('</head>')) {
    throw new Error('[chain-only] index.html has no boot splash or head to carry the slow-start notice');
  }
  const out = stripped
    .replace(entryTag, `src="${CHAIN_ONLY_ENTRY}"`)
    .replace(SPLASH_OPEN, `${SPLASH_OPEN}\n        ${STALL_NOTICE}`)
    .replace('</head>', `${STALL_STYLE}  </head>`);
  const leftover = out.match(/<script\b[^>]*>/gi)?.filter((tag) => !/\bsrc=/.test(tag)) ?? [];
  if (leftover.length > 0) {
    throw new Error(`[chain-only] an inline script survived: ${leftover[0]}`);
  }
  return out;
}

/**
 * #4431 — the page the chain-only build serves, made from the hosted
 * `index.html` at build time (`vite.config.ts`).
 *
 *   - Every INLINE script is removed. The copy's policy allows scripts from
 *     its own files only, and the hosted page's inline scripts (theme and
 *     language bootstraps, the slow-boot message) read browser storage
 *     before the copy knows it may.
 *   - The slow-boot message comes back WITHOUT a script: a notice in the
 *     splash, hidden by the page's own style until 20 s have passed, with a
 *     reload link. Like the hosted page's inline timer, it depends on no
 *     file that can fail to load, so a copy whose app never arrives still
 *     says so; a normal start replaces the splash long before.
 *   - The entry becomes `boot.ts`, which decides whether the copy starts
 *     before it loads the app.
 *
 * It refuses a page it cannot transform as stated (no entry, no splash to
 * carry the notice, or an inline script left behind), so a change to
 * `index.html` cannot quietly ship a copy that runs the hosted entry or an
 * inline script, or one that spins with no way out.
 */
import { BOOT_COPY } from './bootCopy';
export const HOSTED_ENTRY = '/src/main.tsx';
export const CHAIN_ONLY_ENTRY = '/src/chainOnly/boot.ts';

/** How long the splash may spin before it says so (the hosted page's 20 s). */
export const SLOW_BOOT_SECONDS = 20;

/** Where the slow-boot notice goes: after the splash's hint. */
const SPLASH_HINT = '<div class="boot-hint">Starting up…</div>';

/**
 * The style that keeps the notice hidden until the wait is over, then hides
 * the spinner and the hint and shows the notice. A discrete `visibility`
 * step at the end of a delayed animation needs no script; reduced motion
 * keeps the step (it is not motion) and drops only the spin.
 */
const SLOW_BOOT_STYLE = `
      #boot-splash .boot-slow { visibility: hidden; display: flex; flex-direction: column; align-items: center; gap: 12px; animation: boot-slow-show 0s ${SLOW_BOOT_SECONDS}s forwards; }
      #boot-splash .boot-slow .boot-hint { opacity: 1; }
      #boot-splash .boot-slow .boot-reload { text-decoration: none; }
      #boot-splash > .boot-spinner { animation: boot-spin 0.8s linear infinite, boot-slow-hide 0s ${SLOW_BOOT_SECONDS}s forwards; }
      #boot-splash > .boot-hint { animation: boot-slow-hide 0s ${SLOW_BOOT_SECONDS}s forwards; }
      @keyframes boot-slow-show { to { visibility: visible; } }
      @keyframes boot-slow-hide { to { visibility: hidden; } }
      @media (prefers-reduced-motion: reduce) {
        #boot-splash > .boot-spinner { animation: boot-slow-hide 0s ${SLOW_BOOT_SECONDS}s forwards; }
      }
    </style>`;

/** The notice itself: the hosted page's message, and a link that reloads. */
const SLOW_BOOT_NOTICE =
  `<div class="boot-slow" role="status"><div class="boot-hint">${BOOT_COPY.slowHint}</div>` +
  `<a class="boot-reload" href="">${BOOT_COPY.slowReload}</a></div>`;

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
  if (!stripped.includes(SPLASH_HINT) || !stripped.includes('</style>')) {
    throw new Error('[chain-only] index.html has no boot splash to carry the slow-start notice');
  }
  const out = stripped
    .replace(entryTag, `src="${CHAIN_ONLY_ENTRY}"`)
    .replace(SPLASH_HINT, `${SPLASH_HINT}\n        ${SLOW_BOOT_NOTICE}`)
    .replace('</style>', SLOW_BOOT_STYLE);
  const leftover = out.match(/<script\b[^>]*>/gi)?.filter((tag) => !/\bsrc=/.test(tag)) ?? [];
  if (leftover.length > 0) {
    throw new Error(`[chain-only] an inline script survived: ${leftover[0]}`);
  }
  return out;
}

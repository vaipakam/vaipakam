/**
 * #4431 — whether the chain-only copy may start where it was opened.
 *
 * The copy keeps state in the browser (remembered ids, the wallet relay
 * session). Browsers separate that state by ORIGIN, so the copy starts only
 * where it has an origin of its own, and decides that by a positive rule
 * (Security, 2026-12-16): it never tries to recognise a gateway and never
 * reads the content id.
 *
 *   - Served at the origin root (`/` or `/index.html`): a subdomain gateway,
 *     a local node or any host that gives the copy its own origin. Routes
 *     live in the hash, so the path is always the root here.
 *   - The `ipfs:` scheme (a browser with native IPFS support).
 *   - localhost, for a local node and for testing the build.
 *
 * Anywhere else (in practice `/ipfs/<cid>/` on a path gateway, which gives
 * every content id ONE origin, so other content there could read this
 * copy's storage) it does not start: it shows how to open the copy at its
 * own address, and touches no storage first.
 *
 * Inside a frame it never starts either. `frame-ancestors` cannot be set by
 * a meta policy, so the refusal is in code, and a frame whose top window
 * cannot even be read counts as framed.
 */

/** What the boot does with this page. */
export type StartVerdict = 'start' | 'framed' | 'not-own-origin';

/** The parts of `window.location` the rule reads. */
export interface PageLocation {
  protocol: string;
  hostname: string;
  pathname: string;
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
const ROOT_PATHS = new Set(['/', '/index.html']);

/** Whether this window is inside a frame. Unreadable counts as framed. */
export function isFramed(win: { readonly self: unknown; readonly top: unknown }): boolean {
  try {
    return win.top !== win.self;
  } catch {
    return true;
  }
}

/** The verdict for a page at `loc`, framed or not. */
export function startVerdict(loc: PageLocation, framed: boolean): StartVerdict {
  if (framed) return 'framed';
  if (loc.protocol === 'ipfs:') return 'start';
  if (LOCAL_HOSTS.has(loc.hostname.toLowerCase())) return 'start';
  if (ROOT_PATHS.has(loc.pathname)) return 'start';
  return 'not-own-origin';
}

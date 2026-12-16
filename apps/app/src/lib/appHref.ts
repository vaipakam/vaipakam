/**
 * #4431 — hrefs for in-app paths that do not go through the router.
 *
 * The hosted app routes on the path. The chain-only copy routes on the
 * hash, because the IPFS gateway that serves it has no SPA rewrite: the
 * route lives behind `#`, and the copy's own document is the URL without
 * its fragment (the start rule only runs it at its origin root, on the
 * ipfs scheme or on localhost).
 */
import { isChainOnlyBuild, type BuildEnv } from './endpoints';

interface DocLocation {
  origin: string;
  href: string;
}

/** The copy's document URL: `href` without its search and fragment. */
function documentUrl(loc: DocLocation): string {
  return loc.href.split('#')[0].split('?')[0];
}

/**
 * The href of an in-app path written as a plain anchor (a new-tab link).
 * In the copy it is the route behind `#`, relative to the page.
 */
export function appPathHref(path: string, env: BuildEnv = import.meta.env): string {
  return isChainOnlyBuild(env) ? `#${path}` : path;
}

/**
 * A full link to an in-app path (with its query), for a link the user
 * copies and opens elsewhere, such as the recovery request and proof
 * (Codex #4630 r1). In the copy the route and query sit behind `#`, where
 * the hash router reads them.
 */
export function appAbsoluteHref(
  pathWithQuery: string,
  env: BuildEnv = import.meta.env,
  loc: DocLocation = window.location,
): string {
  return isChainOnlyBuild(env) ? `${documentUrl(loc)}#${pathWithQuery}` : `${loc.origin}${pathWithQuery}`;
}

/**
 * The href of the way home from a screen rendered outside the router (the
 * outer error screen). It must load the document again, since nothing is
 * left to react to a fragment change (Codex #4630 r1): in the copy it is
 * the document URL with no fragment, which a browser loads afresh.
 */
export function appHomeHref(env: BuildEnv = import.meta.env, loc: DocLocation = window.location): string {
  return isChainOnlyBuild(env) ? documentUrl(loc) : '/';
}

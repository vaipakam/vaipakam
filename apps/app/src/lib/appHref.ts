/**
 * #4431 — the `href` for an in-app path written as a plain anchor (one that
 * must not go through the router, such as a new-tab link or the error
 * screen's way home, which renders outside it).
 *
 * The hosted app routes on the path, so the path is the href. The
 * chain-only copy routes on the hash, because the IPFS gateway that serves
 * it has no SPA rewrite: there the href is the path behind `#`, relative to
 * the page, so it stays under the copy's own /ipfs/<cid>/ address.
 */
import { isChainOnlyBuild, type BuildEnv } from './endpoints';

export function appPathHref(path: string, env: BuildEnv = import.meta.env): string {
  return isChainOnlyBuild(env) ? `#${path}` : path;
}

/**
 * #4431 — the chain-only copy's page policy.
 *
 * A gateway ignores the hosted app's `_headers`, so the copy carries its
 * Content-Security-Policy as a `<meta>` element, the FIRST element in
 * `<head>` (a policy applies only to what follows it). Directives are
 * Security's (2026-12-16):
 *
 *   - script-src 'self': no inline script (the build removes them,
 *     `html.ts`), no eval.
 *   - style-src 'self' plus the hash of each inline `<style>` the built
 *     page carries; never 'unsafe-inline'.
 *   - connect-src: the copy's own origin and exact https / wss origins,
 *     never a scheme or a wildcard (`chainOnlyConnectSources`).
 *   - frame-src 'none': the copy frames nothing.
 *   - worker-src 'none' (the copy registers no service worker), object-src
 *     'none', form-action 'none', base-uri 'self', img-src 'self' data:.
 *
 * `frame-ancestors` has no effect in a meta policy, so it is not written;
 * the boot refuses a frame in code (`startGate.ts`).
 */
import { createHash } from 'node:crypto';

/** One CSP source: the origin of `url`, refused unless https or wss. */
export function policyOrigin(url: string): string {
  const u = new URL(url);
  if (u.protocol !== 'https:' && u.protocol !== 'wss:') {
    throw new Error(`[chain-only csp] ${url} is not https or wss`);
  }
  return `${u.protocol}//${u.host}`;
}

/** The base64 sha256 of an inline style's text, as a CSP hash source. */
export function styleHash(text: string): string {
  return `'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`;
}

/** The policy, with `connect` reduced to exact origins. */
export function chainOnlyPolicy(opts: { connect: readonly string[]; styleHashes: readonly string[] }): string {
  const connect = [...new Set(opts.connect.map(policyOrigin))];
  return [
    "default-src 'none'",
    "script-src 'self'",
    ["style-src 'self'", ...opts.styleHashes].join(' '),
    "img-src 'self' data:",
    "font-src 'self'",
    "manifest-src 'self'",
    // 'self' is the copy's own origin, which serves only the copy's own
    // files (confirmed by Security, 2026-12-16).
    ["connect-src 'self'", ...connect].join(' '),
    // The copy frames nothing: browser wallets need no frame.
    "frame-src 'none'",
    "worker-src 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}

/** Each inline `<style>` element's text in `html`. */
export function inlineStyles(html: string): string[] {
  return [...html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)].map((m) => m[1]);
}

/** `html` with the policy as the first element of `<head>`. */
export function withPolicyMeta(html: string, policy: string): string {
  if (/http-equiv=["']?Content-Security-Policy/i.test(html)) {
    throw new Error('[chain-only csp] the page already carries a policy');
  }
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (!head) throw new Error('[chain-only csp] the page has no <head>');
  const at = head.index + head[0].length;
  const meta = `\n    <meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/g, '&quot;')}" />`;
  return html.slice(0, at) + meta + html.slice(at);
}

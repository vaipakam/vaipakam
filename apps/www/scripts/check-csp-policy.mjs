#!/usr/bin/env node
/**
 * #43 (ET-017) — the marketing site's Content-Security-Policy, checked
 * before a build.
 *
 * `public/_headers` carries the policy. Its `script-src` must be exactly
 * `'self'` plus the placeholder the build replaces with the hashes of the
 * built page's inline boot scripts, plus Google's tag host (#4389), no
 * script directive may carry an `unsafe` keyword, and the site may not be
 * framed. Its `connect-src` must be exactly `'self'` plus the placeholder
 * the build replaces with the indexer origin plus the Google Analytics
 * hosts, so no scheme source (`https:`) can creep back in; `img-src` may add
 * only the analytics hosts; and no other directive may name any
 * destination but the site itself. The analytics hosts are reached only
 * after the visitor's consent (`src/lib/analytics.ts`). And the
 * committed policy must complete against the real page and the default
 * origin: the boot script is found, and nothing of either placeholder is
 * left.
 *
 * What this cannot do is run the policy. No local step applies `_headers`;
 * the prerender checks every snapshot against the completed policy, and the
 * live check after a deploy reads the policy the host actually sends.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_INDEXER_ORIGIN } from '../src/lib/indexerOrigin.ts';
import {
  CONNECT_SOURCES_PLACEHOLDER,
  applyConnectSources,
  policyConnectSources,
} from '@vaipakam/lib/cspConnectSources';
import {
  SCRIPT_HASHES_PLACEHOLDER,
  applyScriptHashes,
  inlineScriptBodies,
  policyScriptSources,
  scriptHashSources,
} from '@vaipakam/lib/cspScriptHashes';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const headers = readFileSync(resolve(root, 'public', '_headers'), 'utf8');
const indexHtml = readFileSync(resolve(root, 'index.html'), 'utf8');

const problems = [];

/** Google Analytics (#4389): the tag host, and where the tag sends. Each
 *  directive below accepts exactly its list, in this order. */
const GA_TAG_HOST = 'https://www.googletagmanager.com';
const GA_SCRIPT = [GA_TAG_HOST];
const GA_CONNECT = [
  'https://*.google-analytics.com',
  'https://*.analytics.google.com',
  GA_TAG_HOST,
];
const GA_IMG = ['https://*.google-analytics.com', GA_TAG_HOST];

/** Every directive of the one policy line, by name. */
const line = headers
  .split('\n')
  .map((l) => l.trim())
  .find((l) => l.startsWith('Content-Security-Policy:'));
const directives = new Map();
for (const part of (line ?? '').slice('Content-Security-Policy:'.length).split(';')) {
  const [name, ...values] = part.trim().split(/\s+/);
  if (name) directives.set(name, values);
}

const scriptSrc = policyScriptSources(headers);
const expectedScript = ["'self'", SCRIPT_HASHES_PLACEHOLDER, ...GA_SCRIPT];
if (JSON.stringify(scriptSrc) !== JSON.stringify(expectedScript)) {
  problems.push(`script-src must be exactly ${expectedScript.join(' ')}; found ${scriptSrc.join(' ')}`);
}
for (const [name, values] of directives) {
  if (!name.startsWith('script-src')) continue;
  const unsafe = values.filter((v) => /unsafe/i.test(v));
  if (unsafe.length > 0) problems.push(`${name} carries ${unsafe.join(' ')}`);
}
const connectSrc = policyConnectSources(headers);
const expectedConnect = ["'self'", CONNECT_SOURCES_PLACEHOLDER, ...GA_CONNECT];
if (JSON.stringify(connectSrc) !== JSON.stringify(expectedConnect)) {
  problems.push(`connect-src must be exactly ${expectedConnect.join(' ')}; found ${connectSrc.join(' ')}`);
}
const expectedImg = ["'self'", 'data:', 'blob:', ...GA_IMG];
const imgSrc = directives.get('img-src') ?? [];
if (JSON.stringify(imgSrc) !== JSON.stringify(expectedImg)) {
  problems.push(`img-src must be exactly ${expectedImg.join(' ')}; found ${imgSrc.join(' ')}`);
}
// The whole policy names no destination but the site itself, the build's
// indexer (connect-src) and the analytics hosts (script-src, connect-src,
// img-src, each checked exactly above): no other directive may carry a
// host or a scheme source (`https:`), so an image, font, frame or media
// request cannot carry what a script read to another host either. `data:`
// and `blob:` stay on the page.
const LOCAL_SOURCES = new Set(["'self'", "'none'", 'data:', 'blob:', "'unsafe-inline'"]);
for (const [name, values] of directives) {
  if (name === 'script-src' || name === 'connect-src' || name === 'img-src') continue;
  const remote = values.filter((v) => !LOCAL_SOURCES.has(v));
  if (remote.length > 0) problems.push(`${name} may name only the site itself; found ${remote.join(' ')}`);
}
if (JSON.stringify(directives.get('frame-ancestors')) !== JSON.stringify(["'none'"])) {
  problems.push(`frame-ancestors must be 'none'; found ${(directives.get('frame-ancestors') ?? []).join(' ')}`);
}

// Calibration against the real page: the theme and language boot script is
// found. An extractor that stopped finding it would produce an empty hash
// list and a policy that blocks it.
const bodies = inlineScriptBodies(indexHtml);
if (bodies.length !== 1 || !bodies[0].includes('vaipakam_lang')) {
  problems.push(
    `expected one inline boot script (theme, language) in index.html; found ${bodies.length}`,
  );
}
try {
  const built = applyConnectSources(
    applyScriptHashes(headers, scriptHashSources(indexHtml)),
    [DEFAULT_INDEXER_ORIGIN],
  );
  if (built.includes(SCRIPT_HASHES_PLACEHOLDER) || built.includes(CONNECT_SOURCES_PLACEHOLDER)) {
    problems.push('the completed policy still carries a placeholder');
  }
} catch (err) {
  problems.push(err.message);
}

if (problems.length > 0) {
  for (const p of problems) console.error(`[csp-policy] ${p}`);
  process.exit(1);
}
console.log(
  `[csp-policy] ok: scripts 'self' plus ${bodies.length} boot-script hash and the Google tag host, no unsafe keyword;` +
    ` connect 'self' plus the build's indexer origin and the analytics hosts; images the site and the analytics hosts;` +
    ` every other directive the site itself; not frameable`,
);

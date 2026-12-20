#!/usr/bin/env node
/**
 * #4431 — checks a BUILT chain-only copy (`VITE_BUILD_MODE=chain-only vite
 * build`) against the conditions Security set on 2026-12-16, and fails on
 * any miss:
 *
 *   1. The page: one policy, as a `<meta>` that is the first element of
 *      `<head>`, with no 'unsafe-inline', 'unsafe-eval' or wildcard source;
 *      no inline script; and none of the Cloudflare host's files
 *      (`_headers`, `_headers.base`, `_redirects`), which a gateway would
 *      serve as plain files.
 *   2. The bundle: no chunk creates a style element (createElement or
 *      createElementNS) or sets style from a string (setAttribute('style'),
 *      or markup carrying <style>), except
 *      React's own hoistable-style path in the React vendor chunk, which
 *      runs only for a <style precedence> element (the app's source has
 *      none, and this check refuses one). No address of our services.
 *      A text scan cannot see a "style" name that minification passed
 *      through a variable; the backstop for that is step 3, which loads
 *      every route the copy serves under the real policy, where any such
 *      write is a policy violation.
 *   3. In a browser, under the copy's real policy, served from its own
 *      origin: every route in the app's router loads (read from
 *      src/App.tsx, parameters filled with sample values), the wallet list opens, a mock wallet
 *      announced through EIP-6963 connects, and no policy violation or
 *      policy console error happens. It prints every origin the page
 *      reached.
 *
 * Usage: node scripts/check-chain-only-copy.mjs <dist-dir> [--no-browser]
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = process.argv[2];
const noBrowser = process.argv.includes('--no-browser');
if (!dist || !fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('usage: check-chain-only-copy.mjs <dist-dir> [--no-browser]');
  process.exit(2);
}
const problems = [];
const fail = (msg) => problems.push(msg);

// ── 1. The page ──────────────────────────────────────────────────────────
const html = fs.readFileSync(path.join(dist, 'index.html'), 'utf8');
const policies = [...html.matchAll(/<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]*)"/gi)];
if (policies.length !== 1) fail(`index.html carries ${policies.length} policies, not 1`);
const policy = (policies[0]?.[1] ?? '').replace(/&quot;/g, '"');
const firstInHead = /<head[^>]*>\s*<([a-z]+)([^>]*)>/i.exec(html);
if (!firstInHead || firstInHead[1].toLowerCase() !== 'meta' || !/Content-Security-Policy/i.test(firstInHead[2])) {
  fail('the policy is not the first element of <head>');
}
for (const banned of ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", ' * ', ' https: ', ' wss: ', ' data: blob:']) {
  if (` ${policy} `.includes(banned)) fail(`the policy carries ${banned.trim()}`);
}
for (const d of ["script-src 'self'", "worker-src 'none'", "object-src 'none'", "form-action 'none'", "base-uri 'self'", "img-src 'self' data:"]) {
  if (!policy.includes(d)) fail(`the policy lacks "${d}"`);
}
for (const hostFile of ['_headers', '_headers.base', '_redirects']) {
  if (fs.existsSync(path.join(dist, hostFile))) fail(`the copy carries the host file ${hostFile}`);
}
for (const tag of html.match(/<script\b[^>]*>/gi) ?? []) {
  if (!/\bsrc=/.test(tag)) fail(`index.html carries an inline script: ${tag}`);
}
// Every inline <style> block of the BUILT page must be allowed by its hash,
// recomputed here from the bytes the browser will hash, independently of
// the build's own policy step: a plugin running after the policy is written
// could change a style the policy no longer matches, and a blocked splash
// style is silent until a user sees an unstyled page. A style element the
// pattern below cannot read (an unclosed tag) is a failure too.
const styleSrc = (/(?:^|;)\s*style-src\s+([^;]*)/.exec(policy)?.[1] ?? '').trim().split(/\s+/);
const styleBlocks = [...html.matchAll(/<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi)];
const styleOpenings = html.match(/<style\b/gi)?.length ?? 0;
if (styleOpenings !== styleBlocks.length) fail(`index.html has ${styleOpenings} <style> tags but ${styleBlocks.length} closed blocks`);
for (const [, body] of styleBlocks) {
  const hash = `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;
  if (!styleSrc.includes(hash)) fail(`an inline <style> block's hash ${hash} is not in the policy's style-src`);
}

// ── 2. The bundle ────────────────────────────────────────────────────────
const STYLE_WRITES = [
  /createElement\(\s*[`'"]style[`'"]\s*\)/g,
  /createElementNS\(\s*[^,]{1,80},\s*[`'"]style[`'"]\s*\)/g,
  /setAttribute\(\s*[`'"]style[`'"]/g,
  /(?:innerHTML|outerHTML|insertAdjacentHTML)[^;]{0,200}<style/g,
];
const SERVICE_HOST = /https?:\/\/[a-z0-9.-]*(?:indexer|agent|rpc)[a-z0-9.-]*\.vaipakam\.com/gi;
const assets = path.join(dist, 'assets');
for (const file of fs.readdirSync(assets).filter((f) => f.endsWith('.js'))) {
  const text = fs.readFileSync(path.join(assets, file), 'utf8');
  for (const re of STYLE_WRITES) {
    for (const m of text.matchAll(re)) {
      const around = text.slice(Math.max(0, m.index - 300), m.index + 300);
      const reactHoistable = file.startsWith('react-vendor-') && around.includes('precedence');
      if (!reactHoistable) fail(`${file} writes style at runtime: …${text.slice(m.index - 60, m.index + 60)}…`);
    }
  }
  for (const m of text.matchAll(SERVICE_HOST)) fail(`${file} names a service of ours: ${m[0]}`);
}
const srcDir = fileURLToPath(new URL('../src', import.meta.url));
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
for (const f of walk(srcDir).filter((f) => f.endsWith('.tsx'))) {
  if (/<style[^>]*\bprecedence=/.test(fs.readFileSync(f, 'utf8'))) {
    fail(`${path.relative(srcDir, f)} renders <style precedence>, which React injects at runtime`);
  }
}

// ── 3. In a browser ──────────────────────────────────────────────────────
const ORIGIN = 'https://bafytest.ipfs.gw.test';
/**
 * Every route the copy's router serves, read from src/App.tsx, with sample
 * values for parameters. Catch-alls (`*`, `:locale/*`, `/app/*`) are
 * covered by the plain routes they fall back to.
 */
const SAMPLE = { loanId: '1', address: '0x1111111111111111111111111111111111111111', chainId: '84532', tokenId: '1', offerId: '1', subpage: 'repay', version: 'v1' };
const appSource = fs.readFileSync(fileURLToPath(new URL('../src/App.tsx', import.meta.url)), 'utf8');
const ROUTES = [
  ...new Set(
    [...appSource.matchAll(/\bpath="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((p) => p.startsWith('/') && !p.includes('*'))
      .map((p) => p.replace(/:([A-Za-z]+)/g, (_, k) => {
        if (!(k in SAMPLE)) throw new Error(`no sample value for route parameter :${k}`);
        return SAMPLE[k];
      })),
  ),
].map((p) => (p === '/' ? '/' : `/#${p}`));
if (ROUTES.length < 20) throw new Error(`read only ${ROUTES.length} routes from src/App.tsx`);
const MOCK_ADDRESS = '0x1111111111111111111111111111111111111111';

async function browserCheck() {
  const { chromium } = await loadChromium();
  // CHROMIUM_PATH points at a browser binary when the installed Playwright
  // has no matching download (a pinned image, a cloud session).
  const browser = await chromium.launch(
    process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  );
  const ctx = await browser.newContext();
  const reached = new Set();
  await ctx.addInitScript(({ address }) => {
    window.__violations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
    // A mock wallet, announced the EIP-6963 way only (no window.ethereum).
    // Like a real wallet, it shares no account until the page asks and
    // the user agrees (eth_requestAccounts), so the check drives the
    // copy's own connect step instead of a silent reconnect.
    let granted = false;
    const provider = {
      request: async ({ method }) => {
        if (method === 'eth_requestAccounts') { granted = true; return [address]; }
        if (method === 'eth_accounts') return granted ? [address] : [];
        if (method === 'eth_chainId') return '0x14a34';
        // Reads the copy sends to the wallet first (#4431 ruling A). A real
        // wallet answers every one of these, so the mock does too: a read it
        // refused would go to a public endpoint and the screen would rightly
        // say so, which is not the state this step checks.
        const READS = {
          eth_blockNumber: () => '0x1',
          eth_getBalance: () => '0x1',
          eth_call: () => '0x',
          eth_getCode: () => '0x',
          eth_getBlockByNumber: () => ({
            number: '0x1',
            hash: `0x${'11'.repeat(32)}`,
            parentHash: `0x${'00'.repeat(32)}`,
            timestamp: '0x1',
            gasLimit: '0x1c9c380',
            gasUsed: '0x0',
            baseFeePerGas: '0x1',
            transactions: [],
          }),
        };
        if (method in READS) {
          window.__walletReads = (window.__walletReads ?? 0) + 1;
          return READS[method]();
        }
        if (method === 'wallet_switchEthereumChain') return null;
        if (method === 'wallet_requestPermissions' || method === 'wallet_getPermissions') return [{ parentCapability: 'eth_accounts' }];
        throw Object.assign(new Error(`mock wallet: ${method}`), { code: 4200 });
      },
      on: () => {},
      removeListener: () => {},
    };
    const info = {
      uuid: '00000000-0000-4000-8000-000000000001',
      name: 'Mock Wallet',
      icon: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxIDEiLz4=',
      rdns: 'test.mock.wallet',
    };
    const announce = () =>
      window.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }));
    window.addEventListener('eip6963:requestProvider', announce);
    announce();
  }, { address: MOCK_ADDRESS });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    reached.add(u.origin);
    if (u.origin !== ORIGIN) {
      // Chain reads: answer every call empty, so pages render their own
      // unknown and empty states. Only the origin is recorded.
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{"jsonrpc":"2.0","id":1,"result":"0x"}' });
    }
    let p = u.pathname.endsWith('/') ? `${u.pathname}index.html` : u.pathname;
    const f = path.join(dist, p);
    if (!fs.existsSync(f)) return route.fulfill({ status: 404, body: '' });
    const types = { '.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
    return route.fulfill({ status: 200, body: fs.readFileSync(f), contentType: types[path.extname(f)] ?? 'application/octet-stream' });
  });
  const page = await ctx.newPage();
  const consoleCsp = [];
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) consoleCsp.push(m.text().slice(0, 200));
  });
  page.on('pageerror', (e) => consoleCsp.push(`page error: ${e.message.slice(0, 200)}`));
  // Routes the router sends elsewhere (the old marketing pages): they
  // leave the copy, so they are listed and the walk comes back.
  const leaves = [];
  // The only routes that may leave the copy: the old marketing pages'
  // redirects. Any other outbound navigation fails the check.
  const MAY_LEAVE = new Set(['/#/protocol-console/docs', '/#/admin/docs']);
  for (const r of ROUTES) {
    await page.goto(ORIGIN + r);
    await page.waitForTimeout(800);
    if (new URL(page.url()).origin !== ORIGIN) {
      leaves.push(`${r} -> ${new URL(page.url()).origin}`);
      if (!MAY_LEAVE.has(r)) fail(`${r} leaves the copy for ${new URL(page.url()).origin}`);
      continue;
    }
    for (const v of await page.evaluate(() => window.__violations.splice(0))) fail(`policy violation on ${r}: ${v}`);
  }
  // Ruling C: the copy's own Terms page shows the newest registered text,
  // with the fingerprint the registry (and so the chain) records for it.
  {
    const registry = fs.readFileSync(new URL('../../www/src/pages/terms/versions.ts', import.meta.url), 'utf8');
    const entries = [...registry.matchAll(/version:\s*(\d+),\s*effective:\s*'[0-9-]+',\s*canonicalMdKeccak256:\s*'(0x[0-9a-fA-F]{64})'/g)];
    const newest = entries.sort((x, y) => Number(y[1]) - Number(x[1]))[0];
    if (!newest) fail('no Terms version registered');
    else {
      await page.goto(ORIGIN + '/#/terms');
      await page.waitForTimeout(800);
      const shown = ((await page.getByTestId('copy-terms-hash').textContent().catch(() => null)) ?? '').trim();
      if (shown.toLowerCase() !== newest[2].toLowerCase()) fail(`the Terms page shows ${shown || 'no fingerprint'}, registered v${newest[1]} is ${newest[2]}`);
    }
  }
  await page.goto(ORIGIN + '/');
  await page.waitForTimeout(800);
  if ((await page.getByTestId('chain-only-banner').count()) === 0) fail('the disclosure line is missing');
  try {
    await page.getByRole('button', { name: /connect wallet/i }).first().click({ timeout: 15_000 });
    await page.getByRole('button', { name: /Mock Wallet/ }).click({ timeout: 15_000 });
    await page.waitForTimeout(1500);
    const connected = await page.locator(`[data-address="${MOCK_ADDRESS}" i]`).count();
    if (connected === 0) fail('the mock EIP-6963 wallet did not connect');
    // Connected on the network the copy reads, its reads now go to the
    // wallet first, and the screen says so.
    await page.goto(ORIGIN + '/#/positions');
    await page.waitForTimeout(2000);
    const walletReads = await page.evaluate(() => window.__walletReads ?? 0);
    if (walletReads === 0) fail('no read went to the connected wallet');
    const readsLine = (await page.getByTestId('chain-only-reads').textContent()) ?? '';
    if (!/your wallet first/.test(readsLine)) fail(`the read-source line does not name the wallet: ${readsLine}`);
  } catch (e) {
    fail(`wallet connect step: ${String(e.message ?? e).split('\n')[0]}`);
    if (process.env.CHECK_SHOT) await page.screenshot({ path: process.env.CHECK_SHOT, fullPage: true });
  }
  const violations = await page.evaluate(() => window.__violations);
  for (const v of violations) fail(`policy violation: ${v}`);
  for (const c of consoleCsp) fail(`console: ${c}`);
  await browser.close();
  console.log(`[chain-only] ${ROUTES.length} routes walked; routes that leave the copy:\n  ${leaves.join('\n  ') || '(none)'}`);
  console.log(`[chain-only] origins the page reached:\n  ${[...reached].sort().join('\n  ')}`);
}

if (!noBrowser) await browserCheck();
if (problems.length > 0) {
  console.error(`[chain-only] FAILED\n  - ${problems.join('\n  - ')}`);
  process.exit(1);
}
console.log('[chain-only] OK — page, bundle' + (noBrowser ? '' : ' and browser') + ' checks passed');

/**
 * Loads Playwright's chromium: the workspace's `@playwright/test` first,
 * then a globally installed `playwright` (the CI image and cloud sessions
 * ship one), resolved through CommonJS so a global install is found.
 */
async function loadChromium() {
  try {
    return await import('@playwright/test');
  } catch {
    const { createRequire } = await import('node:module');
    return createRequire(import.meta.url)('playwright');
  }
}

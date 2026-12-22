#!/usr/bin/env node
/**
 * What a first visit to alpha05 downloads, measured from a built `dist`
 * (#4443).
 *
 * The first screen loads the scripts and stylesheets `index.html` names
 * (its module script, its modulepreload links and its stylesheet links);
 * everything else arrives with the page that needs it. This prints each of
 * those files and their total, raw, gzip and brotli, and the contract ABI
 * chunks the build holds (the shared error and event list, the Diamond's
 * whole ABI, and any other chunk whose name has "abi" as a word of its own,
 * see `isAbiChunk`), whether the first
 * screen loads them or not. A facet's own ABI travels inside the chunk of the
 * code that reads it, so the ABI literals inside each other first-screen file
 * are measured too (`inlineAbi`): what the first screen pays for ABIs is the
 * named first-screen chunks plus those.
 *
 *   node scripts/measure-first-load.mjs [distDir] [--json]
 *
 * distDir defaults to `dist`. With --json it prints one JSON object instead
 * of the table, for a budget check or a before/after comparison.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync, brotliCompressSync, constants } from 'node:zlib';

const args = process.argv.slice(2);
const json = args.includes('--json');
const dist = resolve(args.find((a) => !a.startsWith('--')) ?? 'dist');

/** Raw, gzip (level 9) and brotli (quality 11) sizes of one file, in bytes. */
export function sizes(buf) {
  return {
    raw: buf.length,
    gzip: gzipSync(buf, { level: 9 }).length,
    brotli: brotliCompressSync(buf, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
  };
}

/** The asset paths `index.html` loads on the first screen, in page order. */
export function firstLoadAssets(html) {
  const out = [];
  const tag = /<(script|link)\b([^>]*)>/gi;
  for (const [, kind, attrs] of html.matchAll(tag)) {
    const attr = (n) => new RegExp(`\\b${n}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs)?.[1];
    if (kind.toLowerCase() === 'script') {
      const src = attr('src');
      if (src && attr('type') === 'module') out.push(src);
    } else {
      const rel = attr('rel');
      const href = attr('href');
      if (href && (rel === 'modulepreload' || rel === 'stylesheet') && href.startsWith('/assets/')) out.push(href);
    }
  }
  return [...new Set(out)];
}

/** Every ABI array literal the bundler wrote into a chunk: each facet module
 *  compiles to `JSON.parse(`[{"type":"function",...}]`)`. */
const ABI_LITERAL = /JSON\.parse\(`(\[\{"type":"(?:function|error|event|constructor|fallback|receive)"[^`]*\])`\)/g;

/** Whether a built file is a named ABI chunk (`abi-shared-<hash>.js`,
 * `abi-diamond-<hash>.js`): "abi" as a word of the file name, never as
 * letters inside another word. A bare substring test also took
 * `CapabilityContext-<hash>.js` ("Cap-abi-lity"), and so counted the whole
 * capability service as ABI bytes (#4595). */
export function isAbiChunk(file) {
  const base = file.split('/').pop();
  return /(^|[-_.])abi([-_.]|$)/i.test(base);
}

/** The ABI literals of one chunk, joined, or null when it has none. */
export function inlineAbiText(code) {
  const found = [...code.matchAll(ABI_LITERAL)].map((m) => m[1]);
  return found.length === 0 ? null : found.join('');
}

function add(a, b) {
  return { raw: a.raw + b.raw, gzip: a.gzip + b.gzip, brotli: a.brotli + b.brotli };
}

function main() {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const first = firstLoadAssets(html).map((href) => {
    const file = href.replace(/^\//, '');
    return { file, ...sizes(readFileSync(join(dist, file))) };
  });
  const firstSet = new Set(first.map((f) => f.file));
  const abi = readdirSync(join(dist, 'assets'))
    .filter((f) => f.endsWith('.js') && isAbiChunk(f))
    .sort()
    .map((f) => {
      const file = `assets/${f}`;
      return { file, firstLoad: firstSet.has(file), ...sizes(readFileSync(join(dist, file))) };
    });
  const inline = first
    .filter((f) => f.file.endsWith('.js') && !isAbiChunk(f.file))
    .flatMap((f) => {
      const text = inlineAbiText(readFileSync(join(dist, f.file), 'utf8'));
      return text === null ? [] : [{ file: f.file, ...sizes(Buffer.from(text)) }];
    });
  const total = first.reduce(add, { raw: 0, gzip: 0, brotli: 0 });
  if (json) {
    console.log(JSON.stringify({ firstLoad: { files: first, total }, abiChunks: abi, inlineAbi: inline }, null, 2));
    return;
  }
  const kb = (n) => (n / 1024).toFixed(1).padStart(9);
  const row = (name, s) => `${name.padEnd(48)}${kb(s.raw)}${kb(s.gzip)}${kb(s.brotli)}`;
  console.log(`${'first load (kB)'.padEnd(48)}${'raw'.padStart(9)}${'gzip'.padStart(9)}${'brotli'.padStart(9)}`);
  for (const f of first) console.log(row(f.file, f));
  console.log(row('TOTAL', total));
  console.log('\ncontract ABI chunks (kB)');
  for (const f of abi) console.log(row(`${f.file}${f.firstLoad ? ' (first load)' : ''}`, f));
  console.log('\nABI literals inside other first-load files (kB)');
  for (const f of inline) console.log(row(f.file, f));
}

if (import.meta.url === `file://${process.argv[1]}`) main();

#!/usr/bin/env node
/**
 * The search for secrets before anything is uploaded (#5225).
 *
 * Everything a GitHub run uploads is public: the save of a rehearsal, its logs,
 * the build, the verdict. The logs pass a redactor while they are written, but
 * a redactor only covers the text that goes through it. This check looks at the
 * files themselves, last, whatever wrote them, and refuses the upload when one
 * of them holds a secret value.
 *
 *   node script/upload-check.mjs [--need NAME]... [--no-secret-here] <file or folder>...
 *
 * The values come from the environment: every name matching a
 * pattern `deploy-inputs.json` lists under `secrets`, every name that reads like a secret (`…_RPC_URL`, `…_KEY`,
 * `…_TOKEN`, …), and every `--need` name, which must be set. A run that finds
 * no value at all is refused, because the secrets were probably left out by
 * mistake. `--no-secret-here` says that this job is given none on purpose; a
 * value that is there all the same is still searched for.
 *
 * Each value is searched for as written and in the forms text usually takes on
 * the way to a file: URL-encoded, JSON-escaped, base64 at each of its three
 * alignments (plain and URL-safe alphabet), and hex. Of a URL, the parts that
 * carry the provider key (path segments, query values, user info) are searched
 * for alone too, because an error message may print only those. A part that is
 * only a network's name is not one of them.
 *
 * What it cannot read it refuses: a symbolic link, an archive or compressed
 * file it has no reader for, a secret too short to search for. It never prints
 * a value, only the secret's name, the file and the form it was found in.
 *
 * Exit: 0 clean, 1 refused, 2 wrong use (nothing to search for, nothing to
 * search in).
 */
import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { globToRe, readInputs } from './rehearsal-inputs.mjs';

const SECRET_NAME = /(RPC|RPC_URLS?|KEY|KEY_ID|TOKEN|SECRET|PASSWORD|MNEMONIC)$/;
/** Shorter values turn up by chance, so a hit would mean nothing. */
const MIN_LENGTH = 12;
/** A part of a URL shorter than this is a word such as `mainnet`, not a key. */
const MIN_URL_PART = 16;
/**
 * Providers put the network's name in the address (`…/arbitrum-sepolia/<key>`),
 * and that name is in many public files. A part made of these words alone is a
 * name whatever its length; any other word in it keeps it a key.
 */
const NETWORK_WORDS = new Set('arbitrum base bnb bsc chain eth ethereum amoy goerli mainnet nova one op optimism polygon rpc sepolia smart testnet'.split(' '));
const isNetworkName = (part) => part.split(/[-_]/).every((w) => NETWORK_WORDS.has(w));

/** A key pinned to zero for a rehearsal is no secret, and is in every file. */
const isZero = (v) => /^(0x)?0*$/.test(v);

/**
 * The values to search for: `{ values: [[name, value]], problems: [text] }`.
 * An empty or zero value is left out unless it was asked for by name.
 */
export function collectSecrets(env, { listed = [], need = [] } = {}) {
  const values = [];
  const problems = [];
  const res = listed.map((e) => globToRe(e.pattern));
  const wanted = new Set(need);
  const names = new Set([...need, ...Object.keys(env).filter((n) => SECRET_NAME.test(n) || res.some((re) => re.test(n)))]);
  for (const name of [...names].sort()) {
    const value = (env[name] ?? '').trim();
    if (isZero(value)) {
      if (wanted.has(name)) problems.push(`${name} is not set, so nothing can be searched for it`);
      continue;
    }
    if (/^[./~]/.test(value) && !wanted.has(name)) continue; // a path to a key file, not a key
    if (value.length < MIN_LENGTH) {
      problems.push(`${name} is too short to search for (${MIN_LENGTH} characters at least)`);
      continue;
    }
    values.push([name, value]);
  }
  return { values, problems };
}

/** The value itself and, of each URL in it, the parts that can carry a key. */
function pieces(value) {
  const out = new Map([[value, 'as written']]);
  for (const one of value.split(/[\s,]+/)) {
    if (one.length >= MIN_LENGTH && !out.has(one)) out.set(one, 'one of its entries');
    const at = one.search(/(https?|wss?):\/\//);
    if (at < 0) continue;
    let url;
    try {
      url = new URL(one.slice(at));
    } catch {
      continue;
    }
    const parts = [...url.pathname.split('/'), ...[...url.searchParams.values()], url.username, url.password];
    // A provider key may also be the first label of the host name.
    parts.push(...url.hostname.split('.'));
    for (const p of parts) if (p.length >= MIN_URL_PART && !isNetworkName(p) && !out.has(p)) out.set(p, 'the key part of its URL');
  }
  return out;
}

/**
 * Base64 of a text depends on where it starts in the bytes around it. For each
 * of the three alignments, the characters that the neighbours cannot change.
 */
function base64Forms(text) {
  const raw = Buffer.from(text, 'utf8');
  const forms = [];
  for (let lead = 0; lead < 3; lead++) {
    const all = Buffer.concat([Buffer.alloc(lead), raw]).toString('base64').replace(/=+$/, '');
    const skip = [0, 2, 3][lead];
    const tail = (lead + raw.length) % 3 === 0 ? 0 : 1;
    forms.push(all.slice(skip, all.length - tail));
  }
  return forms;
}

/** Every byte pattern to look for: `[{ name, form, bytes, fold }]`. */
export function patterns(values) {
  const out = [];
  const seen = new Set();
  const add = (name, form, text, fold = false) => {
    const key = `${fold}:${text}`;
    if (text.length < MIN_LENGTH || seen.has(key)) return;
    seen.add(key);
    out.push({ name, form, bytes: Buffer.from(text, 'utf8'), fold });
  };
  for (const [name, value] of values) {
    for (const [piece, what] of pieces(value)) {
      const hexKey = /^(0x)?[0-9a-fA-F]{32,}$/.test(piece);
      // Hex means the same in either case, with or without its prefix.
      if (hexKey) add(name, what, piece.replace(/^0x/, '').toLowerCase(), true);
      else add(name, what, piece);
      add(name, `${what}, URL-encoded`, encodeURIComponent(piece));
      add(name, `${what}, URL-encoded`, encodeURIComponent(piece).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase()));
      // JSON always escapes quotes, backslashes and control characters; some writers escape "/" too.
      const json = JSON.stringify(piece).slice(1, -1);
      add(name, `${what}, JSON-escaped`, json);
      add(name, `${what}, JSON-escaped`, json.replaceAll('/', '\\/'));
      for (const f of base64Forms(piece)) {
        add(name, `${what}, base64`, f);
        add(name, `${what}, base64`, f.replace(/\+/g, '-').replace(/\//g, '_'));
      }
      add(name, `${what}, hex`, Buffer.from(piece, 'utf8').toString('hex'), true);
      if (hexKey) {
        const key = Buffer.from(piece.replace(/^0x/, '').replace(/^(.(?:..)*)$/, '0$1'), 'hex');
        const b64 = key.toString('base64').replace(/=+$/, '');
        add(name, `${what}, its bytes in base64`, b64.slice(0, -1));
        add(name, `${what}, its bytes in base64`, b64.slice(0, -1).replace(/\+/g, '-').replace(/\//g, '_'));
        out.push({ name, form: `${what}, its raw bytes`, bytes: key, fold: false });
      }
    }
  }
  return out;
}

const magic = (b, ...bytes) => bytes.every((x, i) => b[i] === x);

/** A compressed file's content, or a reason why it cannot be read. */
export function openContent(buf) {
  try {
    if (magic(buf, 0x1f, 0x8b)) return openContent(zlib.gunzipSync(buf));
    if (magic(buf, 0x28, 0xb5, 0x2f, 0xfd)) {
      if (!zlib.zstdDecompressSync) return { problem: 'zstd-compressed, and this Node cannot open it: check the files before they are packed' };
      return openContent(zlib.zstdDecompressSync(buf));
    }
  } catch (e) {
    return { problem: `compressed and not readable (${e.code ?? e.name})` };
  }
  const packed =
    (magic(buf, 0x50, 0x4b, 3, 4) && 'zip') ||
    (magic(buf, 0xfd, 0x37, 0x7a, 0x58, 0x5a) && 'xz') ||
    (magic(buf, 0x42, 0x5a, 0x68) && 'bzip2') ||
    (magic(buf, 0x37, 0x7a, 0xbc, 0xaf) && '7z');
  if (packed) return { problem: `a ${packed} archive: check the files before they are packed` };
  return { content: buf };
}

/** ASCII letters in lower case, every other byte as it is. */
function folded(buf) {
  const out = Buffer.from(buf);
  for (let i = 0; i < out.length; i++) if (out[i] >= 65 && out[i] <= 90) out[i] += 32;
  return out;
}

/** The secrets a buffer holds: `[{ name, form }]`, one per secret. */
export function findIn(buf, pats) {
  const hits = new Map();
  let low;
  for (const p of pats) {
    if (hits.has(p.name)) continue;
    const hay = p.fold ? (low ??= folded(buf)) : buf;
    if (hay.includes(p.bytes)) hits.set(p.name, p.form);
  }
  return [...hits].map(([name, form]) => ({ name, form }));
}

function* walk(path) {
  const st = lstatSync(path);
  if (st.isDirectory()) {
    yield { path, dir: true };
    for (const e of readdirSync(path).sort()) yield* walk(join(path, e));
  } else yield { path, odd: st.isFile() ? null : st.isSymbolicLink() ? 'a symbolic link' : 'not a regular file' };
}

/** `{ problems: [text], files, bytes }` for everything under the given paths. */
export function checkPaths(paths, values, { base = process.cwd() } = {}) {
  const pats = patterns(values);
  const problems = [];
  let files = 0;
  let bytes = 0;
  for (const [i, root] of paths.entries()) {
    for (const item of walk(root)) {
      const inName = findIn(Buffer.from(item.path, 'utf8'), pats);
      // The path itself is the leak then, at any level of it, the given one
      // included: none of it is said, only which of the given paths it is.
      const label = inName.length ? `a name in given path ${i + 1}` : relative(base, item.path) || item.path;
      for (const h of inName) problems.push(`${label} holds ${h.name} (${h.form})`);
      if (item.dir) continue;
      if (item.odd) {
        problems.push(`${label} is ${item.odd}`);
        continue;
      }
      const raw = readFileSync(item.path);
      files++;
      bytes += raw.length;
      const { content, problem } = openContent(raw);
      if (problem) {
        problems.push(`${label} is ${problem}`);
        continue;
      }
      for (const h of findIn(content, pats)) problems.push(`${label} holds ${h.name} (${h.form})`);
    }
  }
  return { problems, files, bytes };
}

function main(argv) {
  const need = [];
  const paths = [];
  let noneHere = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--need') {
      if (!argv[i + 1]) return usage('--need wants a name');
      need.push(argv[++i]);
    } else if (argv[i] === '--no-secret-here') noneHere = true;
    else if (argv[i].startsWith('--')) return usage('unknown option');
    else paths.push(argv[i]);
  }
  if (!paths.length) return usage('name the files or folders that will be uploaded');
  const { values, problems } = collectSecrets(process.env, { listed: readInputs().secrets, need });
  if (!noneHere && !problems.length && !values.length) return usage('no secret is set here, so there is nothing to search for');
  let found;
  try {
    found = checkPaths(paths, values);
  } catch (e) {
    console.error(`  ✗ the files could not be read (${e.code ?? e.name}); nothing may be uploaded`);
    return 1;
  }
  if (!found.files && !found.problems.length) return usage('no file there');
  problems.push(...found.problems);
  for (const p of problems) console.error(`  ✗ ${p}`);
  if (problems.length) {
    console.error('  ✗ refused: nothing may be uploaded');
    return 1;
  }
  const result = values.length ? `hold none of ${values.map(([n]) => n).join(', ')}` : 'can be read, and this job was given no secret they could hold';
  console.log(`  ✓ ${found.files} files (${(found.bytes / 1e6).toFixed(1)} MB) ${result}`);
  return 0;
}

function usage(why) {
  console.error(`  ✗ ${why}\n  usage: upload-check.mjs [--need NAME]... [--no-secret-here] <file or folder>...`);
  return 2;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));

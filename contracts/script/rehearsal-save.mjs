#!/usr/bin/env node
/**
 * rehearsal-save.mjs — a rehearsal run saved between two of its steps, so a
 * later process or machine can carry it on (#5225, part 3).
 *
 * The run's own scratch folder IS the save: the records, journals, relay
 * files, feeds and logs already live there. This adds `save/` to it: each
 * fork's node state, and `save.json`, which names what the run was (the plan,
 * tree, build and input digests), where it stood, what the driver remembered,
 * and the hash of every file in the folder.
 *
 *   state <rpc-answer> <out.gz>
 *       Turn the answer of `anvil_dumpState` (a JSON string of hex, holding a
 *       gzip) into the gzip itself.
 *
 *   seal <run-folder> <body.json>
 *       Write `save/save.json` from the driver's body plus the file hashes and
 *       print the save's digest. Nothing may write to the folder after it.
 *
 *   open <run-folder> [--digest <hex>]
 *       Refuse a save that is not one, that lost, gained or changed a file, or
 *       that is not the save `--digest` names. Prints the digest.
 *
 * The digest is the hash of `save.json`, which carries every file's hash and
 * the digests of the saves before it, so one digest stands for the whole run
 * so far.
 *
 * Left out of the hashes: `save/save.json` itself, and the nodes' own logs
 * (`logs/anvil-*.log`), which a stopping node may still write to and nothing
 * reads back.
 */
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync, readlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const SAVE_KIND = 'vaipakam-rehearsal-save';
export const SAVE_VERSION = 1;
const SAVE_FILE = 'save/save.json';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const leftOut = (p) => p === SAVE_FILE || /^logs\/anvil-[^/]*\.log$/.test(p);

/** Every file under `root`: relative path to content hash, links as links. */
export function hashFolder(root) {
  const out = {};
  const walk = (rel) => {
    for (const name of readdirSync(join(root, rel)).sort()) {
      const p = rel ? `${rel}/${name}` : name;
      if (leftOut(p)) continue;
      const st = lstatSync(join(root, p));
      if (st.isSymbolicLink()) out[p] = `link:${readlinkSync(join(root, p))}`;
      else if (st.isDirectory()) walk(p);
      else if (st.isFile()) out[p] = sha256(readFileSync(join(root, p)));
      else throw new Error(`${p} is neither a file, a folder nor a link`);
    }
  };
  walk('');
  return out;
}

/** The names that differ between two path-to-hash maps, each with how. Pure. */
export function fileDifferences(want, have) {
  const out = [];
  for (const p of Object.keys(want)) {
    if (!(p in have)) out.push(`missing: ${p}`);
    else if (have[p] !== want[p]) out.push(`changed: ${p}`);
  }
  for (const p of Object.keys(have)) if (!(p in want)) out.push(`added: ${p}`);
  return out;
}

/** Write the save file and return the save's digest. */
export function seal(root, body) {
  const text = `${JSON.stringify({ kind: SAVE_KIND, version: SAVE_VERSION, ...body, files: hashFolder(root) }, null, 1)}\n`;
  writeFileSync(join(root, SAVE_FILE), text);
  return sha256(text);
}

/** Check a save and return its digest; throws with the reason otherwise. */
export function open(root, wantDigest) {
  let text;
  try {
    text = readFileSync(join(root, SAVE_FILE), 'utf8');
  } catch {
    throw new Error(`no save in this run folder (${SAVE_FILE}); the run ended, or was cut without saving`);
  }
  const digest = sha256(text);
  if (wantDigest !== undefined && wantDigest !== digest) throw new Error(`this is save ${digest}, not the save asked for (${wantDigest})`);
  const save = JSON.parse(text);
  if (save.kind !== SAVE_KIND || save.version !== SAVE_VERSION) {
    throw new Error(`not a rehearsal save this driver reads (kind ${save.kind}, version ${save.version})`);
  }
  const diffs = fileDifferences(save.files ?? {}, hashFolder(root));
  if (diffs.length) throw new Error(`the run folder is not as it was saved:\n  ${diffs.slice(0, 20).join('\n  ')}${diffs.length > 20 ? `\n  and ${diffs.length - 20} more` : ''}`);
  return digest;
}

/** The gzip inside an `anvil_dumpState` answer. */
export function stateGzip(answer) {
  const m = /^\s*"?0x([0-9a-fA-F]+)"?\s*$/.exec(answer);
  if (!m) throw new Error('the node did not answer with a state');
  const gz = Buffer.from(m[1], 'hex');
  const state = JSON.parse(gunzipSync(gz).toString('utf8'));
  if (!state.accounts || !state.block) throw new Error("the node's answer holds no accounts or no block");
  return gz;
}

function main([cmd, a, b, c]) {
  if (cmd === 'state' && a && b) writeFileSync(b, stateGzip(readFileSync(a, 'latin1')));
  else if (cmd === 'seal' && a && b) console.log(seal(a, JSON.parse(readFileSync(b, 'utf8'))));
  else if (cmd === 'open' && a && (b === undefined || (b === '--digest' && c))) console.log(open(a, c));
  else throw new Error('usage: rehearsal-save.mjs state <answer> <out.gz> | seal <folder> <body.json> | open <folder> [--digest <hex>]');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(`rehearsal save: ${e.message}`);
    process.exit(1);
  }
}

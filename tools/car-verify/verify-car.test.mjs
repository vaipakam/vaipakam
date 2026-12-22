/**
 * #4431 — the archive check's refusals on hand-built archives (run with
 * `node --test`, after `npm ci` here). A directory holding two entries of one
 * name is refused even when the merged contents equal the build, because a
 * path resolves to one link (Codex #4640 r4).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dagCbor from '@ipld/dag-cbor';
import * as dagPb from '@ipld/dag-pb';
import { UnixFS } from 'ipfs-unixfs';
import { CID } from 'multiformats/cid';
import { sha256 } from 'multiformats/hashes/sha2';
import * as raw from 'multiformats/codecs/raw';

const VERIFY = join(dirname(fileURLToPath(import.meta.url)), 'verify-car.mjs');

const varint = (n) => {
  const o = [];
  while (n >= 0x80) {
    o.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  o.push(n);
  return Uint8Array.from(o);
};

/**
 * A UnixFS Data message with its stored filesize (field 3) replaced by
 * `size`, or removed when `size` is null. Built by hand because the library
 * always writes the size it computes. Every field the marshaller writes here
 * is a single-byte key with a one-byte varint value.
 */
function withFileSize(bytes, size) {
  const out = [];
  for (let i = 0; i < bytes.length; ) {
    const key = bytes[i];
    if ((key & 7) !== 0 || bytes[i + 1] >= 0x80) throw new Error('unexpected UnixFS field in the fixture');
    if (key >> 3 === 3) {
      if (size !== null) out.push(key, size);
    } else out.push(key, bytes[i + 1]);
    i += 2;
  }
  return Uint8Array.from(out);
}

/** A CARv1 of `assets/a.js` and `assets/b.js`: as one directory ('ok'), as
 *  two directories both named `assets` ('dup'), or with `a.js` chunked into
 *  two one-byte children whose declared child sizes are right ('chunked') or
 *  wrong while their sum still equals the file size ('badSizes'), or right
 *  while the node's STORED filesize is wrong ('badFileSize') or absent
 *  ('noFileSize'). */
async function buildCar(at, mode) {
  const duplicate = mode === 'dup';
  const blocks = [];
  const put = async (code, bytes) => {
    const cid = CID.create(1, code, await sha256.digest(bytes));
    blocks.push([cid, bytes]);
    return cid;
  };
  const enc = new TextEncoder();
  let a;
  const chunkedModes = ['chunked', 'badSizes', 'badFileSize', 'noFileSize'];
  if (!chunkedModes.includes(mode)) {
    a = await put(raw.code, enc.encode('a\n'));
  } else {
    const c1 = await put(raw.code, enc.encode('a'));
    const c2 = await put(raw.code, enc.encode('\n'));
    const sizes = mode === 'badSizes' ? [2n, 0n] : [1n, 1n];
    let fileData = new UnixFS({ type: 'file', blockSizes: sizes }).marshal();
    if (mode === 'badFileSize' || mode === 'noFileSize') fileData = withFileSize(fileData, mode === 'badFileSize' ? 3 : null);
    a = await put(
      dagPb.code,
      dagPb.encode(dagPb.prepare({ Data: fileData, Links: [{ Hash: c1, Tsize: 1 }, { Hash: c2, Tsize: 1 }] })),
    );
  }
  const b = await put(raw.code, enc.encode('b\n'));
  const dirData = new UnixFS({ type: 'directory' }).marshal();
  const dir = (links) => dagPb.encode(dagPb.prepare({ Data: dirData, Links: links }));
  let root;
  if (duplicate) {
    const d1 = await put(dagPb.code, dir([{ Name: 'a.js', Hash: a, Tsize: 2 }]));
    const d2 = await put(dagPb.code, dir([{ Name: 'b.js', Hash: b, Tsize: 2 }]));
    root = await put(dagPb.code, dir([{ Name: 'assets', Hash: d1 }, { Name: 'assets', Hash: d2 }]));
  } else {
    const d = await put(
      dagPb.code,
      dir([
        { Name: 'a.js', Hash: a, Tsize: 2 },
        { Name: 'b.js', Hash: b, Tsize: 2 },
      ]),
    );
    root = await put(dagPb.code, dir([{ Name: 'assets', Hash: d }]));
  }
  const header = dagCbor.encode({ version: 1, roots: [root] });
  const parts = [varint(header.length), header];
  for (const [cid, bytes] of blocks) parts.push(varint(cid.bytes.length + bytes.length), cid.bytes, bytes);
  writeFileSync(at, Buffer.concat(parts.map((p) => Buffer.from(p))));
  return root.toString();
}

function distWithBothFiles() {
  const d = mkdtempSync(join(tmpdir(), 'car-verify-'));
  mkdirSync(join(d, 'dist', 'assets'), { recursive: true });
  writeFileSync(join(d, 'dist', 'assets', 'a.js'), 'a\n');
  writeFileSync(join(d, 'dist', 'assets', 'b.js'), 'b\n');
  return d;
}

const run = (car, dist, cid) => spawnSync(process.execPath, [VERIFY, car, dist, cid], { encoding: 'utf8' });

test('accepts an archive whose tree equals the build', async () => {
  const d = distWithBothFiles();
  const cid = await buildCar(join(d, 'ok.car'), 'ok');
  const r = run(join(d, 'ok.car'), join(d, 'dist'), cid);
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

test('refuses a directory with two entries of one name', async () => {
  const d = distWithBothFiles();
  const cid = await buildCar(join(d, 'dup.car'), 'dup');
  const r = run(join(d, 'dup.car'), join(d, 'dist'), cid);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /assets is named twice in one directory/);
});

test('accepts a chunked file whose child sizes match its children', async () => {
  const d = distWithBothFiles();
  const cid = await buildCar(join(d, 'chunked.car'), 'chunked');
  const r = run(join(d, 'chunked.car'), join(d, 'dist'), cid);
  assert.equal(r.status, 0, r.stderr + r.stdout);
});

test('refuses a file whose child sizes disagree with its children (Codex #4640 r5)', async () => {
  const d = distWithBothFiles();
  const cid = await buildCar(join(d, 'bad.car'), 'badSizes');
  const r = run(join(d, 'bad.car'), join(d, 'dist'), cid);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /child 0 declares 2 bytes, reassembled 1/);
});

test('refuses a file whose stored filesize disagrees with its parts (Codex #4640 r6)', async () => {
  const d = distWithBothFiles();
  const cid = await buildCar(join(d, 'size.car'), 'badFileSize');
  const r = run(join(d, 'size.car'), join(d, 'dist'), cid);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /declares 3 bytes, reassembled 2/);
});

test('refuses a file node that stores no filesize', async () => {
  const d = distWithBothFiles();
  const cid = await buildCar(join(d, 'nosize.car'), 'noFileSize');
  const r = run(join(d, 'nosize.car'), join(d, 'dist'), cid);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /stores no filesize/);
});

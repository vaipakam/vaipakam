#!/usr/bin/env node
/**
 * #4431 — checks a CAR of the chain-only copy against the built files,
 * without the packer that wrote it.
 *
 *   node verify-car.mjs <car> <dist-dir> <expected-cid> [--json <out>]
 *
 * What it proves, and how:
 *  - The CAR is read by this file's own reader (CARv1: a varint-framed
 *    header, then varint-framed sections of CID + block). Only the header's
 *    dag-cbor map is decoded with a library.
 *  - Every block is hashed here (sha2-256 with node's crypto; an identity
 *    hash is compared byte for byte) and must match its CID. Any other hash
 *    is refused. So the root CID is recomputed through every link: a block
 *    that does not hash to the CID its parent names fails.
 *  - The CAR's one root must be the expected CID.
 *  - The UnixFS tree is walked from the root (dag-pb and the UnixFS data are
 *    only decoded here, by libraries the packer does not use for writing),
 *    each file is reassembled and hashed, and the set of paths and sha256
 *    sums must equal the built directory's exactly: no extra, missing or
 *    different file. Every block in the CAR must be reached by the walk.
 *  - Each dag-pb file node's ENCODED filesize (UnixFS field 3) is read from
 *    its bytes here, because the decoding library recomputes the size from
 *    the parts and drops the stored one. It must be present and equal the
 *    reassembled length, as each declared child size must equal its child.
 *  - Sharded directories, symlinks and anything else unexpected are
 *    refused rather than skipped.
 *
 * On success it prints the CID and, with --json, writes the sorted list of
 * { path, sha256, size } it checked. Exit 1 with the reason otherwise.
 */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import * as dagCbor from '@ipld/dag-cbor';
import * as dagPb from '@ipld/dag-pb';
import { UnixFS } from 'ipfs-unixfs';
import { CID } from 'multiformats/cid';

const SHA2_256 = 0x12;
const IDENTITY = 0x00;
const DAG_PB = 0x70;
const RAW = 0x55;

function fail(message) {
  console.error(`[verify-car] FAIL: ${message}`);
  process.exit(1);
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest();
}

/** Reads an unsigned LEB128 varint at `offset`; returns [value, nextOffset]. */
function readVarint(bytes, offset) {
  let value = 0;
  let shift = 0;
  for (let i = offset; i < bytes.length; i += 1) {
    const b = bytes[i];
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [value, i + 1];
    shift += 7;
    if (shift > 49) fail('varint too long');
  }
  fail('truncated varint');
}

/**
 * The filesize a UnixFS Data message stores (protobuf field 3, a varint), or
 * null when it stores none. Read from the bytes because `UnixFS.unmarshal`
 * discards it and `fileSize()` recomputes the figure from the parts, so a
 * check against `fileSize()` could never see a wrong stored value.
 */
function encodedFileSize(bytes) {
  let offset = 0;
  let found = null;
  while (offset < bytes.length) {
    const [key, afterKey] = readVarint(bytes, offset);
    const field = Math.floor(key / 8);
    const wire = key % 8;
    if (wire === 0) {
      const [value, next] = readVarint(bytes, afterKey);
      if (field === 3) {
        if (found !== null) fail('a UnixFS node stores its filesize twice');
        found = value;
      }
      offset = next;
    } else if (wire === 2) {
      const [len, start] = readVarint(bytes, afterKey);
      if (start + len > bytes.length) fail('truncated UnixFS field');
      if (field === 3) fail('a UnixFS filesize is not a varint');
      offset = start + len;
    } else {
      fail(`unexpected protobuf wire type ${wire} in UnixFS data`);
    }
  }
  return found;
}

/** CARv1: header, then sections. Returns { roots, blocks: Map<cidString, bytes> }. */
function readCar(bytes) {
  const [headerLen, afterLen] = readVarint(bytes, 0);
  const header = dagCbor.decode(bytes.subarray(afterLen, afterLen + headerLen));
  if (header?.version !== 1) fail(`CAR version ${header?.version}, expected 1`);
  if (!Array.isArray(header.roots)) fail('CAR header has no roots');
  const roots = header.roots.map((r) => CID.asCID(r) ?? fail('a root is not a CID'));
  const blocks = new Map();
  let offset = afterLen + headerLen;
  while (offset < bytes.length) {
    const [sectionLen, start] = readVarint(bytes, offset);
    const end = start + sectionLen;
    if (sectionLen === 0 || end > bytes.length) fail(`bad section at byte ${offset}`);
    const section = bytes.subarray(start, end);
    const [cid, rest] = CID.decodeFirst(section);
    if (cid.version !== 1) fail(`block ${cid} is not CIDv1`);
    const block = new Uint8Array(rest);
    const { code, digest } = cid.multihash;
    if (code === SHA2_256) {
      if (!sha256(block).equals(Buffer.from(digest))) fail(`block ${cid} does not hash to its CID`);
    } else if (code === IDENTITY) {
      if (!Buffer.from(block).equals(Buffer.from(digest))) fail(`identity block ${cid} does not match its CID`);
    } else {
      fail(`block ${cid} uses hash 0x${code.toString(16)}; only sha2-256 and identity are accepted`);
    }
    const key = cid.toString();
    const seen = blocks.get(key);
    if (seen && !Buffer.from(seen).equals(Buffer.from(block))) fail(`block ${cid} appears twice with different bytes`);
    blocks.set(key, block);
    offset = end;
  }
  return { roots, blocks };
}

/** Walks the UnixFS tree; returns Map<path, bytes> and the set of blocks reached. */
function walk(root, blocks) {
  const files = new Map();
  const reached = new Set();

  const getBlock = (cid) => {
    const key = cid.toString();
    const block = blocks.get(key);
    if (!block) fail(`block ${key} is linked but missing from the CAR`);
    reached.add(key);
    return block;
  };

  /** The bytes of a file node (raw leaf or dag-pb file, chunked or not). */
  const fileBytes = (cid) => {
    const block = getBlock(cid);
    if (cid.code === RAW) return block;
    if (cid.code !== DAG_PB) fail(`file block ${cid} has codec 0x${cid.code.toString(16)}`);
    const node = dagPb.decode(block);
    const data = UnixFS.unmarshal(node.Data ?? new Uint8Array());
    if (data.type !== 'file' && data.type !== 'raw') fail(`expected a file at ${cid}, found ${data.type}`);
    const parts = [];
    if (data.data && data.data.length) parts.push(data.data);
    // One declared size per child, and each child must reassemble to exactly
    // that size: a file whose children disagree with its own index would
    // read differently in a gateway that seeks by blockSizes.
    if (data.blockSizes.length !== node.Links.length) {
      fail(`file ${cid} lists ${data.blockSizes.length} child sizes for ${node.Links.length} children`);
    }
    node.Links.forEach((link, i) => {
      const child = fileBytes(link.Hash);
      if (BigInt(data.blockSizes[i]) !== BigInt(child.length)) {
        fail(`file ${cid} child ${i} declares ${data.blockSizes[i]} bytes, reassembled ${child.length}`);
      }
      parts.push(child);
    });
    const out = Buffer.concat(parts.map((p) => Buffer.from(p)));
    // The size the node STORES, not the one the library recomputes (Codex
    // #4640 r5): a gateway serving ranges or a Content-Length reads it.
    const stored = encodedFileSize(node.Data ?? new Uint8Array());
    if (stored === null) fail(`file ${cid} stores no filesize`);
    if (BigInt(stored) !== BigInt(out.length)) {
      fail(`file ${cid} declares ${stored} bytes, reassembled ${out.length}`);
    }
    return out;
  };

  const dir = (cid, prefix) => {
    if (cid.code !== DAG_PB) fail(`directory ${cid} has codec 0x${cid.code.toString(16)}`);
    const node = dagPb.decode(getBlock(cid));
    const data = UnixFS.unmarshal(node.Data ?? new Uint8Array());
    if (data.type !== 'directory') fail(`expected a directory at ${prefix || '/'}, found ${data.type}`);
    // Every entry name once per directory, files and directories alike: a
    // path resolves to ONE link, so two links of one name (two `assets`
    // directories, say) would leave part of what was verified unreachable.
    const names = new Set();
    for (const link of node.Links) {
      const name = link.Name ?? fail(`unnamed link in ${prefix || '/'}`);
      if (name === '' || name === '.' || name === '..' || name.includes('/')) fail(`bad name ${JSON.stringify(name)}`);
      if (names.has(name)) fail(`${prefix ? `${prefix}/` : ''}${name} is named twice in one directory`);
      names.add(name);
      const path = prefix ? `${prefix}/${name}` : name;
      if (files.has(path)) fail(`${path} appears twice`);
      const child = link.Hash;
      if (child.code === RAW) {
        files.set(path, Buffer.from(fileBytes(child)));
        continue;
      }
      const childNode = dagPb.decode(getBlock(child));
      const childType = UnixFS.unmarshal(childNode.Data ?? new Uint8Array()).type;
      if (childType === 'directory') dir(child, path);
      else if (childType === 'file' || childType === 'raw') files.set(path, fileBytes(child));
      else fail(`${path} is a ${childType}; only files and plain directories are accepted`);
    }
  };

  dir(root, '');
  return { files, reached };
}

/**
 * A regular file's bytes, read through one descriptor: opened without
 * following a symlink, checked with fstat on that same descriptor and read
 * from it, so what is checked is what is read (no check-then-open race).
 */
function readRegularFile(p) {
  let fd;
  try {
    fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (e) {
    return fail(`${p} could not be opened as a plain file (${e.code ?? e.message})`);
  }
  try {
    if (!fstatSync(fd).isFile()) fail(`${p} is not a regular file`);
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** The built directory's regular files, by forward-slash relative path. */
function distFiles(dir) {
  const out = new Map();
  const visit = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isSymbolicLink()) fail(`${p} is a symlink`);
      if (entry.isDirectory()) visit(p);
      else if (entry.isFile()) out.set(relative(dir, p).split(sep).join('/'), readRegularFile(p));
      else fail(`${p} is not a file or directory`);
    }
  };
  visit(dir);
  return out;
}

const args = process.argv.slice(2);
const jsonAt = args.indexOf('--json');
const jsonOut = jsonAt >= 0 ? args[jsonAt + 1] : null;
const [carPath, distDir, expected] = jsonAt >= 0 ? args.slice(0, jsonAt) : args;
if (!carPath || !distDir || !expected) fail('usage: verify-car.mjs <car> <dist-dir> <expected-cid> [--json <out>]');

const expectedCid = (() => {
  try {
    return CID.parse(expected);
  } catch {
    return fail(`${expected} is not a CID`);
  }
})();
const { roots, blocks } = readCar(new Uint8Array(readFileSync(carPath)));
if (roots.length !== 1) fail(`CAR has ${roots.length} roots, expected 1`);
if (!roots[0].equals(expectedCid)) fail(`CAR root ${roots[0]} is not the expected ${expectedCid}`);

const { files, reached } = walk(roots[0], blocks);
for (const key of blocks.keys()) if (!reached.has(key)) fail(`block ${key} is in the CAR but not in the tree`);

const built = distFiles(distDir);
const listed = [];
for (const [path, bytes] of built) {
  const packed = files.get(path);
  if (!packed) fail(`${path} is built but missing from the CAR`);
  const a = sha256(bytes).toString('hex');
  const b = sha256(packed).toString('hex');
  if (a !== b) fail(`${path} differs: built ${a}, CAR ${b}`);
  listed.push({ path, sha256: a, size: bytes.length });
}
for (const path of files.keys()) if (!built.has(path)) fail(`${path} is in the CAR but not built`);
listed.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));

if (jsonOut) writeFileSync(jsonOut, `${JSON.stringify(listed, null, 2)}\n`);
console.log(`[verify-car] OK ${expectedCid}: ${listed.length} files, ${blocks.size} blocks, every block hashed, tree equals the build`);

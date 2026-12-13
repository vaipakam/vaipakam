/**
 * The two ways a Certificate Transparency log hands out its entries, read
 * down to one shape: `{ index, timestamp, kind, der, tbs }`, where `kind` is
 * `x509` (a final certificate, `der` the whole certificate) or `precert` (a
 * precertificate, `der` its TBSCertificate, `tbs` true).
 *
 *  - RFC 6962 `get-entries`: each entry's `leaf_input` is a MerkleTreeLeaf.
 *  - The static (tiled) interface: a data tile is up to 256 TileLeaf records
 *    back to back.
 *
 * A precertificate and the final certificate issued from it are two entries,
 * often in different logs; the watch counts them once because it keys its
 * findings by registrable domain, not by entry.
 */

export class EntryError extends Error {}

class Reader {
  constructor(buf) {
    this.buf = buf;
    this.off = 0;
  }
  need(n) {
    if (this.off + n > this.buf.length) throw new EntryError('truncated entry');
  }
  u8() {
    this.need(1);
    return this.buf[this.off++];
  }
  u16() {
    this.need(2);
    const v = this.buf.readUInt16BE(this.off);
    this.off += 2;
    return v;
  }
  u24() {
    this.need(3);
    const v = this.buf.readUIntBE(this.off, 3);
    this.off += 3;
    return v;
  }
  u64() {
    this.need(8);
    const v = Number(this.buf.readBigUInt64BE(this.off));
    this.off += 8;
    return v;
  }
  bytes(n) {
    this.need(n);
    const b = this.buf.subarray(this.off, this.off + n);
    this.off += n;
    return b;
  }
}

/** A TimestampedEntry, which both interfaces carry. */
function timestampedEntry(r) {
  const timestamp = r.u64();
  const type = r.u16();
  let entry;
  if (type === 0) {
    entry = { kind: 'x509', der: r.bytes(r.u24()), tbs: false };
  } else if (type === 1) {
    r.bytes(32); // issuer_key_hash
    entry = { kind: 'precert', der: r.bytes(r.u24()), tbs: true };
  } else {
    throw new EntryError(`unknown entry type ${type}`);
  }
  r.bytes(r.u16()); // CtExtensions
  return { timestamp, ...entry };
}

/**
 * One RFC 6962 `get-entries` entry.
 *
 * @param {number} index the entry's position in the log
 * @param {string} leafInputB64 the entry's `leaf_input`
 */
export function readRfc6962Leaf(index, leafInputB64) {
  const r = new Reader(Buffer.from(leafInputB64, 'base64'));
  const version = r.u8();
  const leafType = r.u8();
  if (version !== 0 || leafType !== 0) throw new EntryError(`unknown leaf version ${version} type ${leafType}`);
  return { index, ...timestampedEntry(r) };
}

/**
 * Every entry of one static-interface data tile.
 *
 * @param {number} firstIndex the log position of the tile's first entry
 * @param {Uint8Array} tile the tile's bytes, already decompressed
 */
export function readDataTile(firstIndex, tile) {
  const r = new Reader(Buffer.from(tile));
  const out = [];
  while (r.off < r.buf.length) {
    const e = timestampedEntry(r);
    if (e.kind === 'precert') r.bytes(r.u24()); // pre_certificate
    r.bytes(r.u16()); // certificate_chain fingerprints
    out.push({ index: firstIndex + out.length, ...e });
  }
  return out;
}

/**
 * The path of a data tile in the static interface: the tile number in groups
 * of three digits, each but the last prefixed `x`, and `.p/<width>` for a
 * partial tile.
 */
export function tilePath(tileNumber, width = 256) {
  const digits = String(tileNumber).padStart(3, '0');
  const pad = digits.length % 3 ? 3 - (digits.length % 3) : 0;
  const groups = ('0'.repeat(pad) + digits).match(/.{3}/g);
  const path = groups.map((g, i) => (i < groups.length - 1 ? `x${g}` : g)).join('/');
  return `tile/data/${path}${width < 256 ? `.p/${width}` : ''}`;
}

/** The tree size a static-interface checkpoint states (its second line). */
export function checkpointSize(text) {
  const lines = String(text).split('\n');
  const size = Number(lines[1]);
  if (!lines[0] || !Number.isSafeInteger(size) || size < 0) throw new EntryError('unreadable checkpoint');
  return size;
}

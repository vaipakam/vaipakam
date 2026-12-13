/**
 * The few certificate fields the watch reads, from DER: the DNS names (the
 * subject alternative names and the subject's common name), the issuer's
 * name and the start of validity. It reads a whole certificate or a bare
 * TBSCertificate (what a log records for a precertificate) and nothing else:
 * no signature is checked, because the watch only reports what a log
 * published, and a malformed entry is skipped, never guessed at.
 */

const OID_CN = '2.5.4.3';
const OID_O = '2.5.4.10';
const OID_SAN = '2.5.29.17';

export class DerError extends Error {}

/** One TLV at `off`: its tag byte, where its content starts and ends. */
function tlv(buf, off, limit = buf.length) {
  if (off + 2 > limit) throw new DerError('truncated');
  const tag = buf[off];
  if ((tag & 0x1f) === 0x1f) throw new DerError('high tag number');
  let len = buf[off + 1];
  let start = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4 || start + n > limit) throw new DerError('bad length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[start + i];
    start += n;
  }
  const end = start + len;
  if (end > limit) throw new DerError('truncated');
  return { tag, start, end };
}

/** The children of a constructed value; a missing value is malformed input. */
function children(buf, node) {
  if (!node) throw new DerError('missing value');
  const out = [];
  for (let off = node.start; off < node.end; ) {
    const c = tlv(buf, off, node.end);
    out.push(c);
    off = c.end;
  }
  return out;
}

function oid(buf, node) {
  const b = buf.subarray(node.start, node.end);
  if (!b.length) throw new DerError('empty oid');
  const parts = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (let i = 1; i < b.length; i++) {
    v = v * 128 + (b[i] & 0x7f);
    if (!(b[i] & 0x80)) {
      parts.push(v);
      v = 0;
    }
  }
  return parts.join('.');
}

function text(buf, node) {
  const b = buf.subarray(node.start, node.end);
  switch (node.tag) {
    case 0x0c: // UTF8String
      return new TextDecoder().decode(b);
    case 0x1e: { // BMPString, UTF-16BE
      let s = '';
      for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
      return s;
    }
    case 0x1c: { // UniversalString, UTF-32BE
      let s = '';
      for (let i = 0; i + 3 < b.length; i += 4) s += String.fromCodePoint(((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
      return s;
    }
    default: // PrintableString, IA5String, TeletexString: byte per character
      return Buffer.from(b).toString('latin1');
  }
}

/** Every attribute of a Name, as [oid, value] pairs, in order. */
function nameAttributes(buf, name) {
  const out = [];
  for (const rdn of children(buf, name)) {
    for (const atv of children(buf, rdn)) {
      const [type, value] = children(buf, atv);
      if (type?.tag === 0x06 && value) out.push([oid(buf, type), text(buf, value)]);
    }
  }
  return out;
}

function time(buf, node) {
  const s = Buffer.from(buf.subarray(node.start, node.end)).toString('latin1');
  const m = node.tag === 0x17
    ? /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s)
    : /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(s);
  if (!m) return null;
  let year = Number(m[1]);
  if (node.tag === 0x17) year += year < 50 ? 2000 : 1900;
  return new Date(Date.UTC(year, m[2] - 1, m[3], m[4], m[5], m[6])).toISOString();
}

/** The fields of a TBSCertificate node. */
function readTbs(buf, tbs) {
  const f = children(buf, tbs);
  let i = 0;
  if (f[i]?.tag === 0xa0) i++; // [0] version
  i++; // serialNumber
  i++; // signature algorithm
  const issuer = f[i++];
  const validity = f[i++];
  const subject = f[i++];
  i++; // subjectPublicKeyInfo
  if (!issuer || !validity || !subject) throw new DerError('short TBSCertificate');

  const issuerAttrs = nameAttributes(buf, issuer);
  const subjectAttrs = nameAttributes(buf, subject);
  const [notBefore] = children(buf, validity);

  const names = [];
  for (; i < f.length; i++) {
    if (f[i].tag !== 0xa3) continue; // [3] extensions
    const [exts] = children(buf, f[i]);
    for (const ext of children(buf, exts)) {
      const parts = children(buf, ext);
      if (parts[0]?.tag !== 0x06 || oid(buf, parts[0]) !== OID_SAN) continue;
      const value = parts[parts.length - 1];
      const [generalNames] = children(buf, value);
      for (const gn of children(buf, generalNames)) {
        if (gn.tag === 0x82) names.push(Buffer.from(buf.subarray(gn.start, gn.end)).toString('latin1'));
      }
    }
  }
  for (const [o, v] of subjectAttrs) if (o === OID_CN) names.push(v);

  const issuerName =
    issuerAttrs.find(([o]) => o === OID_O)?.[1] ?? issuerAttrs.find(([o]) => o === OID_CN)?.[1] ?? null;
  return {
    names: [...new Set(names)],
    issuer: issuerName,
    notBefore: notBefore ? time(buf, notBefore) : null,
  };
}

/**
 * The names, issuer and start of validity of a DER certificate, or of a bare
 * TBSCertificate when `tbs` is true. Throws DerError on malformed input.
 *
 * @param {Uint8Array} der
 * @param {{tbs?: boolean}} [opts]
 */
export function readCertificate(der, opts = {}) {
  // Whatever goes wrong reading one certificate is that certificate's fault:
  // it is reported as DerError, so the watch skips the entry and never
  // stops on it (an error of any other kind would hold the log's position).
  try {
    return readCertificateOrThrow(der, opts);
  } catch (e) {
    if (e instanceof DerError) throw e;
    throw new DerError(`unreadable (${e.name}: ${e.message})`);
  }
}

function readCertificateOrThrow(der, opts) {
  const buf = der instanceof Buffer ? der : Buffer.from(der);
  const outer = tlv(buf, 0);
  if (outer.tag !== 0x30) throw new DerError('not a SEQUENCE');
  if (opts.tbs) return readTbs(buf, outer);
  const [tbs] = children(buf, outer);
  if (tbs?.tag !== 0x30) throw new DerError('no TBSCertificate');
  return readTbs(buf, tbs);
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readCertificate, DerError } from '../src/x509.mjs';

// A self-signed test certificate made with openssl: subject O=Example Test CA,
// CN=v-a-ipakam.example; SAN two DNS names and one IP address.
const der = Buffer.from(readFileSync(new URL('./fixtures/selfsigned.der.b64', import.meta.url), 'utf8').trim(), 'base64');

test('reads SAN DNS names and the common name, not the IP address', () => {
  const c = readCertificate(der);
  assert.deepEqual(c.names.sort(), ['*.xn--vipakam-3ng.example', 'v-a-ipakam.example', 'vaipakam-login.example']);
  assert.equal(c.issuer, 'Example Test CA');
  assert.match(c.notBefore, /^\d{4}-\d{2}-\d{2}T/);
});

test('reads a bare TBSCertificate the same way', () => {
  // The TBSCertificate is the first element of the certificate SEQUENCE.
  const lenBytes = der[1] & 0x80 ? der[1] & 0x7f : 0;
  const inner = der.subarray(2 + lenBytes);
  const tbsLen = inner[1] & 0x80 ? inner.subarray(2, 2 + (inner[1] & 0x7f)).reduce((a, b) => a * 256 + b, 0) + 2 + (inner[1] & 0x7f) : inner[1] + 2;
  const c = readCertificate(inner.subarray(0, tbsLen), { tbs: true });
  assert.deepEqual(c.names.sort(), readCertificate(der).names.sort());
});

test('malformed input throws DerError', () => {
  assert.throws(() => readCertificate(Buffer.from([0x30, 0x05, 0x01])), DerError);
  assert.throws(() => readCertificate(Buffer.from([0x02, 0x01, 0x00])), DerError);
  assert.throws(() => readCertificate(der.subarray(0, 100)), DerError);
});

test('an empty extensions wrapper is DerError, never another error that would hold a log', () => {
  const seq = (...parts) => Buffer.concat([Buffer.from([0x30, Buffer.concat(parts).length]), ...parts]);
  const empty = Buffer.from([0x30, 0x00]);
  const tbs = seq(
    Buffer.from([0xa0, 0x03, 0x02, 0x01, 0x02]), // [0] version
    Buffer.from([0x02, 0x01, 0x01]), // serial
    empty, // signature algorithm
    empty, // issuer
    empty, // validity
    empty, // subject
    empty, // subjectPublicKeyInfo
    Buffer.from([0xa3, 0x00]), // [3] extensions, empty
  );
  assert.throws(() => readCertificate(tbs, { tbs: true }), DerError);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeName, skeletonLabel, withinOneEdit, registrable, matchName, matchCertificate } from '../src/match.mjs';

// A small public suffix stand-in: `co.uk` and `pages.dev` are two-label
// suffixes, every other last label is a one-label suffix.
const psl = {
  suffixLength(labels) {
    const last2 = labels.slice(-2).join('.');
    if (last2 === 'co.uk' || last2 === 'pages.dev') return 2;
    return labels.length ? 1 : 0;
  },
};
// Cyrillic а (U+0430) and Greek ο (U+03BF) map to Latin, as in confusables.txt.
const confusables = new Map([['а', 'a'], ['ο', 'o'], ['і', 'i']]);
const ctx = { confusables, psl, ownDomains: ['vaipakam.com', 'vaipakam.app'] };

test('decodeName lower-cases, drops a wildcard and a trailing dot, decodes xn--', () => {
  assert.equal(decodeName('*.Vaipakam.EXAMPLE.'), 'vaipakam.example');
  const puny = new URL('http://vаipakam.com').hostname; // what a CA writes
  assert.ok(puny.startsWith('xn--'));
  assert.equal(decodeName(puny), 'vаipakam.com');
});

test('skeletonLabel applies confusables, sequences and removes hyphens', () => {
  assert.equal(skeletonLabel('vаipakam', confusables), 'vaipakam');
  assert.equal(skeletonLabel('vaipakarn', confusables), 'vaipakam');
  assert.equal(skeletonLabel('va1pakam', confusables), 'valpakam');
  assert.equal(skeletonLabel('vai-pa-kam', confusables), 'vaipakam');
  assert.equal(skeletonLabel('v4ipak4m', confusables), 'vaipakam');
});

test('withinOneEdit: add, remove, change, neighbour swap; not two edits', () => {
  assert.ok(withinOneEdit('vaipakam', 'vaipakam'));
  assert.ok(withinOneEdit('vaipakan', 'vaipakam'));
  assert.ok(withinOneEdit('vaipakm', 'vaipakam'));
  assert.ok(withinOneEdit('vaipakaam', 'vaipakam'));
  assert.ok(withinOneEdit('viapakam', 'vaipakam'));
  assert.ok(!withinOneEdit('vipaakam', 'vaipakam'));
  assert.ok(!withinOneEdit('vaipak', 'vaipakam'));
  assert.ok(!withinOneEdit('example', 'vaipakam'));
});

test('registrable reads the public suffix', () => {
  assert.deepEqual(registrable('a.b.example.co.uk', psl), { domain: 'example.co.uk', label: 'example' });
  assert.deepEqual(registrable('co.uk', psl), { domain: null, label: null });
});

test('matchName: contains anywhere, one edit only on the registrable label', () => {
  assert.equal(matchName('login.vaipakam-app.com', ctx).step, 'contains');
  assert.equal(matchName('vaipakam.evil.pages.dev', ctx).step, 'contains');
  assert.equal(matchName(new URL('http://vаipakam.net').hostname, ctx).step, 'contains');
  assert.equal(matchName('vaipakan.io', ctx).step, 'one edit');
  assert.equal(matchName('viapakam.io', ctx).step, 'one edit');
  assert.equal(matchName('vaipakan.example.com', ctx), null, 'one edit is not tested on a subdomain label');
  assert.equal(matchName('example.com', ctx), null);
});

test('matchName leaves out our own names and their subdomains', () => {
  assert.equal(matchName('vaipakam.com', ctx), null);
  assert.equal(matchName('*.app.vaipakam.com', ctx), null);
  assert.equal(matchName('vaipakam.app', ctx), null);
  assert.notEqual(matchName('vaipakam.com.evil.io', ctx), null, 'our name as a prefix of another domain still matches');
});

test('matchCertificate gives one finding per registrable domain', () => {
  const found = matchCertificate(['vaipakam-x.io', 'www.vaipakam-x.io', 'vaipakan.org', 'example.org', 'vaipakam.com'], ctx);
  assert.deepEqual(found.map((f) => f.domain).sort(), ['vaipakam-x.io', 'vaipakan.org']);
});

test('an own look-alike listed in its xn-- form leaves out the decoded certificate name and its subdomains', () => {
  const puny = new URL('http://vаipakam.example').hostname; // Cyrillic а
  const own = { ...ctx, ownDomains: [...ctx.ownDomains, puny] };
  assert.notEqual(matchName('vаipakam.example', ctx), null, 'matched when not ours');
  assert.equal(matchName('vаipakam.example', own), null);
  assert.equal(matchName(`www.${puny}`, own), null);
});

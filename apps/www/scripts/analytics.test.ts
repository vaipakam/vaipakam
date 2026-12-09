/**
 * #4389 — what the marketing site's Google Analytics may send. Pure rules
 * only: which Measurement ID a build uses, the path a page view carries,
 * and the referrer it reports.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_GA_MEASUREMENT_ID,
  analyticsPath,
  analyticsReferrer,
  cleanSearchTerm,
  resolveMeasurementId,
} from '../src/lib/analytics.ts';

test('a production build uses the site ID; a dev server sends nothing', () => {
  assert.equal(resolveMeasurementId(undefined, true), DEFAULT_GA_MEASUREMENT_ID);
  assert.equal(resolveMeasurementId('', true), DEFAULT_GA_MEASUREMENT_ID);
  assert.equal(resolveMeasurementId(undefined, false), null);
});

test('a build var names another ID, or switches analytics off', () => {
  assert.equal(resolveMeasurementId('G-ABC123XYZ', false), 'G-ABC123XYZ');
  assert.equal(resolveMeasurementId('off', true), null);
});

test('a malformed ID loads nothing', () => {
  for (const bad of ['UA-12345-1', 'G-', 'g-abc123', 'G-ABC"><script>', 'G-ABC&x=1']) {
    assert.equal(resolveMeasurementId(bad, true), null, bad);
  }
});

test('a plain site path is sent as it is', () => {
  for (const p of ['/', '/help/basic', '/ar/privacy', '/terms/v1', '/for-projects']) {
    assert.equal(analyticsPath(p), p);
  }
});

test('a path that could carry something typed is sent as /other', () => {
  for (const p of [
    '/0x52908400098527886E0F7030069857D2E4169EE7',
    '/positions/wallet/0xabcdefabcdefabcdef',
    '/a%20b',
    '/name@example.com',
    '/' + 'x'.repeat(65),
    'relative',
  ]) {
    assert.equal(analyticsPath(p), '/other', p);
  }
});

test('the referrer is a foreign origin only, never its path or query', () => {
  const own = 'https://vaipakam.com';
  assert.equal(analyticsReferrer('https://www.google.com/search?q=vaipakam', own), 'https://www.google.com');
  assert.equal(analyticsReferrer('https://vaipakam.com/help?x=1', own), '');
  assert.equal(analyticsReferrer('', own), '');
  assert.equal(analyticsReferrer('not a url', own), '');
});

test('a help search term is trimmed, lowercased and its spaces collapsed', () => {
  assert.equal(cleanSearchTerm('  How   to   REPAY  '), 'how to repay');
  assert.equal(cleanSearchTerm('x'), null);
  assert.equal(cleanSearchTerm('   '), null);
});

test('words that could identify someone are removed from a search term', () => {
  assert.equal(cleanSearchTerm('repay 0x52908400098527886E0F7030069857D2E4169EE7'), 'repay [removed]');
  assert.equal(cleanSearchTerm('loan 0xdeadbeef'), 'loan [removed]');
  assert.equal(cleanSearchTerm('wallet 7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV'), 'wallet [removed]');
  assert.equal(cleanSearchTerm('mail me@example.com'), 'mail [removed]');
  assert.equal(cleanSearchTerm('loan 1234567 status'), 'loan [removed] status');
  assert.equal(cleanSearchTerm('fee 12345'), 'fee 12345');
});

test('a search term is capped at 60 characters', () => {
  const t = cleanSearchTerm('liquidation '.repeat(10));
  assert.ok(t !== null && t.length === 60);
});

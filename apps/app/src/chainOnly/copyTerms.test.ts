import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { keccak256, toBytes } from 'viem';
import { copy } from '../content/copy';
import {
  assertCopyCarriesTerms,
  BUNDLED_TERMS,
  CopyTermsNotCarriedError,
  copyTermsRefusal,
  copyTermsVerdictFor,
  newestBundledVersion,
  termsHref,
} from './copyTerms';
import { copyTermsVerdict } from './terms';
import { loadBundledTerms, parseTermsRegistry, type BundledTerms } from './termsBundle';

const COPY = { VITE_BUILD_MODE: 'chain-only' };
const HOSTED = {};
const v1: BundledTerms = { version: 1, effective: '2026-12-07', hash: keccak256(toBytes('one')), text: 'one' };
const v2: BundledTerms = { version: 2, effective: '2027-01-01', hash: keccak256(toBytes('two')), text: 'two' };

describe('the Terms the copy carries (#4431 ruling C)', () => {
  it('carries every registered version, each hashing to its registered value', () => {
    expect(BUNDLED_TERMS.length).toBeGreaterThan(0);
    for (const t of BUNDLED_TERMS) expect(keccak256(toBytes(t.text))).toBe(t.hash);
    expect(newestBundledVersion()).toBe(Math.max(...BUNDLED_TERMS.map((t) => t.version)));
  });

  it('matches only the version it carries with the exact hash', () => {
    expect(copyTermsVerdict([v1, v2], { version: 2, hash: v2.hash })).toEqual({ kind: 'match', terms: v2 });
    expect(copyTermsVerdict([v1, v2], { version: 2, hash: v1.hash }).kind).toBe('mismatch');
    expect(copyTermsVerdict([v1, v2], { version: 3, hash: v2.hash })).toEqual({ kind: 'predates', newest: 2 });
    expect(copyTermsVerdict([v2], { version: 1, hash: v1.hash }).kind).toBe('mismatch');
  });

  it('hashes the carried text again rather than trusting the recorded hash', () => {
    const tampered = { ...v1, text: 'one, edited' };
    expect(copyTermsVerdict([tampered], { version: 1, hash: v1.hash }).kind).toBe('mismatch');
  });

  it('gives no verdict in the hosted app', () => {
    expect(copyTermsVerdictFor({ version: 9, hash: '0x' }, HOSTED)).toBeNull();
    expect(copyTermsRefusal(null, 9, 'gate')).toBeNull();
  });

  it('says why it offers no accept', () => {
    expect(copyTermsRefusal({ kind: 'predates', newest: 2 }, 3, 'gate')).toBe(copy.copyTerms.predates('3', '2'));
    expect(copyTermsRefusal({ kind: 'mismatch' }, 2, 'gate')).toBe(copy.copyTerms.mismatch('2'));
    expect(copyTermsRefusal({ kind: 'match', terms: v1 }, 1, 'gate')).toBeNull();
    // A notice that does not block never says opening is closed (Codex #4639 r1).
    expect(copyTermsRefusal({ kind: 'predates', newest: 2 }, 3, 'notice')).toBe(copy.copyTerms.predatesNotice('3', '2'));
    expect(copyTermsRefusal({ kind: 'mismatch' }, 2, 'notice')).toBe(copy.copyTerms.mismatchNotice('2'));
    expect(copyTermsRefusal({ kind: 'predates', newest: 2 }, 3, 'notice')).not.toBe(copy.copyTerms.predates('3', '2'));
  });

  it('refuses an acceptTerms write for Terms it does not carry, in the copy only', () => {
    expect(() => assertCopyCarriesTerms([2, v2.hash], COPY, [v1, v2])).not.toThrow();
    expect(() => assertCopyCarriesTerms([2, v1.hash], COPY, [v1, v2])).toThrow(CopyTermsNotCarriedError);
    expect(() => assertCopyCarriesTerms([3, v2.hash], COPY, [v1, v2])).toThrow(copy.copyTerms.predatesNotice('3', '2'));
    expect(() => assertCopyCarriesTerms([3, v2.hash], HOSTED, [v1, v2])).not.toThrow();
  });

  it('links its own page in the copy and the pinned marketing page hosted', () => {
    expect(termsHref(1, COPY)).toBe('#/terms/v1');
    expect(termsHref(undefined, COPY)).toBe('#/terms');
    expect(termsHref(1, HOSTED)).toBe('https://vaipakam.com/terms/v1');
    expect(termsHref(undefined, HOSTED)).toBe('https://vaipakam.com/terms');
  });
});

describe('the build reads the frozen Terms files (#4431 ruling C)', () => {
  function dir(files: Record<string, string>): string {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'terms-'));
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(d, name), body);
    return d;
  }
  const registry = (hash: string) =>
    `export const TERMS_VERSION_METAS = [\n  { version: 1, effective: '2026-12-07', canonicalMdKeccak256: '${hash}' },\n];\n`;

  it('reads the registry entries', () => {
    expect(parseTermsRegistry(registry(v1.hash))).toEqual([{ version: 1, effective: '2026-12-07', hash: v1.hash }]);
  });

  it('bundles a text that hashes to its registered value', () => {
    expect(loadBundledTerms(dir({ 'versions.ts': registry(v1.hash), 'v1.md': 'one' }))).toEqual([v1]);
  });

  it('refuses a text that does not, and a missing file', () => {
    expect(() => loadBundledTerms(dir({ 'versions.ts': registry(v1.hash), 'v1.md': 'one!' }))).toThrow(/hashes to/);
    expect(() => loadBundledTerms(dir({ 'versions.ts': registry(v1.hash) }))).toThrow(/missing/);
    expect(() => loadBundledTerms(dir({ 'versions.ts': '' }))).toThrow(/no versions/);
  });
});

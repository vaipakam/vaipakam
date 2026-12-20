import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAIN_ONLY_ENTRY, HOSTED_ENTRY, chainOnlyHtml } from './html';

const INDEX = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');

describe('the chain-only page (#4431)', () => {
  it('turns the real index.html into a page with no inline script and the boot entry', () => {
    const out = chainOnlyHtml(INDEX);
    expect(out).toContain(`src="${CHAIN_ONLY_ENTRY}"`);
    expect(out).not.toContain(HOSTED_ENTRY);
    for (const tag of out.match(/<script\b[^>]*>/gi) ?? []) expect(tag).toMatch(/\bsrc=/);
    expect(out).not.toContain('localStorage');
    expect(out).toContain('id="root"');
  });

  it('removes an inline script that a first pass would join from the halves of a split tag', () => {
    const page = `<html><body><scr<script>a()</script>ipt>b()</script><script type="module" src="${HOSTED_ENTRY}"></script></body></html>`;
    const out = chainOnlyHtml(page);
    expect(out).not.toContain('b()');
    for (const tag of out.match(/<script\b[^>]*>/gi) ?? []) expect(tag).toMatch(/\bsrc=/);
  });

  it('refuses a page without the hosted entry', () => {
    expect(() => chainOnlyHtml('<html><body></body></html>')).toThrow(/no \/src\/main.tsx/);
  });
});

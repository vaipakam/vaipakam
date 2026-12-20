import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BOOT_COPY } from './bootCopy';
import { CHAIN_ONLY_ENTRY, HOSTED_ENTRY, SLOW_BOOT_SECONDS, chainOnlyHtml } from './html';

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

  it('carries the slow-start notice in the page, shown by its style after the wait, with no script', () => {
    const out = chainOnlyHtml(INDEX);
    const splash = out.slice(out.indexOf('<div id="boot-splash">'));
    expect(splash).toContain(`<div class="boot-slow" role="status"><div class="boot-hint">${BOOT_COPY.slowHint}</div>`);
    expect(splash).toContain(`<a class="boot-reload" href="">${BOOT_COPY.slowReload}</a>`);
    const style = out.slice(out.indexOf('<style>'), out.indexOf('</style>'));
    expect(style).toContain(`animation: boot-slow-show 0s ${SLOW_BOOT_SECONDS}s forwards`);
    expect(style).toMatch(/#boot-splash \.boot-slow \{ visibility: hidden;/);
    expect(style).toMatch(/#boot-splash > \.boot-spinner \{[^}]*boot-slow-hide 0s 20s forwards/);
    expect(style).toMatch(/prefers-reduced-motion[\s\S]*#boot-splash > \.boot-spinner \{ animation: boot-slow-hide/);
  });

  it('refuses a page with no boot splash to carry the slow-start notice', () => {
    expect(() => chainOnlyHtml(`<html><head><style></style></head><body><script type="module" src="${HOSTED_ENTRY}"></script></body></html>`)).toThrow(
      /no boot splash/,
    );
  });

  it('leaves no inline script when removing one joins the halves of another', () => {
    const page = `<html><head><style></style></head><body><div class="boot-hint">Starting up…</div><scr<script>x</script>ipt>y()</script><script type="module" src="${HOSTED_ENTRY}"></script></body></html>`;
    const out = chainOnlyHtml(page);
    for (const tag of out.match(/<script\b[^>]*>/gi) ?? []) expect(tag).toMatch(/\bsrc=/);
    expect(out).not.toContain('y()');
  });

  it('refuses a page without the hosted entry', () => {
    expect(() => chainOnlyHtml('<html><body></body></html>')).toThrow(/no \/src\/main.tsx/);
  });
});

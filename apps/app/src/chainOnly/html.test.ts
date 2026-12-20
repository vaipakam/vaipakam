import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CHAIN_ONLY_ENTRY, HOSTED_ENTRY, STALL_AFTER_S, STALL_RELOAD, STALL_TEXT, chainOnlyHtml } from './html';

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

  it('keeps a slow-start notice that needs no script: shown by the stylesheet, reloaded by a plain link', () => {
    const out = chainOnlyHtml(INDEX);
    const splash = out.slice(out.indexOf('<div id="boot-splash">'));
    expect(splash).toMatch(/^<div id="boot-splash">\s*<div class="boot-stalled"/);
    expect(splash).toContain(STALL_TEXT);
    expect(splash).toContain(`<a class="boot-reload" href="">${STALL_RELOAD}</a>`);
    const head = out.slice(0, out.indexOf('</head>'));
    expect(head).toContain(`animation: boot-stall-show 0s ${STALL_AFTER_S}s forwards`);
    expect(head).toContain('@keyframes boot-stall-show');
  });

  it('refuses a page with no splash or head to carry the notice', () => {
    expect(() => chainOnlyHtml(`<html><body><script type="module" src="${HOSTED_ENTRY}"></script></body></html>`)).toThrow(/slow-start notice/);
  });

  it('removes an inline script that a first pass would join from the halves of a split tag', () => {
    const page = `<html><head></head><body><div id="boot-splash"></div><scr<script>a()</script>ipt>b()</script><script type="module" src="${HOSTED_ENTRY}"></script></body></html>`;
    const out = chainOnlyHtml(page);
    expect(out).not.toContain('b()');
    for (const tag of out.match(/<script\b[^>]*>/gi) ?? []) expect(tag).toMatch(/\bsrc=/);
  });

  it('refuses a page without the hosted entry', () => {
    expect(() => chainOnlyHtml('<html><body></body></html>')).toThrow(/no \/src\/main.tsx/);
  });
});

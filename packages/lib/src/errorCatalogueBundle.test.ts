import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ERROR_CATALOGUE } from '@vaipakam/contracts/error-catalogue';
import { catalogueModule, errorCatalogueBundlePlugin, packErrors, unpackErrors } from './errorCatalogueBundle';

const JSON_URL = new URL('../../contracts/src/errorCatalogue.json', import.meta.url);

describe('the error catalogue an app bundles', () => {
  it('keeps every error, in order, with all the decoder reads', () => {
    const kept = Object.entries(ERROR_CATALOGUE).map(([selector, { inputs: _i, source: _s, actor: _a, ...row }]) => [selector, row]);
    expect(kept.length).toBeGreaterThan(1000);
    expect(Object.entries(unpackErrors(packErrors(ERROR_CATALOGUE)))).toEqual(kept);
  });

  it('runs as a module of its own and gives the same rows', async () => {
    const code = catalogueModule(readFileSync(JSON_URL, 'utf8'));
    const mod = (await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as { default: { errors: unknown } };
    expect(mod.default.errors).toEqual(unpackErrors(packErrors(ERROR_CATALOGUE)));
  });

  it('leaves out only fields the decoder never reads', () => {
    const decoder = readFileSync(new URL('./decodeContractError.ts', import.meta.url), 'utf8');
    expect(decoder).not.toMatch(/\.(inputs|source|actor)\b/);
  });

  it('refuses a row whose name is not its signature’s', () => {
    expect(() => packErrors({ '0x00000000': { signature: 'A()', name: 'B' } })).toThrow(/named B/);
  });

  it('answers only for the catalogue’s own import', () => {
    const p = errorCatalogueBundlePlugin(() => '{"errors":{}}');
    const id = p.resolveId('./errorCatalogue.json', '/x/packages/contracts/src/errorCatalogue.ts');
    expect(p.load(id!)).toContain('unpackErrors');
    expect(p.resolveId('./errorCatalogue.json', '/x/other.ts')).toBeNull();
    expect(p.load('/x/other.json')).toBeNull();
  });
});

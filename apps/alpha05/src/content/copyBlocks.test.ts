import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { A, B, C } from '../shared/copy/tiers';
import { blocksNamedIn, blockSource } from './copyBlocks';
import { copy } from './copy';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOCKS = Object.keys(copy);

function* files(dir: string): Generator<string> {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) yield p;
  }
}

describe('each page’s text loads with the page (#4587)', () => {
  it('finds the blocks a module names a key of', () => {
    const named = (code: string) => blocksNamedIn(code, BLOCKS);
    expect(named(`text('repay.title')`)).toEqual(['repay']);
    expect(named('format(`inbox.${kind}`, v)')).toEqual(['inbox']);
    expect(named('copy.flow.deadlinePassed.text')).toEqual(['flow']);
    expect(named(`a ? "vault.x" : 'shell.brand'`)).toEqual(['shell', 'vault']);
  });

  it('takes no word for a key', () => {
    expect(blocksNamedIn(`role === 'lend' || offers.length > 0 || x.repay.y || 'unknown.key'`, BLOCKS)).toEqual([]);
  });

  it('writes a block that reads back the same', () => {
    const make = new Function('A', 'B', 'C', `return {${BLOCKS.map((b) => `${JSON.stringify(b)}:${blockSource(copy[b as keyof typeof copy])}`).join(',')}}`) as (...t: unknown[]) => unknown;
    expect(make(A, B, C)).toEqual(copy);
  });

  // A key whose block is a variable is not found in the module that builds
  // it, so whoever passes the block's name must name one of its keys too. A
  // new place is added here only once each of its callers does.
  it('builds a key from a variable block only where the callers name the block', () => {
    const leaves = new Set<string>();
    const collect = (n: object): void => {
      for (const [k, v] of Object.entries(n)) {
        leaves.add(k);
        if (typeof (v as { tier?: unknown }).tier !== 'string') collect(v as object);
      }
    };
    collect(copy);
    const places = new Set<string>();
    const callers: { file: string; block: string }[] = [];
    for (const f of files(SRC)) {
      if (f.endsWith('copyBlocks.ts')) continue;
      const code = fs.readFileSync(f, 'utf8');
      const file = path.relative(SRC, f).replaceAll('\\', '/');
      // A flow's stored-value key (`${KEY}.terms`, `${flowKey}.risk`) is no copy key.
      for (const m of code.matchAll(/`\$\{(\w+)\}\.(\w+)/g)) if (leaves.has(m[2]!) && !/key$/i.test(m[1]!)) places.add(file);
      for (const m of code.matchAll(/swapOrderKey\('(\w+)'|<ChainFindsNote[^>]*\bprefix="(\w+)"/g)) {
        callers.push({ file, block: (m[1] ?? m[2])! });
        expect(blocksNamedIn(code, BLOCKS), `${file} passes the block "${m[1] ?? m[2]}" and names none of its keys`).toContain(m[1] ?? m[2]);
      }
    }
    expect([...places].sort()).toEqual(['shared/claims/chainFinds.tsx', 'shared/eligibility/repay.ts']);
    expect(callers.length).toBeGreaterThanOrEqual(6);
  });
});

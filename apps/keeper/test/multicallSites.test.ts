/**
 * Every keeper batch read goes through `src/batchRead.ts`, the one place that
 * hands viem the Multicall3 address. The keeper's clients carry a transport
 * and no chain, so a bare `client.multicall(...)` without `multicallAddress`
 * throws locally before any request is sent: the pass reads nothing and, if
 * the throw is caught, completes as though there were nothing to do (#1946,
 * and the Terms announcement alert in wave 2). This test refuses a
 * `.multicall(` call anywhere else in the keeper's code, and checks that the
 * helper's own call passes the address.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const SCANNED = ['src', 'host', 'scripts'];
const HELPER = 'src/batchRead.ts';

function files(dir: string): string[] {
  let out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out = out.concat(files(p));
    else if (/\.(ts|mts|js|mjs)$/.test(name)) out.push(p);
  }
  return out;
}

/** The source with comments removed, so prose about `multicall()` is not a call. */
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');

/** A call or a reference to a client's multicall: `.multicall(`, `.multicall.call(`,
 *  `['multicall'](` or a destructured `{ multicall }`. */
const CALL = /\.multicall\s*[(.]|\[\s*['"`]multicall['"`]\s*\]|\{[^}]*\bmulticall\b[^}]*\}\s*=/;

describe('keeper multicall sites', () => {
  it('reads in batches only through the batch-read helper', () => {
    const offenders: string[] = [];
    for (const dir of SCANNED) {
      let all: string[];
      try {
        all = files(join(ROOT, dir));
      } catch {
        continue;
      }
      for (const f of all) {
        const rel = relative(ROOT, f);
        if (rel === HELPER) continue;
        code(readFileSync(f, 'utf8'))
          .split('\n')
          .forEach((line, i) => {
            if (CALL.test(line)) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
          });
      }
    }
    expect(offenders, 'call batchedRead / settledRead from src/batchRead.ts instead').toEqual([]);
  });

  it("passes the Multicall3 address on the helper's own call", () => {
    const src = code(readFileSync(join(ROOT, HELPER), 'utf8'));
    const calls = src.split(/\.multicall\s*\(/).slice(1);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.slice(0, c.indexOf('})'))).toMatch(/multicallAddress:\s*MULTICALL3_ADDRESS/);
  });
});

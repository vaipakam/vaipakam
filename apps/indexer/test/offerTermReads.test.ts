/**
 * Codex #4884 r5 — the type-based term-read rule
 * (`packages/lib/scripts/check-offer-term-reads.mjs`, run by the app's,
 * alpha05's and the indexer's typecheck): a read of a possibly dated offer's
 * stored term goes through the due-by rule, in the camelCase the apps carry
 * and in a database row's snake_case. Each refusal is shown on a fixture.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { check } from '../../../packages/lib/scripts/check-offer-term-reads.mjs';

const dir = mkdtempSync(join(tmpdir(), 'offer-term-reads-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** The offending reads of one fixture file, by line. */
function run(name: string, body: string): string[] {
  const sub = mkdtempSync(join(dir, `${name}-`));
  writeFileSync(join(sub, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, target: 'ES2022', noEmit: true }, include: ['*.ts'] }));
  writeFileSync(join(sub, 'f.ts'), body);
  return (check(join(sub, 'tsconfig.json')) as string[]).map((b) => b.replace(/^.*f\.ts:/, ''));
}

const RULE = `function offerTermNow(o: { durationDays: bigint | number; dueBy?: bigint | number | null }): number { return Number(o.durationDays); } // stored-term: the rule itself.\n`;

describe('term-read rule', () => {
  it('refuses a dated offer read for its stored term', () => {
    const bad = run('plain', `${RULE}interface O { offerType: number; durationDays: bigint; dueBy: bigint }\nexport const f = (o: O) => o.durationDays.toString();\n`);
    expect(bad).toEqual([expect.stringMatching(/^3: o\.durationDays reads a possibly dated offer's stored term/)]);
  });

  it('accepts the rule, a stated stored read, a write and a copy with its date', () => {
    const ok = run(
      'ok',
      `${RULE}interface O { offerType: number; durationDays: bigint; dueBy: bigint }
export const a = (o: O) => offerTermNow(o) + offerTermNow({ durationDays: o.durationDays, dueBy: o.dueBy });
// stored-term: sized from the stored figure on purpose.
export const b = (o: O) => o.durationDays;
export const c = (o: O) => { o.durationDays = 1n; };
export const d = (o: O) => ({ durationDays: String(o.durationDays), dueBy: o.dueBy });
`,
    );
    expect(ok).toEqual([]);
  });

  it('reads a shape typed undated (dueBy: 0n) as its stored term', () => {
    expect(run('undated', `interface P { offerType: number; durationDays: bigint; dueBy: 0n }\nexport const f = (p: P) => p.durationDays;\n`)).toEqual([]);
  });

  it('refuses an offer shape that cannot say whether it is dated', () => {
    expect(run('shape', `export interface O { offerType: number; durationDays: bigint }\n`)).toEqual([
      expect.stringMatching(/^1: an offer shape with durationDays but no dueBy/),
    ]);
  });

  it('applies the same rule to a database row (duration_days beside due_by)', () => {
    const bad = run('row', `interface Row { offer_type: number; duration_days: number; due_by: number | null }\nexport const f = (r: Row) => r.duration_days + 1;\n`);
    expect(bad).toEqual([expect.stringMatching(/^2: r\.duration_days reads a possibly dated offer's stored term/)]);
    expect(run('rowshape', `export interface Row { offer_type: number; duration_days: number }\n`)).toEqual([
      expect.stringMatching(/^1: an offer shape with duration_days but no due_by/),
    ]);
  });

  it('refuses an offer built without the date its shape carries', () => {
    const shape = `interface Row { offerType: number; durationDays: number; dueBy?: number | null }\n`;
    expect(run('built', `${shape}export const f = (): Row => ({ offerType: 1, durationDays: 30 });\n`)).toEqual([
      expect.stringMatching(/^2: builds an offer with durationDays but does not state its dueBy/),
    ]);
    expect(run('built-ok', `${shape}export const f = (r: Row): Row[] => [{ offerType: 1, durationDays: 30, dueBy: null }, { ...r, offerType: 1, durationDays: 30 }];\n`)).toEqual([]);
  });

  it('refuses a term read from an untyped chain record unless its date goes with it', () => {
    const body = (rest: string) => `${RULE}\nexport const f = (o: Record<string, unknown>) => ({ durationDays: o.durationDays as bigint${rest} });\n`;
    expect(run('raw', body(''))).toEqual([expect.stringMatching(/^3: o\.durationDays reads a possibly dated offer's stored term/)]);
    expect(run('raw-dated', body(', dueBy: o.dueBy as bigint'))).toEqual([]);
  });

  it('a type that allows a date does not vouch for a copy that leaves it out', () => {
    const bad = run('dropped', `interface O { durationDays: bigint; dueBy: bigint }
interface Row { durationDays: number; dueBy?: number | null }
export const f = (o: O): Row => ({ durationDays: Number(o.durationDays) });
`);
    expect(bad).toEqual([expect.stringMatching(/^3: o\.durationDays reads a possibly dated offer's stored term/)]);
  });
});

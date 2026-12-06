/**
 * #3945 — one read of the seed steps' cursor marks for a pass.
 *
 * The rental seed (`rentalRights.ts`), the Auto-lend book seed
 * (`autoLendBook.ts`) and the vault record seed (`userVaults.ts`) each keep a "seeded" mark and a progress row in
 * `indexer_cursor`. Each step used to read its own two rows, which cost the
 * pass one D1 query each before the scan on every pass, seeded or not. The pass
 * now reads all of them in this one query and hands each step its rows; a
 * step that finds its mark present is not called at all.
 */
import type { Env } from './env';

/** One `indexer_cursor` row a seed step reads. */
export interface SeedMark {
  kind: string;
  last_block: number;
}

/** The chain's rows of the six seed cursor kinds, in one D1 query. A static
 *  statement (six placeholders, no interpolation) so the #1149 schema guard
 *  still reads it. */
export async function readSeedMarks(
  db: Env['DB'],
  chainId: number,
  kinds: readonly [string, string, string, string, string, string],
): Promise<SeedMark[]> {
  return (
    (
      await db
        .prepare('SELECT kind, last_block FROM indexer_cursor WHERE chain_id = ? AND kind IN (?, ?, ?, ?, ?, ?)')
        .bind(chainId, ...kinds)
        .all<SeedMark>()
    ).results ?? []
  );
}

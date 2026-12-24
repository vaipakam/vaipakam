/** Types of the shared archive rules (#4944 r5), for the Worker's side. */

export interface ArchivedTable {
  name: string;
  schema: ReadonlyArray<{ name: string; pk?: number }>;
  rowCount: number;
  rows: ReadonlyArray<Record<string, unknown>>;
}
export interface ArchivedDocument {
  key: string;
  size: number;
  sha256: string;
}
/** What a table's rows are judged against from the archive's other tables. */
export interface ArchiveContext {
  preUpgradeOrders: boolean;
  withdrawnOrders: ReadonlySet<string>;
}

export class RestoreError extends Error {
  /** The one record at fault, named without its contents; unset when the
   *  whole archive is. */
  where?: string;
}
export function primaryKeyTypes(table: string): Readonly<Record<string, 'TEXT' | 'INTEGER'>> | undefined;
export const RE_DERIVABLE_TABLES: ReadonlySet<string>;
export function judgeSection<T extends ArchivedTable>(
  tables: readonly T[],
  options?: { main?: boolean; migrations?: readonly string[] | null; warn?: (message: string) => void },
): { importable: T[]; ctx: ArchiveContext; eraLossClears: string[] };
export function judgeRows(table: ArchivedTable, ctx?: ArchiveContext): void;
export function validateR2Key(key: unknown): string;
export function judgeR2Object(obj: ArchivedDocument, bytes: Uint8Array, digest: string): void;
export function legalRecordRefusal(archive: {
  d1: { archive: readonly ArchivedTable[] };
  r2: { objects: readonly ArchivedDocument[] };
}): { lines: string[]; message: string } | null;

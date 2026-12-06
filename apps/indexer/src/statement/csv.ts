/**
 * #4103 — the activity statement as CSV (LenderKitDesign §10). One line per
 * row, in the order the JSON gives them, with the same figures: the JSON and
 * the CSV are two renderings of one `Statement`, never two computations.
 *
 * Every cell is quoted, and a cell that a spreadsheet would read as a formula
 * (starting with =, +, -, @, a tab or a carriage return) is prefixed with an
 * apostrophe, so opening the file never runs anything. Amounts are never
 * negative, so no figure is altered by that guard.
 */
import type { Statement, StatementMark, StatementRow } from './build';

/** Network names and explorers for the networks the platform runs on. */
const NETWORKS: Readonly<Record<number, { name: string; explorer: string }>> = {
  1: { name: 'Ethereum', explorer: 'https://etherscan.io' },
  8453: { name: 'Base', explorer: 'https://basescan.org' },
  42161: { name: 'Arbitrum', explorer: 'https://arbiscan.io' },
  10: { name: 'Optimism', explorer: 'https://optimistic.etherscan.io' },
  137: { name: 'Polygon', explorer: 'https://polygonscan.com' },
  56: { name: 'BNB Chain', explorer: 'https://bscscan.com' },
  84532: { name: 'Base Sepolia', explorer: 'https://sepolia.basescan.org' },
  421614: { name: 'Arbitrum Sepolia', explorer: 'https://sepolia.arbiscan.io' },
  97: { name: 'BNB Testnet', explorer: 'https://testnet.bscscan.com' },
};

export function networkName(chainId: number): string {
  return NETWORKS[chainId]?.name ?? `Network ${chainId}`;
}

export function txLink(chainId: number, txHash: string): string {
  const n = NETWORKS[chainId];
  return n ? `${n.explorer}/tx/${txHash}` : '';
}

export const CSV_COLUMNS = [
  'date_time_utc',
  'network',
  'kind',
  'direction',
  'asset',
  'amount',
  'amount_base_units',
  'counter_asset',
  'counter_amount_base_units',
  'fee_base_units',
  'fee_asset',
  'value',
  'unit',
  'reason',
  'loan',
  'wallet_side',
  'tx_hash',
  'place_in_block',
  'tx_link',
  'rule',
  'note',
  'marks',
] as const;

/** One cell, quoted, with the formula guard. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

/** The reason cell: why the value is empty, or why a receipt carries no fee. */
export function reasonOf(r: StatementRow): string {
  const parts: string[] = [];
  if (r.valueReason) parts.push(r.priceDetail ? `${r.valueReason}: ${r.priceDetail}` : r.valueReason);
  if (r.feeReason) parts.push(r.feeReason);
  return parts.join(' ');
}

export function csvLine(r: StatementRow): string {
  return [
    new Date(r.at * 1000).toISOString().replace('.000Z', 'Z'),
    networkName(r.chainId),
    r.kind,
    r.direction,
    r.asset,
    r.amountDecimal,
    r.amount,
    r.counterAsset,
    r.counterAmount,
    r.fee,
    r.feeAsset,
    r.value,
    r.unit,
    reasonOf(r),
    r.loanId,
    r.side,
    r.txHash,
    r.txIndex === null ? `log ${r.logIndex}` : `tx ${r.txIndex}, log ${r.logIndex}`,
    txLink(r.chainId, r.txHash),
    r.rule,
    r.note,
    r.marks.join(' '),
  ]
    .map(csvCell)
    .join(',');
}

/**
 * One line for a statement-level mark (the index's reach, an unread event, a
 * range the index never read): its text in `note`, its code in `marks`, every
 * other cell empty, so a CSV read without the JSON still says what it lacks.
 */
export function csvMarkLine(m: StatementMark): string {
  return CSV_COLUMNS.map((c) => csvCell(c === 'kind' ? 'Statement mark' : c === 'note' ? m.text : c === 'marks' ? m.code : null)).join(',');
}

/**
 * The statement's CSV, as a stream of chunks: the header line, the rows, then
 * one line per statement-level mark (also whole in the JSON and counted in the
 * response's `X-Statement-Marks` header). An empty statement still carries its
 * mark lines.
 */
export function csvStream(st: Statement): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let i = -1;
  const CHUNK = 200;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < 0) {
        controller.enqueue(enc.encode(CSV_COLUMNS.join(',') + '\r\n'));
        i = 0;
        return;
      }
      if (i >= st.rows.length) {
        if (st.marks.length > 0) controller.enqueue(enc.encode(st.marks.map(csvMarkLine).join('\r\n') + '\r\n'));
        controller.close();
        return;
      }
      const part = st.rows.slice(i, i + CHUNK).map(csvLine);
      i += CHUNK;
      controller.enqueue(enc.encode(part.join('\r\n') + '\r\n'));
    },
  });
}

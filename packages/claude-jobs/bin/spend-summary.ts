/**
 * Print a run's spend log as Markdown (for the workflow's job summary).
 *
 *     tsx bin/spend-summary.ts <spend-log.jsonl> [cap-usd]
 */
import { readSpendLog, spendSummaryMarkdown } from '../src/ledger.ts';

const [file, cap] = process.argv.slice(2);
if (!file) {
  console.error('usage: spend-summary <spend-log.jsonl> [cap-usd]');
  process.exit(1);
}
console.log(spendSummaryMarkdown(readSpendLog(file), cap ? Number(cap) : undefined));

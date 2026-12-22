/**
 * Print a run's spend log as Markdown (for the workflow's job summary).
 *
 *     tsx bin/spend-summary.ts <spend-log.jsonl> [cap-usd]
 */
import { readSpendLog, spendSummaryMarkdown } from '../src/ledger.ts';

// pnpm forwards its `--` argument separator to the script; it is not an
// argument (the other job CLIs drop it the same way).
const [file, capArg, ...rest] = process.argv.slice(2).filter((a) => a !== '--');
const cap = capArg ? Number(capArg) : undefined;
if (!file || rest.length > 0 || (cap !== undefined && !(Number.isFinite(cap) && cap > 0))) {
  console.error('usage: spend-summary <spend-log.jsonl> [cap-usd]');
  process.exit(1);
}
console.log(spendSummaryMarkdown(readSpendLog(file), cap));

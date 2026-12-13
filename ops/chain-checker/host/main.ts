/**
 * The hourly entry (#4430), run by .github/workflows/chain-checker.yml.
 *
 * Environment:
 *   CHAIN_CHECKER_RPC_URLS  JSON object, chain id -> the checker's OWN node
 *                           endpoint (a second provider, never the indexer's).
 *                           A secret: never printed.
 *   INDEXER_ORIGIN          the indexer's public origin.
 *   CHAIN_CHECKER_PREVIOUS  the folder holding the last published status files
 *                           (absent on the first run).
 *   CHAIN_CHECKER_OUT       the folder this run writes its status files to.
 *   CHAIN_CHECKER_DESIRED   the desired-state files whose `keeper.armed` say
 *                           which keeper passes each chain arms
 *                           (comma-separated paths).
 *
 * Writes `<out>/<chainId>.json` per chain and `<out>/summary.json`, then, when
 * a problem stands, `problems` and `keys` to GITHUB_OUTPUT and exit code 1.
 * Exit code 2 is a run that failed before a verdict.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { chainReader } from '../src/chainReader';
import { indexApi } from '../src/indexApi';
import { NO_DEPLOYMENT, problems, safeKey, summary } from '../src/report';
import { checkChain, type ChainStatus } from '../src/run';
import { jsonRpc } from '../src/rpc';

function armedByChain(paths: readonly string[]): Map<number, Set<string>> {
  const bySlug = new Map<string, string[]>();
  for (const p of paths) {
    const d = JSON.parse(readFileSync(p, 'utf8')) as { keeper?: { armed?: Record<string, string[]> } };
    for (const [slug, flags] of Object.entries(d.keeper?.armed ?? {})) bySlug.set(slug, flags);
  }
  const out = new Map<number, Set<string>>();
  for (const [id, dep] of Object.entries(DEPLOYMENTS)) {
    const slug = (dep as { chainSlug?: string }).chainSlug;
    out.set(Number(id), new Set(slug ? (bySlug.get(slug) ?? []) : []));
  }
  return out;
}

async function main(): Promise<void> {
  const raw = process.env.CHAIN_CHECKER_RPC_URLS ?? '';
  let urls: Record<string, string>;
  try {
    urls = raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    throw new Error('CHAIN_CHECKER_RPC_URLS is not a JSON object (its value is not printed)');
  }
  const origin = process.env.INDEXER_ORIGIN ?? 'https://indexer.vaipakam.com';
  const prevDir = process.env.CHAIN_CHECKER_PREVIOUS ?? '';
  const outDir = process.env.CHAIN_CHECKER_OUT ?? 'chain-checker-out';
  const desired = (process.env.CHAIN_CHECKER_DESIRED ?? '').split(',').filter(Boolean);
  const armed = armedByChain(desired);
  const index = indexApi(origin);
  const health = await index.health();
  const now = new Date().toISOString();

  // The chains: every one the indexer reports, plus any the checker has a node for.
  const chainIds = [...new Set([...health.map((h) => h.chainId), ...Object.keys(urls).map(Number)])].sort((a, b) => a - b);
  const previous = new Map<number, ChainStatus>();
  const current: ChainStatus[] = [];
  for (const chainId of chainIds) {
    const prevPath = join(prevDir, `${chainId}.json`);
    const prev = prevDir && existsSync(prevPath) ? (JSON.parse(readFileSync(prevPath, 'utf8')) as ChainStatus) : null;
    if (prev) previous.set(chainId, prev);
    const dep = DEPLOYMENTS[chainId];
    const name = (dep as { chainSlug?: string } | undefined)?.chainSlug ?? `chain ${chainId}`;
    const url = urls[String(chainId)];
    if (!dep || !url) {
      const why = !dep ? NO_DEPLOYMENT : 'no checker node is configured';
      current.push({
        chainId,
        name,
        checkedAt: now,
        block: { number: null, source: null, indexLastBlock: null, indexAgeSeconds: null },
        checked: null,
        overdue: null,
        unchecked: [why],
        findings: prev?.findings ?? [],
        confirmed: [],
        activityRecheck: prev?.activityRecheck ?? [],
        autoLendPairs: prev?.autoLendPairs ?? [],
        line: `${name}: not checked this run (${why})`,
      });
      continue;
    }
    const chain = chainReader(jsonRpc(url), { diamond: dep.diamond, positionNft: (dep as { positionNFT: string }).positionNFT });
    current.push(
      await checkChain({
        chainId,
        name,
        diamond: dep.diamond,
        positionNft: (dep as { positionNFT: string }).positionNFT,
        chain,
        index,
        health: health.find((h) => h.chainId === chainId),
        armed: armed.get(chainId) ?? new Set(),
        previous: prev,
        now,
      }),
    );
  }

  mkdirSync(outDir, { recursive: true });
  for (const s of current) writeFileSync(join(outDir, `${s.chainId}.json`), `${JSON.stringify(s, null, 2)}\n`);
  writeFileSync(join(outDir, 'summary.json'), `${JSON.stringify(summary(current, now), null, 2)}\n`);
  for (const s of current) console.log(s.line);

  const found = problems(current, previous);
  if (found.length === 0) return;
  for (const p of found) console.log(`::error title=Chain checker::${p.text.replace(/[\r\n]+/g, ' ')}`);
  if (process.env.GITHUB_OUTPUT) {
    const delimiter = `EOF_${randomUUID()}`;
    const lines = found.map((p) => p.text.replace(/[\r\n]+/g, ' ').slice(0, 500));
    const keys = found.map((p) => safeKey(p.key)).sort().join(',');
    appendFileSync(process.env.GITHUB_OUTPUT, `problems<<${delimiter}\n${lines.join('\n')}\n${delimiter}\nkeys=${keys}\n`);
  }
  process.exitCode = 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : 'the chain checker failed');
  process.exit(2);
});

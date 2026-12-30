/**
 * #4103 — the activity statement's price at the event (LenderKitDesign §10).
 *
 * Two steps, both owned by the scan:
 *
 *  1. RECORD. After a block's handlers run, `pendingPriceStatements` lists
 *     every asset a mapped money event of that block moves (the rule table's
 *     asset of each rule, `rowTable.ts`) and inserts one `pending` row per
 *     (block, asset). An asset named through the loan (`{ loan: ... }`) is
 *     taken from the loan's `LoanInitiatedDetails`: from the block's own logs
 *     when the loan opened in it, else from the stored event.
 *
 *  2. READ. `fillStatementPrices` takes the oldest pending blocks and makes
 *     ONE batched read per block (`readPricesAt`): the unit of account's
 *     symbol, the price guard's answer for each asset, and each asset's
 *     decimals, all pinned to that block. A price the guard refuses is stored
 *     as `refused` with the refusal's name; the read is never retried for it,
 *     because the chain's answer at that block cannot change. A node that does
 *     not answer counts an attempt, and after `PRICE_READ_ATTEMPTS` the rows
 *     are `unreadable` with the reason, never filled with another block's
 *     price.
 *
 * The statement shows the stored answer and nothing else: a row with no
 * price row says "not recorded" (an event ingested before this build), a
 * pending one says so, and a refused or unreadable one gives its reason.
 */
import { hexToString, type Abi, type Address, type PublicClient } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { describeFailure } from '@vaipakam/lib/errorDescription';
import { MULTICALL3_ADDRESS } from '@vaipakam/lib/multicall';
import { anyTransportFailure } from '@vaipakam/lib/protocolKnobs';
import { extractRevertName } from '@vaipakam/lib/revertData';
import { itemsOf, rulesFor, type AssetRef, type Args } from './rowTable';

/** The D1 surface this module uses (structural, so tests can pass a fake). */
export interface PriceDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<unknown>;
    };
  };
}

/** A price read that never answers for a block is given up after this many tries. */
export const PRICE_READ_ATTEMPTS = 3;

const ZERO = '0x0000000000000000000000000000000000000000';
const isAddress = (v: unknown): v is string => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
const lower = (v: string) => v.toLowerCase();

/** The assets a loan's opening named. */
export interface LoanAssets {
  principal?: string;
  collateral?: string;
  prepay?: string;
}

/** A loan's assets from its `LoanInitiatedDetails` arguments (decoded, or as stored). */
export function loanAssetsFromDetails(args: Args): LoanAssets {
  const d = (args.details ?? {}) as Record<string, unknown>;
  const pick = (v: unknown) => (isAddress(v) && lower(v) !== ZERO ? lower(v) : undefined);
  return { principal: pick(d.principalAsset), collateral: pick(d.collateralAsset), prepay: pick(d.prepayAsset) };
}

/** The loan id an event names, as a decimal string, or null. */
function loanIdOf(args: Args, field = 'loanId'): string | null {
  const v = args[field];
  if (v === undefined || v === null) return null;
  try {
    return BigInt(String(v)).toString();
  } catch {
    return null;
  }
}

/**
 * The assets the mapped money events of one block move. Pure: `loans` gives
 * the assets of each loan an event names (by decimal id), `vpfi` the platform
 * token on this network. An asset that cannot be resolved (a loan with no
 * known opening, a network with no platform token) is left out: its rows then
 * read "not recorded", which is the truth.
 */
export function blockPriceAssets(
  logs: ReadonlyArray<{ eventName: string; args: Args }>,
  loans: ReadonlyMap<string, LoanAssets>,
  vpfi: string | undefined,
): string[] {
  const out = new Set<string>();
  const resolve = (ref: AssetRef, args: Args, loanField: string | undefined) => {
    if (ref === 'vpfi') {
      if (vpfi && isAddress(vpfi)) out.add(lower(vpfi));
      return;
    }
    if ('unstated' in ref) return;
    if ('arg' in ref) {
      const v = args[ref.arg];
      if (isAddress(v) && lower(v) !== ZERO) out.add(lower(v));
      return;
    }
    // A rule for an event settling several loans names its loan's field.
    const id = loanIdOf(args, loanField);
    const a = id === null || id === '0' ? undefined : loans.get(id)?.[ref.loan];
    if (a) out.add(a);
  };
  for (const log of logs) {
    for (const rule of rulesFor(log.eventName)) {
      for (const args of itemsOf(rule, log.args)) resolve(rule.asset, args, rule.loanArg);
    }
  }
  return [...out].sort();
}

/** The loan ids whose assets a block's mapped events need from the loan's opening. */
export function loansNeeded(logs: ReadonlyArray<{ eventName: string; args: Args }>): string[] {
  const out = new Set<string>();
  for (const log of logs) {
    for (const r of rulesFor(log.eventName)) {
      if (r.asset === 'vpfi' || !('loan' in r.asset)) continue;
      const id = loanIdOf(log.args, r.loanArg);
      if (id !== null && id !== '0') out.add(id);
    }
  }
  return [...out];
}

/**
 * Records the pending price rows of one block. Run after the block's handlers,
 * so a loan opened in an earlier block has its `LoanInitiatedDetails` stored.
 * Keyed and INSERT OR IGNORE, so a block recorded twice changes nothing and a
 * filled row is never reset to pending.
 */
export async function recordBlockPrices(opts: {
  db: PriceDb;
  chainId: number;
  blockNumber: number;
  blockAt: number;
  logs: ReadonlyArray<{ eventName: string; args: Args }>;
}): Promise<number> {
  const { db, chainId } = opts;
  const mapped = opts.logs.filter((l) => rulesFor(l.eventName).length > 0);
  if (mapped.length === 0) return 0;
  const loans = new Map<string, LoanAssets>();
  for (const l of opts.logs) {
    if (l.eventName !== 'LoanInitiatedDetails') continue;
    const id = loanIdOf(l.args);
    if (id !== null) loans.set(id, loanAssetsFromDetails(l.args));
  }
  const missing = loansNeeded(mapped).filter((id) => !loans.has(id));
  if (missing.length > 0) {
    const rows = await db
      .prepare(
        `SELECT CAST(json_extract(args_json, '$.loanId') AS TEXT) AS id, args_json
           FROM activity_events INDEXED BY idx_activity_payload_loan
          WHERE chain_id = ?1 AND loan_id IS NULL AND json_valid(args_json)
            AND CAST(json_extract(args_json, '$.loanId') AS INTEGER) IN (SELECT CAST(value AS INTEGER) FROM json_each(?2))
            AND kind = 'LoanInitiatedDetails'`,
      )
      .bind(chainId, JSON.stringify(missing))
      .all<{ id: string; args_json: string }>();
    for (const r of rows.results) {
      try {
        loans.set(BigInt(r.id).toString(), loanAssetsFromDetails(JSON.parse(r.args_json) as Args));
      } catch {
        // A stored record that does not parse names no asset; its rows read "not recorded".
      }
    }
  }
  const assets = blockPriceAssets(mapped, loans, getDeployment(chainId)?.vpfiToken);
  if (assets.length === 0) return 0;
  await db
    .prepare(
      `INSERT OR IGNORE INTO statement_prices (chain_id, block_number, asset, block_at)
       SELECT ?1, ?2, value, ?3 FROM json_each(?4)`,
    )
    .bind(chainId, opts.blockNumber, opts.blockAt, JSON.stringify(assets))
    .run();
  return assets.length;
}

/** One asset's answer at a block. */
export type PriceAnswer =
  | { status: 'priced'; price: string; priceDecimals: number; assetDecimals: number | null }
  | { status: 'refused'; reason: string; assetDecimals: number | null };

/** One block's answers: the unit of account, and each asset's. */
export interface BlockPrices {
  unit: string | null;
  answers: ReadonlyMap<string, PriceAnswer>;
}

const DECIMALS_ABI = [
  { type: 'function', name: 'decimals', inputs: [], outputs: [{ name: '', type: 'uint8' }], stateMutability: 'view' },
] as const satisfies Abi;

/** The unit of account's symbol from its bytes32, or null when it does not read as text. */
export function unitSymbol(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw)) return null;
  try {
    const s = hexToString(raw as `0x${string}`, { size: 32 }).replace(/\0+$/, '');
    return s.length > 0 && /^[\x20-\x7e]+$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

/**
 * ONE batched read at `blockNumber`: the unit of account's symbol, the price
 * guard's answer for each asset and each asset's decimals. A node failure on
 * any part throws, so the block is retried rather than half recorded; a
 * revert is the chain's answer and is stored by its name.
 */
export async function readPricesAt(opts: {
  client: PublicClient;
  diamond: Address;
  blockNumber: bigint;
  assets: readonly string[];
}): Promise<BlockPrices> {
  const contracts = [
    { address: opts.diamond, abi: DIAMOND_ABI_VIEM as Abi, functionName: 'getNumeraireSymbol' },
    ...opts.assets.flatMap((a) => [
      { address: opts.diamond, abi: DIAMOND_ABI_VIEM as Abi, functionName: 'getAssetPrice', args: [a as Address] },
      { address: a as Address, abi: DECIMALS_ABI as Abi, functionName: 'decimals' },
    ]),
  ];
  const results = (await opts.client.multicall({
    contracts,
    allowFailure: true,
    blockNumber: opts.blockNumber,
    multicallAddress: MULTICALL3_ADDRESS,
  })) as Array<{ status: 'success'; result: unknown } | { status: 'failure'; error: unknown }>;
  // An asset that is not a token answers its decimals with no data, which
  // viem reports as a chain answer; only a node failure throws.
  if (anyTransportFailure(results)) throw new Error('the price multicall failed at the node');
  const unitRes = results[0]!;
  const unit = unitRes.status === 'success' ? unitSymbol(unitRes.result) : null;
  const answers = new Map<string, PriceAnswer>();
  opts.assets.forEach((asset, i) => {
    const p = results[1 + i * 2]!;
    const d = results[2 + i * 2]!;
    const assetDecimals =
      d.status === 'success' && (typeof d.result === 'number' || typeof d.result === 'bigint') && Number(d.result) <= 255
        ? Number(d.result)
        : null;
    if (p.status === 'success') {
      const [price, decimals] = p.result as readonly [bigint, number];
      if (typeof price === 'bigint' && price > 0n) {
        answers.set(asset, { status: 'priced', price: price.toString(), priceDecimals: Number(decimals), assetDecimals });
      } else {
        answers.set(asset, { status: 'refused', reason: 'ZeroPrice', assetDecimals });
      }
    } else {
      answers.set(asset, { status: 'refused', reason: extractRevertName(p.error) ?? 'an unnamed refusal', assetDecimals });
    }
  });
  return { unit, answers };
}

/**
 * Fills the oldest pending blocks at or below `throughBlock`, at most
 * `maxBlocks` per call, one batched read per block. Returns the blocks filled.
 */
export async function fillStatementPrices(opts: {
  db: PriceDb;
  chainId: number;
  throughBlock: number;
  maxBlocks: number;
  /** May another block be read in this pass? Asked before each. */
  canRead: () => boolean;
  read: (blockNumber: bigint, assets: readonly string[]) => Promise<BlockPrices>;
}): Promise<number> {
  const { db, chainId } = opts;
  const pending = await db
    .prepare(
      `SELECT block_number, json_group_array(asset) AS assets
         FROM statement_prices
        WHERE chain_id = ?1 AND status = 'pending' AND block_number <= ?2
          AND block_number IN (
            SELECT DISTINCT block_number FROM statement_prices INDEXED BY idx_statement_prices_pending
             WHERE chain_id = ?1 AND status = 'pending' AND block_number <= ?2
             ORDER BY block_number LIMIT ?3)
        GROUP BY block_number ORDER BY block_number`,
    )
    .bind(chainId, opts.throughBlock, opts.maxBlocks)
    .all<{ block_number: number; assets: string }>();
  let filled = 0;
  for (const { block_number, assets: assetsJson } of pending.results) {
    if (!opts.canRead()) break;
    const assets = (JSON.parse(assetsJson) as string[]).sort();
    try {
      const got = await opts.read(BigInt(block_number), assets);
      const rows = assets.map((a) => {
        const ans = got.answers.get(a);
        return ans === undefined
          ? { a, s: 'unreadable', p: null, pd: null, ad: null, r: 'no answer for the asset in the read' }
          : ans.status === 'priced'
            ? { a, s: 'priced', p: ans.price, pd: ans.priceDecimals, ad: ans.assetDecimals, r: null }
            : { a, s: 'refused', p: null, pd: null, ad: ans.assetDecimals, r: ans.reason };
      });
      await db
        .prepare(
          `UPDATE statement_prices
              SET status = json_extract(v.value, '$.s'), price = json_extract(v.value, '$.p'),
                  price_decimals = json_extract(v.value, '$.pd'), asset_decimals = json_extract(v.value, '$.ad'),
                  reason = json_extract(v.value, '$.r'), unit = ?3
             FROM json_each(?4) AS v
            WHERE statement_prices.chain_id = ?1 AND statement_prices.block_number = ?2
              AND statement_prices.asset = json_extract(v.value, '$.a') AND statement_prices.status = 'pending'`,
        )
        .bind(chainId, block_number, got.unit, JSON.stringify(rows))
        .run();
      filled++;
    } catch (e) {
      await db
        .prepare(
          `UPDATE statement_prices
              SET read_attempts = read_attempts + 1, reason = ?3,
                  status = CASE WHEN read_attempts + 1 >= ?4 THEN 'unreadable' ELSE 'pending' END
            WHERE chain_id = ?1 AND block_number = ?2 AND status = 'pending'`,
        )
        .bind(chainId, block_number, describeFailure(e), PRICE_READ_ATTEMPTS)
        .run();
    }
  }
  return filled;
}

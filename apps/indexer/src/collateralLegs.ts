/**
 * #4537 part E — the collateral legs of basket loans and basket offers.
 *
 * A basket loan or offer pledges two or three ERC-20 collateral legs, and its
 * single-collateral columns (`collateral_asset`, `collateral_amount`) are
 * empty: the zero address and zero. The legs are the whole collateral, so
 * this lane reads them from the Diamond and keeps them in `collateral_legs`
 * (migration 0152), where every surface that shows a loan's or an offer's
 * collateral reads them.
 *
 * WHERE THE LEGS COME FROM. Until the leg events (`BasketLegsOpened` and the
 * per-leg moves) are on the contract, the legs come from the Diamond's own
 * views, `getLoanCollateral(loanId)` / `getOfferCollateral(offerId)`, read at
 * the pass's SETTLED block, the block the other heal lanes read at (#2201).
 * The views answer a kind (Single or Basket) and the leg list.
 *
 * THE LINE BOUND (#4537 A3b, migration 0156). Each leg carries the
 * borrower's line bound. `BasketLegsOffered` states it; `BasketLegsOpened`
 * does not, so a loan leg written from that event records it as unknown
 * (NULL), and a holder whose current read left any bound unknown is read
 * again from the view. The routes serve an unknown bound as `null`.
 *
 * WHEN A HOLDER IS READ. Each read is recorded in `collateral_leg_reads` with
 * the block it was taken at and what it found. A row is read again when an
 * event has touched it after that block (its `last_event_block`, #3921), and
 * only once the settled block has reached that event, so a read never stands
 * in for a state it did not see. The record names the state instead of
 * inferring it from the legs table: a holder whose read found no legs (a
 * deleted offer, a refused read) leaves the queue the same way as one that
 * found three.
 *
 * WHICH HOLDERS. Only rows whose single collateral is empty and which are not
 * stubs: a stub loan or offer carries a zero placeholder until its details
 * heal, so it waits for that heal first. A Single answer for such a row is a
 * disagreement worth knowing about, so it is logged; the row is recorded as
 * read so it does not hold the queue.
 *
 * WHOSE TURN. Loans and offers are one queue, taken in rotation
 * (`workRotation.ts`): a holder whose read keeps failing, or keeps being
 * refused after a read that found a basket, stays owed a read and never holds
 * the others back, of its own kind or the other (#4944 r5).
 */
import { type Address, type PublicClient } from 'viem';
import { isFunctionDoesNotExistRevert } from '@vaipakam/lib/contractRevert';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { DIAMOND_BASKET_ABI } from './diamondAbi';
import { affords, type Cost, type TickBudget } from './subrequestBudget';
import type { Env } from './env';
import { COLLATERAL_LEG_ROTATION_KIND, MAX_FAILED_ROWS, saveRotation, withRotationSave } from './workRotation';
import { LAST_EVENT_UPSERT_SET, lastEventBinds, type RowPosition } from './lastEvent';

export type LegHolderKind = 'loan' | 'offer';

/** One leg as the Diamond reports it. */
export interface CollateralLeg {
  asset: string;
  amount: bigint;
  openingCapBps: number;
  lenderCapBps: number;
  /** The borrower's line bound for the leg in basis points (0 = no bound);
   *  `null` when the source did not state it: `BasketLegsOpened` carries no
   *  bound, so a loan leg written from it waits for the lane's view read. */
  minLineBps: number | null;
}

/** What one read found. `refused` is the Diamond's own answer that it does
 *  not route the view (`FunctionDoesNotExist`), so no holder on it has legs
 *  to report. Both views answer normally for every id, one no holder has
 *  included, so nothing else is an answer: a node's passing fault, which the
 *  client reports as a revert too, is thrown and the read is tried again. */
export type LegReadResult =
  | { kind: 'single' }
  | { kind: 'basket'; legs: CollateralLeg[] }
  | { kind: 'refused' };

/** `LibVaipakam.CollateralKind`: Single = 0, Basket = 1. */
const COLLATERAL_KIND_BASKET = 1;

/** How many holders one pass reads at most, loans and offers together. */
export const LEG_READ_BATCH = 20;

/** The most legs a basket holds (design rule: 2 to 3 legs). */
const MAX_LEGS = 3;

/** One holder: the view read on the chain, then the write batch, which D1
 *  meters per statement (`meterD1`): the DELETE, one INSERT per leg and the
 *  read record's INSERT. Sized for the largest basket so a holder is only
 *  started when its whole batch fits. */
const LEG_READ_COST: Cost = { external: 1, d1Queries: 2 + MAX_LEGS };
/** The selection: one D1 read. */
const LEG_SELECTION_COST: Cost = { external: 0, d1Queries: 1 };

const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/** Read one holder's collateral from the Diamond at `atBlock`. */
export async function readCollateralLegs(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  holder: LegHolderKind,
  id: number,
  atBlock: bigint,
): Promise<LegReadResult> {
  let answer: readonly [
    number,
    readonly { asset: Address; amount: bigint; openingCapBps: number; lenderCapBps: number; minLineBps: number }[],
  ];
  try {
    answer = (await client.readContract({
      address: diamond,
      abi: DIAMOND_BASKET_ABI,
      functionName: holder === 'loan' ? 'getLoanCollateral' : 'getOfferCollateral',
      args: [BigInt(id)],
      blockNumber: atBlock,
    })) as typeof answer;
  } catch (err) {
    if (isFunctionDoesNotExistRevert(err)) return { kind: 'refused' };
    throw err;
  }
  const [kind, legs] = answer;
  if (Number(kind) !== COLLATERAL_KIND_BASKET) return { kind: 'single' };
  return {
    kind: 'basket',
    legs: legs.map((l) => ({
      asset: l.asset.toLowerCase(),
      amount: BigInt(l.amount),
      openingCapBps: Number(l.openingCapBps),
      lenderCapBps: Number(l.lenderCapBps),
      minLineBps: Number(l.minLineBps),
    })),
  };
}

/**
 * Record one read: the holder's legs replaced as a set, and the read itself,
 * in one D1 batch so the two never disagree.
 *
 * A refused read states nothing about the legs, so it touches none, and it
 * never replaces the record of a read that found a basket: that holder reads
 * `not-read` after its next event until a read answers, never as having no
 * legs.
 */
export async function recordLegRead(
  db: D1Database,
  chainId: number,
  holder: LegHolderKind,
  id: number,
  atBlock: bigint,
  result: LegReadResult,
  now: number,
): Promise<void> {
  if (result.kind === 'refused') {
    await db
      .prepare(
        `INSERT INTO collateral_leg_reads (chain_id, holder_kind, holder_id, read_block, found, updated_at)
         VALUES (?, ?, ?, ?, 'refused', ?)
         ON CONFLICT (chain_id, holder_kind, holder_id) DO UPDATE SET
           read_block = excluded.read_block, found = excluded.found, updated_at = excluded.updated_at
         WHERE excluded.read_block >= collateral_leg_reads.read_block
           AND collateral_leg_reads.found <> 'basket'`,
      )
      .bind(chainId, holder, id, Number(atBlock), now)
      .run();
    return;
  }
  const legs = result.kind === 'basket' ? result.legs : [];
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `DELETE FROM collateral_legs
          WHERE chain_id = ? AND holder_kind = ? AND holder_id = ? AND leg_index >= ?
            AND read_block <= ?`,
      )
      .bind(chainId, holder, id, legs.length, Number(atBlock)),
  ];
  legs.forEach((leg, index) => {
    statements.push(
      db
        .prepare(
          `INSERT INTO collateral_legs
             (chain_id, holder_kind, holder_id, leg_index, asset, amount,
              opening_cap_bps, lender_cap_bps, min_line_bps, read_block, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (chain_id, holder_kind, holder_id, leg_index) DO UPDATE SET
             asset = excluded.asset, amount = excluded.amount,
             opening_cap_bps = excluded.opening_cap_bps,
             lender_cap_bps = excluded.lender_cap_bps,
             min_line_bps = excluded.min_line_bps,
             read_block = excluded.read_block, updated_at = excluded.updated_at
           WHERE excluded.read_block >= collateral_legs.read_block`,
        )
        .bind(chainId, holder, id, index, leg.asset, leg.amount.toString(), leg.openingCapBps, leg.lenderCapBps, leg.minLineBps, Number(atBlock), now),
    );
  });
  statements.push(
    db
      .prepare(
        `INSERT INTO collateral_leg_reads (chain_id, holder_kind, holder_id, read_block, found, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (chain_id, holder_kind, holder_id) DO UPDATE SET
           read_block = excluded.read_block, found = excluded.found, updated_at = excluded.updated_at
         WHERE excluded.read_block >= collateral_leg_reads.read_block`,
      )
      .bind(chainId, holder, id, Number(atBlock), result.kind, now),
  );
  await db.batch(statements);
}

/**
 * Record a basket loan's leg stamps (BasketLegsStamped): the tier each leg
 * opened at and that tier's liquidation line, by the leg's index in the
 * loan's own order. A stamp is written once at opening and never changes, so
 * a replay writes the same figures; the position only moves forward.
 */
export async function recordBasketLegStamps(
  db: D1Database,
  chainId: number,
  loanId: number,
  tiers: readonly number[],
  lines: readonly number[],
  pos: RowPosition,
): Promise<void> {
  if (tiers.length !== lines.length) {
    // The event states one tier and one line per leg; a mismatch would be a
    // contract fault. Record nothing rather than pair them by guess.
    console.warn(`[collateralLegs] BasketLegsStamped for loan ${loanId} on chain ${chainId} has ${tiers.length} tiers and ${lines.length} lines; not recorded`);
    return;
  }
  const statements = tiers.map((tier, i) =>
    db
      .prepare(
        `INSERT INTO basket_leg_stamps
           (chain_id, loan_id, leg_index, tier, line_bps, last_event_block, last_event_tx_index, last_event_log_index)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (chain_id, loan_id, leg_index) DO UPDATE SET
           tier = excluded.tier, line_bps = excluded.line_bps, ${LAST_EVENT_UPSERT_SET}`,
      )
      .bind(chainId, loanId, i, tier, lines[i]!, ...lastEventBinds(pos)),
  );
  if (statements.length > 0) await db.batch(statements);
}

/** A loan or offer owed a leg read. `turn` is its place in the rotation: its
 *  id, the loan before the offer of the same id. */
export interface LegHolder {
  holder: LegHolderKind;
  id: number;
  turn: number;
}

/** The holders whose legs need a read at `atBlock`, from the one after the
 *  last this lane tried. */
export async function selectLegHolders(
  db: D1Database,
  chainId: number,
  atBlock: bigint,
  limit: number = LEG_READ_BATCH,
): Promise<LegHolder[]> {
  const rows = await db
    .prepare(
      `SELECT holder, id, turn FROM (
            SELECT 'loan' AS holder, h.loan_id AS id, h.loan_id * 2 + 0 AS turn FROM loans h
              LEFT JOIN collateral_leg_reads r
                ON r.chain_id = h.chain_id AND r.holder_kind = 'loan' AND r.holder_id = h.loan_id
              WHERE h.chain_id = ?1 AND h.is_stub = 0 AND h.collateral_asset = ?2
                AND h.asset_type = 0 AND h.collateral_asset_type = 0
                AND COALESCE(h.last_event_block, 0) <= ?3
                AND (r.read_block IS NULL OR r.read_block < COALESCE(h.last_event_block, 0)
                     OR (r.found = 'basket' AND EXISTS (
                       SELECT 1 FROM collateral_legs l
                        WHERE l.chain_id = r.chain_id AND l.holder_kind = r.holder_kind
                          AND l.holder_id = r.holder_id AND l.read_block = r.read_block
                          AND l.min_line_bps IS NULL)))
            UNION ALL
            SELECT 'offer' AS holder, h.offer_id AS id, h.offer_id * 2 + 1 AS turn FROM offers h
              LEFT JOIN collateral_leg_reads r
                ON r.chain_id = h.chain_id AND r.holder_kind = 'offer' AND r.holder_id = h.offer_id
              WHERE h.chain_id = ?1 AND h.is_stub = 0 AND h.collateral_asset = ?2
                AND h.asset_type = 0 AND h.collateral_asset_type = 0
                AND COALESCE(h.last_event_block, 0) <= ?3
                AND (r.read_block IS NULL OR r.read_block < COALESCE(h.last_event_block, 0)
                     OR (r.found = 'basket' AND EXISTS (
                       SELECT 1 FROM collateral_legs l
                        WHERE l.chain_id = r.chain_id AND l.holder_kind = r.holder_kind
                          AND l.holder_id = r.holder_id AND l.read_block = r.read_block
                          AND l.min_line_bps IS NULL)))
          )
        ORDER BY (turn > COALESCE((SELECT last_block FROM indexer_cursor WHERE chain_id = ?1 AND kind = ?4), -1)) DESC, turn ASC
        LIMIT ?5`,
    )
    .bind(chainId, ZERO_ADDRESS, Number(atBlock), COLLATERAL_LEG_ROTATION_KIND, limit)
    .all<LegHolder>();
  return (rows.results ?? []).map((r) => ({ holder: r.holder, id: Number(r.id), turn: Number(r.turn) }));
}

/**
 * The lane: read the legs of every basket loan and offer an event has touched
 * since its last read, at the settled block. Returns how many holders of each
 * kind it read, which the pass counts as detail refreshes (push invalidation).
 * A holder whose read fails is tried again on its next turn, and a few of them
 * end the lane for this tick.
 */
export async function refreshCollateralLegs(
  client: Pick<PublicClient, 'readContract'>,
  diamond: Address,
  chainId: number,
  env: Pick<Env, 'DB'>,
  budget: TickBudget,
  atBlock: bigint,
  now: number = Math.floor(Date.now() / 1000),
): Promise<{ loans: number; offers: number }> {
  const read = { loans: 0, offers: 0 };
  if (!affords(budget, LEG_SELECTION_COST)) return read;
  let lastTried: number | null = null;
  let failed = 0;
  for (const { holder, id, turn } of await selectLegHolders(env.DB, chainId, atBlock)) {
    if (failed >= MAX_FAILED_ROWS || !affords(budget, withRotationSave(LEG_READ_COST))) break;
    lastTried = turn;
    try {
      const result = await readCollateralLegs(client, diamond, holder, id, atBlock);
      if (result.kind === 'single') {
        console.warn(`[collateralLegs] ${holder} ${id} on chain ${chainId} has no single collateral recorded but the Diamond reports single collateral`);
      }
      await recordLegRead(env.DB, chainId, holder, id, atBlock, result, now);
    } catch (err) {
      failed += 1;
      console.warn(`[collateralLegs] ${holder} ${id} not read on chain ${chainId}; tried again on its next turn`, redactedError(err));
      continue;
    }
    if (holder === 'loan') read.loans += 1;
    else read.offers += 1;
  }
  if (lastTried !== null) await saveRotation(env.DB, chainId, COLLATERAL_LEG_ROTATION_KIND, lastTried);
  return read;
}

/** A leg as the routes serve it. `amount` is a decimal string. */
export interface StoredLeg {
  asset: string;
  amount: string;
  openingCapBps: number;
  lenderCapBps: number;
  /** The borrower's line bound in basis points (0 = no bound); `null` when
   *  it is not recorded yet (see migration 0156). Unknown, never 0. */
  minLineBps: number | null;
  /** A loan leg's stamp at opening (BasketLegsStamped): the tier it opened
   *  at and that tier's liquidation line in basis points. `null` on an
   *  offer's leg, and on a loan leg whose stamp is not recorded. */
  tierAtOpen: number | null;
  lineBpsAtOpen: number | null;
  readBlock: number;
}

/**
 * What a route serves for a holder's collateral legs.
 *
 * - `null`: the holder has single collateral (its own columns say so).
 * - `{ state: 'not-read' }`: its single collateral is empty, so it is a
 *   basket or a stub, and the legs have not been read since the last event
 *   that touched it. The legs are UNKNOWN, never "none".
 * - `{ state: 'read', ... }`: what the last read found, at `readBlock`.
 *   `found: 'basket'` carries the legs; `'single'` and `'refused'` carry none
 *   and say why.
 *
 * Legs from an older read than the row's last event are not served as
 * current: the row reads `not-read` until the lane catches up.
 */
export type CollateralLegsJson =
  | null
  | { state: 'not-read' }
  | { state: 'read'; found: 'basket' | 'single' | 'refused'; readBlock: number; legs: StoredLeg[] };

/** What the legs answer needs from a loan or offer row. */
export interface LegHolderRow {
  id: number;
  collateralAsset: string | null;
  assetType: number;
  collateralAssetType: number;
  lastEventBlock: number | null;
}

/** The legs answer for each holder row, in one read of each table. */
export async function collateralLegsJson(
  db: D1Database,
  chainId: number,
  holder: LegHolderKind,
  rows: readonly LegHolderRow[],
): Promise<Map<number, CollateralLegsJson>> {
  const out = new Map<number, CollateralLegsJson>();
  // A basket is an ERC-20 lending asset over ERC-20 legs with no single
  // collateral recorded. A rental (an NFT lending asset) also carries zero
  // collateral, so the asset types are part of the test: a rental is never
  // read as a basket.
  const empty = rows.filter(
    (r) =>
      r.assetType === 0 &&
      r.collateralAssetType === 0 &&
      (r.collateralAsset ?? '').toLowerCase() === ZERO_ADDRESS,
  );
  for (const r of rows) if (!empty.includes(r)) out.set(r.id, null);
  if (empty.length === 0) return out;
  const ids = empty.map((r) => r.id);
  // ONE statement, so the read record and its legs come from one snapshot:
  // a read committed between two separate queries could pair one read's
  // block and finding with another read's legs. Legs are joined on the read's
  // own block, so a leg row from any other read is never served under it.
  let joined: Awaited<ReturnType<typeof readJoinedLegs>>;
  try {
    joined = await readJoinedLegs(db, chainId, holder, ids, true).catch((err: unknown) => {
      // Before 0156 the bound column does not exist: serve every bound as
      // unknown rather than fail the route (a route must tolerate the
      // previous schema).
      if (!isMissingBoundColumn(err)) throw err;
      return readJoinedLegs(db, chainId, holder, ids, false);
    });
  } catch (err) {
    // A route must tolerate the previous schema (migrations land while the
    // old build serves, and a new build can serve before they land): before
    // 0152 no legs were ever read, which is exactly `not-read`.
    if (!isMissingTable(err)) throw err;
    for (const r of empty) out.set(r.id, { state: 'not-read' });
    return out;
  }
  const readBy = new Map<number, { read_block: number; found: 'basket' | 'single' | 'refused' }>();
  const legs = new Map<number, StoredLeg[]>();
  for (const row of joined) {
    const id = Number(row.holder_id);
    readBy.set(id, { read_block: Number(row.read_block), found: row.found });
    if (row.leg_index === null || row.asset === null || row.amount === null) continue;
    const list = legs.get(id) ?? [];
    list.push({
      asset: row.asset,
      amount: row.amount,
      openingCapBps: Number(row.opening_cap_bps),
      lenderCapBps: Number(row.lender_cap_bps),
      minLineBps: nullableNumber(row.min_line_bps),
      tierAtOpen: nullableNumber(row.stamp_tier),
      lineBpsAtOpen: nullableNumber(row.stamp_line_bps),
      readBlock: Number(row.read_block),
    });
    legs.set(id, list);
  }
  for (const r of empty) {
    const read = readBy.get(r.id);
    if (!read || Number(read.read_block) < (r.lastEventBlock ?? 0)) {
      out.set(r.id, { state: 'not-read' });
      continue;
    }
    out.set(r.id, {
      state: 'read',
      found: read.found,
      readBlock: Number(read.read_block),
      legs: read.found === 'basket' ? (legs.get(r.id) ?? []) : [],
    });
  }
  return out;
}

function isMissingTable(err: unknown): boolean {
  return err instanceof Error && /no such table: collateral_leg/.test(err.message);
}

/** Before 0156: no bound column and no stamps table. */
function isMissingBoundColumn(err: unknown): boolean {
  return err instanceof Error && /no such (column: (l\.)?min_line_bps|table: basket_leg_stamps)/.test(err.message);
}

const nullableNumber = (v: number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

/** The joined read behind {@link collateralLegsJson}. `withBound` false is
 *  the pre-0156 shape, which serves every bound and stamp as unknown (NULL). Two fixed
 *  statements rather than one with a column spliced in, so the SQL-vs-schema
 *  guard reads both. */
async function readJoinedLegs(
  db: D1Database,
  chainId: number,
  holder: LegHolderKind,
  ids: readonly number[],
  withBound: boolean,
) {
  type Row = {
    holder_id: number;
    read_block: number;
    found: 'basket' | 'single' | 'refused';
    leg_index: number | null;
    asset: string | null;
    amount: string | null;
    opening_cap_bps: number | null;
    lender_cap_bps: number | null;
    min_line_bps: number | null;
    stamp_tier: number | null;
    stamp_line_bps: number | null;
  };
  const stmt = withBound
    ? db.prepare(
        `SELECT r.holder_id, r.read_block, r.found,
                l.leg_index, l.asset, l.amount, l.opening_cap_bps, l.lender_cap_bps, l.min_line_bps,
                s.tier AS stamp_tier, s.line_bps AS stamp_line_bps
           FROM collateral_leg_reads r
           LEFT JOIN collateral_legs l
             ON l.chain_id = r.chain_id AND l.holder_kind = r.holder_kind
            AND l.holder_id = r.holder_id AND l.read_block = r.read_block
            AND r.found = 'basket'
           LEFT JOIN basket_leg_stamps s
             ON s.chain_id = l.chain_id AND l.holder_kind = 'loan'
            AND s.loan_id = l.holder_id AND s.leg_index = l.leg_index
          WHERE r.chain_id = ? AND r.holder_kind = ?
            AND r.holder_id IN (SELECT value FROM json_each(?))
          ORDER BY r.holder_id, l.leg_index`,
      )
    : db.prepare(
        `SELECT r.holder_id, r.read_block, r.found,
                l.leg_index, l.asset, l.amount, l.opening_cap_bps, l.lender_cap_bps, NULL AS min_line_bps,
                NULL AS stamp_tier, NULL AS stamp_line_bps
           FROM collateral_leg_reads r
           LEFT JOIN collateral_legs l
             ON l.chain_id = r.chain_id AND l.holder_kind = r.holder_kind
            AND l.holder_id = r.holder_id AND l.read_block = r.read_block
            AND r.found = 'basket'
          WHERE r.chain_id = ? AND r.holder_kind = ?
            AND r.holder_id IN (SELECT value FROM json_each(?))
          ORDER BY r.holder_id, l.leg_index`,
      );
  return (await stmt.bind(chainId, holder, JSON.stringify(ids)).all<Row>()).results ?? [];
}

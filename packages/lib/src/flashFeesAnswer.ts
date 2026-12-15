/**
 * #4547 — the ONE shape of what single-transaction lending has paid a
 * lender, per lending asset, and the ONE rule that sums it. The index that
 * answers and every app that reads it share this module:
 *
 *   GET /statements/{address}/flash-fees?chainId=
 *     → {@link FlashFeesAnswer}
 *
 * The figures are the lender's own fee received, as each `FlashLoanSource`
 * event states it (`lenderPart`, the statement's "Flash loan fee received"
 * row), summed per asset:
 *  - to date: every such event the index holds;
 *  - over the last 30 days: those in the 30 days before the time the index
 *    has read the chain to (`asOf`). When the index states no such time, the
 *    30-day figure is not stated (null), never guessed from the device clock.
 *
 * Past facts about the wallet's own money only: never a rate, a forecast or a
 * comparison. The parser refuses an answer for another wallet or network, an
 * amount that is not a whole number, and a 30-day figure above the figure to
 * date, so an app never shows a sum the answer does not support. It is pure.
 */

export const FLASH_FEES_NOTICE = 'past-facts-not-a-forecast';
/** The look-back of the recent figure, in days. */
export const FLASH_FEES_WINDOW_DAYS = 30;
const WINDOW_SEC = FLASH_FEES_WINDOW_DAYS * 86_400;

/** One fee received, as the index read it from a `FlashLoanSource` event. */
export interface FlashFeeEvent {
  /** The lending asset, any case. */
  asset: string;
  /** `lenderPart`, as a decimal string. */
  lenderPart: string;
  /** The block's time, unix seconds. */
  blockAt: number;
}

/** What single-transaction lending has paid in one lending asset. */
export interface FlashFeesAsset {
  /** The lending asset, lower case. */
  asset: string;
  /** Every fee received the index holds, summed. */
  toDate: bigint;
  /** The fees received in the 30 days before `asOf`; null when the answer
   *  states no `asOf`. */
  last30Days: bigint | null;
  /** How many draws paid a fee (one per `FlashLoanSource` event). */
  draws: number;
}

export interface FlashFeesAnswer {
  chainId: number;
  /** The lender, lower case. */
  address: string;
  /** The time the index has read the chain to, unix seconds: every event in a
   *  block before it is counted. Null when the index states none. */
  asOf: number | null;
  windowDays: typeof FLASH_FEES_WINDOW_DAYS;
  notice: typeof FLASH_FEES_NOTICE;
  /** One row per asset that has paid a fee, ordered by asset. An asset with no
   *  row has paid nothing up to `asOf`. */
  assets: FlashFeesAsset[];
}

const WHOLE_RE = /^(0|[1-9][0-9]*)$/;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/;

/**
 * The per-asset sums. An event whose amount is not a whole number or whose
 * asset is not an address is not summed and is counted in `unreadable`, so
 * the caller can refuse rather than state a short sum. An event at or after
 * `asOf` is left out of both figures: the index has not read that far.
 */
export function sumFlashFees(events: readonly FlashFeeEvent[], asOf: number | null): { assets: FlashFeesAsset[]; unreadable: number } {
  const by = new Map<string, FlashFeesAsset>();
  let unreadable = 0;
  for (const e of events) {
    const asset = typeof e.asset === 'string' ? e.asset.toLowerCase() : '';
    if (!ADDRESS_RE.test(asset) || typeof e.lenderPart !== 'string' || !WHOLE_RE.test(e.lenderPart) || !Number.isSafeInteger(e.blockAt)) {
      unreadable += 1;
      continue;
    }
    if (asOf !== null && e.blockAt >= asOf) continue;
    const part = BigInt(e.lenderPart);
    const row = by.get(asset) ?? { asset, toDate: 0n, last30Days: asOf === null ? null : 0n, draws: 0 };
    row.toDate += part;
    row.draws += 1;
    if (asOf !== null && row.last30Days !== null && e.blockAt >= asOf - WINDOW_SEC) row.last30Days += part;
    by.set(asset, row);
  }
  const assets = [...by.values()].sort((a, b) => (a.asset < b.asset ? -1 : a.asset > b.asset ? 1 : 0));
  return { assets, unreadable };
}

/** The answer as JSON: amounts as decimal strings. */
export function flashFeesJson(a: FlashFeesAnswer): Record<string, unknown> {
  return {
    chainId: a.chainId,
    address: a.address,
    asOf: a.asOf,
    windowDays: a.windowDays,
    notice: a.notice,
    assets: a.assets.map((r) => ({
      asset: r.asset,
      toDate: r.toDate.toString(),
      last30Days: r.last30Days === null ? null : r.last30Days.toString(),
      draws: r.draws,
    })),
  };
}

export class FlashFeesShapeError extends Error {
  constructor(why: string) {
    super(`The index's single-transaction fee answer ${why}.`);
    this.name = 'FlashFeesShapeError';
  }
}

function whole(v: unknown, what: string): bigint {
  if (typeof v !== 'string' || !WHOLE_RE.test(v)) throw new FlashFeesShapeError(`gave ${what} that is not a whole number`);
  return BigInt(v);
}

/** The answer read back, for `chainId` and `address` only. Throws
 *  {@link FlashFeesShapeError} on any departure from the shape. */
export function parseFlashFeesAnswer(body: unknown, chainId: number, address: string): FlashFeesAnswer {
  if (body === null || typeof body !== 'object') throw new FlashFeesShapeError('is not an object');
  const b = body as Record<string, unknown>;
  if (b.chainId !== chainId) throw new FlashFeesShapeError('named another network');
  if (typeof b.address !== 'string' || b.address.toLowerCase() !== address.toLowerCase()) throw new FlashFeesShapeError('named another wallet');
  if (b.notice !== FLASH_FEES_NOTICE) throw new FlashFeesShapeError('did not state its basis');
  if (b.windowDays !== FLASH_FEES_WINDOW_DAYS) throw new FlashFeesShapeError('stated another look-back');
  const asOf = b.asOf === null ? null : typeof b.asOf === 'number' && Number.isSafeInteger(b.asOf) && b.asOf > 0 ? b.asOf : undefined;
  if (asOf === undefined) throw new FlashFeesShapeError('gave a reach that is not a time');
  if (!Array.isArray(b.assets)) throw new FlashFeesShapeError('gave no list of assets');
  const seen = new Set<string>();
  const assets = b.assets.map((raw): FlashFeesAsset => {
    if (raw === null || typeof raw !== 'object') throw new FlashFeesShapeError('gave an asset row that is not an object');
    const r = raw as Record<string, unknown>;
    const asset = typeof r.asset === 'string' ? r.asset.toLowerCase() : '';
    if (!ADDRESS_RE.test(asset)) throw new FlashFeesShapeError('gave an asset that is not an address');
    if (seen.has(asset)) throw new FlashFeesShapeError('named one asset twice');
    seen.add(asset);
    const toDate = whole(r.toDate, 'a figure to date');
    const last30Days = r.last30Days === null ? null : whole(r.last30Days, 'a 30-day figure');
    if ((asOf === null) !== (last30Days === null)) throw new FlashFeesShapeError('stated a 30-day figure without a reach, or none with one');
    if (last30Days !== null && last30Days > toDate) throw new FlashFeesShapeError('stated more over 30 days than to date');
    if (typeof r.draws !== 'number' || !Number.isSafeInteger(r.draws) || r.draws < 1) throw new FlashFeesShapeError('gave a count of draws that is not a whole number above zero');
    return { asset, toDate, last30Days, draws: r.draws };
  });
  return { chainId, address: address.toLowerCase(), asOf, windowDays: FLASH_FEES_WINDOW_DAYS, notice: FLASH_FEES_NOTICE, assets };
}

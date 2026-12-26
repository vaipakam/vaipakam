/**
 * #3882 — the two rental reads of the public data feed (ProjectKitDesign.md
 * §6 and §12), served at `/public/v1/rentals/by-collection` and
 * `/public/v1/rentals/may-use`:
 *
 *   by-collection  each active rental of ONE collection (optionally one
 *                  token): rental id, token id, user, expiry, quantity and
 *                  the owner of the vault holding the item; paginated by
 *                  rental id.
 *   may-use        the active rentals in ONE collection that name ONE
 *                  address as user (optionally one token).
 *
 * WHY THEY ARE PUBLIC. Every row restates one `VaultRentalUpdated` event,
 * which the chain already publishes; an ERC-721 renter can also be read from
 * the owner's vault. The routes are a convenience over that data. They do not
 * hide who rents: by-collection lists every renter of a collection.
 *
 * WHAT THEY NEVER DO. Each reads `rental_rights`, the rental's loan status,
 * and the cursor and latest recorded block time for `asOf`, so it can never join anything the
 * platform keeps for a wallet (alert links, subscriptions, settings). Each takes exactly one collection, and may-use
 * exactly one user: a repeated parameter, a list or a wildcard is refused.
 * `publicFeedContract.test.ts` holds both.
 *
 * ACTIVE is judged at `activeAt` by the vault's own comparison
 * (`expires >= activeAt`, `isActiveRental`), and a rental whose loan has
 * ended is left out (`ACTIVE_RENTAL_SQL`). `activeAt` is the later of the
 * server's clock and the chain time the index holds at or below `asOf`
 * (`rentalActiveAt`), so a server clock behind the chain cannot show a rental
 * the chain already treats as ended. An expiry is a time, not an event, so a
 * rental past its expiry is not active even when the indexer has seen no
 * block since. Each answer states `asOf` (the block the clearings are known
 * through, and the chain time held for it) and `activeAt`. The answer can
 * say "ended" a few seconds before the chain's newest block does: the safe
 * side.
 *
 * The chain time is read from `activity_events` (the latest recorded block
 * time at or below the cursor), which, like `rental_rights`, the indexer
 * rebuilds from the chain alone and which holds nothing kept for a wallet.
 */
import { type Env } from './env';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { chainNotServed, requestedChainId } from './servedChain';
import { CURSOR_KIND } from './chainIndexer';
import { ACTIVE_RENTAL_SQL, RENTAL_SEED_CURSOR_KIND, rentalActiveAt } from './rentalRights';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const TOKEN_ID_RE = /^\d{1,78}$/;
const CURSOR_RE = /^\d{1,18}$/;

/** Rows per by-collection page. */
export const RENTALS_PAGE = 200;
/** The most rentals may-use returns for one user in one collection. */
export const MAY_USE_CAP = 500;

const UINT256_LIMIT = 2n ** 256n;

function json(body: unknown, status = 200, cacheSeconds = 30): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store',
    },
  });
}

/**
 * The single value of `name`, or a refusal. A repeated parameter (a list in
 * disguise), a comma list or a wildcard fails `re`, so the refusal is the
 * same for all of them.
 */
function one(url: URL, name: string, re: RegExp, required: boolean): { value: string | null } | { refusal: Response } {
  const all = url.searchParams.getAll(name);
  if (all.length === 0) {
    return required ? { refusal: json({ error: 'missing-parameter', parameter: name }, 400, 60) } : { value: null };
  }
  if (all.length > 1 || !re.test(all[0])) {
    return { refusal: json({ error: 'one-value-required', parameter: name }, 400, 60) };
  }
  return { value: all[0] };
}

/** A token id as stored: decimal, no leading zeros, within uint256. */
function tokenIdOf(raw: string | null): string | null | undefined {
  if (raw === null) return null;
  const v = BigInt(raw);
  return v < UINT256_LIMIT ? v.toString() : undefined;
}

interface RentalAsOf {
  block: number | null;
  chainTime: number | null;
}

/** The answer while the chain's rental table is not yet seeded from history. */
function notSeeded(): Response {
  return json(
    {
      error: 'rentals-index-building',
      reason: 'The rental table for this network is still being filled from the rental events already indexed, so a list now could leave rentals out.',
    },
    503,
    0,
  );
}

/**
 * The block the clearings are known through (`block`), and the latest block
 * time the index has recorded on this network at or below it (`chainTime`;
 * a floor of that block's own time, which the index does not store). Read
 * before the rentals, so every clearing at or below `block` is in the answer.
 * Null when the rental table is not yet seeded (`seedRentalRights`).
 *
 * `activity_events` is read for that one value only: the largest block time
 * for the network at or below the cursor. No row, participant, loan or offer
 * column is selected or filtered on, and nothing from it meets a rental row;
 * `rentalRights.test.ts` holds that.
 */
async function readAsOf(env: Env, chainId: number): Promise<RentalAsOf | null> {
  const row = await env.DB.prepare(
    `SELECT c.last_block AS last_block,
            (SELECT a.block_at FROM activity_events a
              WHERE a.chain_id = c.chain_id AND a.block_number <= c.last_block AND a.block_at IS NOT NULL
              ORDER BY a.block_number DESC LIMIT 1) AS chain_time,
            (SELECT 1 FROM indexer_cursor s WHERE s.chain_id = c.chain_id AND s.kind = ?) AS seeded
       FROM indexer_cursor c
      WHERE c.chain_id = ? AND c.kind = ?`,
  )
    .bind(RENTAL_SEED_CURSOR_KIND, chainId, CURSOR_KIND)
    .first<{ last_block: number; chain_time: number | null; seeded: number | null }>();
  if (!row || row.seeded !== 1) return null;
  return { block: row.last_block, chainTime: row.chain_time };
}

interface RentalDbRow {
  loan_id: number;
  token_id: string;
  owner: string;
  user: string;
  expires: number;
  quantity: string;
}

function rentalOf(r: RentalDbRow) {
  return {
    rentalId: String(r.loan_id),
    tokenId: r.token_id,
    user: r.user,
    expires: r.expires,
    quantity: r.quantity,
    owner: r.owner,
  };
}

/** GET /rentals/by-collection?chainId=&collection=[&tokenId=][&cursor=] */
export async function handleRentalsByCollection(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const collection = one(url, 'collection', ADDRESS_RE, true);
  if ('refusal' in collection) return collection.refusal;
  const tokenRaw = one(url, 'tokenId', TOKEN_ID_RE, false);
  if ('refusal' in tokenRaw) return tokenRaw.refusal;
  const cursor = one(url, 'cursor', CURSOR_RE, false);
  if ('refusal' in cursor) return cursor.refusal;
  const tokenId = tokenIdOf(tokenRaw.value);
  if (tokenId === undefined) return json({ error: 'one-value-required', parameter: 'tokenId' }, 400, 60);

  try {
    const asOf = await readAsOf(env, chainId);
    if (!asOf) return notSeeded();
    const activeAt = rentalActiveAt(Date.now() / 1000, asOf.chainTime);
    const res = await env.DB.prepare(
      `SELECT loan_id, token_id, owner, user, expires, quantity
         FROM rental_rights
        WHERE chain_id = ? AND collection = ? AND (? IS NULL OR token_id = ?)
          AND ${ACTIVE_RENTAL_SQL} AND loan_id > ?
        ORDER BY loan_id
        LIMIT ?`,
    )
      .bind(
        chainId,
        collection.value!.toLowerCase(),
        tokenId,
        tokenId,
        activeAt,
        cursor.value === null ? -1 : Number(cursor.value),
        RENTALS_PAGE + 1,
      )
      .all<RentalDbRow>();
    const rows = res.results ?? [];
    const page = rows.slice(0, RENTALS_PAGE);
    return json({
      collection: collection.value!.toLowerCase(),
      tokenId,
      asOf,
      activeAt,
      rentals: page.map(rentalOf),
      nextCursor: rows.length > RENTALS_PAGE ? String(page[page.length - 1].loan_id) : null,
    });
  } catch (err) {
    console.error('[rentals] by-collection read failed', redactedError(err));
    return json({ error: 'rentals-unavailable' }, 503, 0);
  }
}

/** GET /rentals/may-use?chainId=&collection=&user=[&tokenId=] */
export async function handleRentalsMayUse(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const chainId = requestedChainId(url);
  const notServed = chainNotServed(env, chainId);
  if (notServed) return notServed;
  const collection = one(url, 'collection', ADDRESS_RE, true);
  if ('refusal' in collection) return collection.refusal;
  const user = one(url, 'user', ADDRESS_RE, true);
  if ('refusal' in user) return user.refusal;
  const tokenRaw = one(url, 'tokenId', TOKEN_ID_RE, false);
  if ('refusal' in tokenRaw) return tokenRaw.refusal;
  const tokenId = tokenIdOf(tokenRaw.value);
  if (tokenId === undefined) return json({ error: 'one-value-required', parameter: 'tokenId' }, 400, 60);

  try {
    const asOf = await readAsOf(env, chainId);
    if (!asOf) return notSeeded();
    const activeAt = rentalActiveAt(Date.now() / 1000, asOf.chainTime);
    const res = await env.DB.prepare(
      `SELECT loan_id, token_id, owner, user, expires, quantity
         FROM rental_rights
        WHERE chain_id = ? AND collection = ? AND user = ? AND (? IS NULL OR token_id = ?)
          AND ${ACTIVE_RENTAL_SQL}
        ORDER BY loan_id
        LIMIT ?`,
    )
      .bind(
        chainId,
        collection.value!.toLowerCase(),
        user.value!.toLowerCase(),
        tokenId,
        tokenId,
        activeAt,
        MAY_USE_CAP + 1,
      )
      .all<RentalDbRow>();
    const rows = res.results ?? [];
    return json({
      collection: collection.value!.toLowerCase(),
      user: user.value!.toLowerCase(),
      tokenId,
      asOf,
      activeAt,
      rentals: rows.slice(0, MAY_USE_CAP).map(rentalOf),
      // True when the address holds more than the cap in this collection;
      // the list then holds the first MAY_USE_CAP by rental id.
      truncated: rows.length > MAY_USE_CAP,
    });
  } catch (err) {
    console.error('[rentals] may-use read failed', redactedError(err));
    return json({ error: 'rentals-unavailable' }, 503, 0);
  }
}

/** The stand-in Worker's control surface, for specs that change its posture. */
export const STUB_PORT = Number(process.env.ALPHA05_E2E_STUB_PORT ?? 8789);
export const STUB_ORIGIN = `http://127.0.0.1:${STUB_PORT}`;

/** Put every stand-in setting back as it started: the index live, no
 *  unplaced loans, no added inbox rows, a fresh alert service, an empty
 *  signed-order book that follows the chain. The suite
 *  calls it after every test (`lib/wallet.ts`); a spec need not. */
export async function resetStandIns(): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/reset`, { method: 'POST' });
  if (!res.ok) throw new Error(`stub refused reset: ${res.status}`);
}

export type IndexPosture = 'live' | 'stale' | 'down' | 'other-diamond' | 'schema-pending' | 'rebuilding' | 'behind' | 'replay-unsaid';

/** Put the stand-in index into a posture: `stale` reports a cursor half an
 *  hour old, `down` answers 503, `other-diamond` reports a Diamond this
 *  build does not bind to, `rebuilding` and `behind` state a rebuild and a
 *  gap in blocks (#3733), `replay-unsaid` answers without that statement.
 *  `live` restores the chain-hydrated answer. */
export async function setIndexPosture(posture: IndexPosture): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/index-posture`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ posture }),
  });
  if (!res.ok) throw new Error(`stub refused posture ${posture}: ${res.status}`);
}

/** Set how many loans on a pair `/loans/recent` reports as having terms the
 *  index has not confirmed (`{ count: 0, capped: false }` restores none). */
export async function setUnplacedLoans(count: number, capped: boolean): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/unplaced`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ count, capped }),
  });
  if (!res.ok) throw new Error(`stub refused unplaced ${count}: ${res.status}`);
}

/** Add inbox rows for `recipient` that the fixture chain cannot produce by
 *  itself (each row's `kind` and the fields it names; the stand-in stamps
 *  the rest after every chain row). */
export async function addNotifications(recipient: string, rows: Record<string, unknown>[]): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/notifications`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipient, rows }) });
  if (!res.ok) throw new Error(`stub refused notifications: ${res.status}`);
}

/** What `/activity?wallet=` adds for `wallet` (#3677): rows the fixture
 *  cannot reach, the pending lane (`null`: not known), repaired endings and
 *  the index's completeness flag. Cleared by the suite's reset. */
export async function setWalletActivity(wallet: string, extra: { events?: Record<string, unknown>[]; pending?: Record<string, unknown> | null; repairs?: Record<string, unknown>[] | null; walletComplete?: boolean | null }): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/activity`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ wallet, ...extra }) });
  if (!res.ok) throw new Error(`stub refused activity: ${res.status}`);
}

/** Remove every inbox row a spec added. */
export async function resetNotifications(): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/notifications`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reset: true }) });
  if (!res.ok) throw new Error(`stub refused notifications reset: ${res.status}`);
}

/** One request the stand-in alert service received, as sent. */
export interface AgentRequest {
  path: string;
  body: Record<string, unknown>;
}

/** Drive the stand-in alert service: `reset` forgets everything; `push` sets
 *  what `GET /push/status` answers; `handshake` marks a wallet's latest link
 *  code as received by the bot; `next` forces the next answer on one path. */
export async function controlAgent(control: {
  reset?: true;
  push?: 'available' | 'agent-only' | 'unavailable' | 'not-offered' | 'down';
  billed?: number[];
  handshake?: string;
  next?: { path: string; status: number; body: Record<string, unknown> };
  slow?: { path: string };
  passkeySignup?: 'open' | 'switched-off' | 'misconfigured' | 'down';
}): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/agent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(control) });
  if (!res.ok) throw new Error(`stub refused agent control: ${res.status} ${await res.text()}`);
}

/** Every request the stand-in alert service received, and what it stored. */
export async function agentState(): Promise<{ requests: AgentRequest[]; thresholds: Record<string, Record<string, unknown>>; linked: string[] }> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/agent`);
  if (!res.ok) throw new Error(`stub refused agent state: ${res.status}`);
  return res.json();
}

/** One list's state as `/assets/rankings` states it. */
export interface StubRankingSource {
  listFetchedAt: number | null;
  lastRun: { fetchedAt: number; ok: boolean; rowCount: number; detail: string | null } | null;
}

/** Store a rankings answer for one token chain (#3446), or make the route
 *  answer 503 with `{ down: true }`. The suite's reset clears both. */
export async function setRankings(
  control: { chainId: number; sources: { cg: StubRankingSource; cp: StubRankingSource }; assets: { address: string; ranks: Record<string, { rank: number; name: string; symbol: string }> }[] } | { down: true },
): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/rankings`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(control) });
  if (!res.ok) throw new Error(`stub refused rankings: ${res.status} ${await res.text()}`);
}

/** Store a rate curve or history answer in the index's shape (#3751), or
 *  make both rate routes refuse with `status` (`null` lifts it). */
export async function setRates(control: { curve?: unknown; history?: unknown; status?: number | null }): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/rates`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(control) });
  if (!res.ok) throw new Error(`stub refused rates: ${res.status} ${await res.text()}`);
}

/** Post a signed order to the stand-in offer book, as the app or a taker
 *  posts it to the indexer: `{ chainId, order, signature }`. Returns the
 *  book's status and answer. */
export async function postSignedOrder(body: {
  chainId: number;
  order: Record<string, unknown>;
  signature: string;
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${STUB_ORIGIN}/signed-offers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

/** Every order the stand-in offer book holds, by hash and signer, in any
 *  market (#4204: a private order must never reach it). */
export async function signedBookOrders(): Promise<{ orderHash: string; signer: string }[]> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/signed-offers`);
  if (!res.ok) throw new Error(`stub refused the signed-book listing: ${res.status}`);
  return ((await res.json()) as { orders: { orderHash: string; signer: string }[] }).orders;
}

/** Hold the stand-in book behind the chain (`true`: it keeps serving orders
 *  the chain has cancelled) or let it follow the chain again (`false`). */
export async function setSignedBookLag(lag: boolean): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/signed-offers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ lag }),
  });
  if (!res.ok) throw new Error(`stub refused signed-book lag ${lag}: ${res.status}`);
}

/** Hold these orders in the stand-in book for a re-check after a
 *  reorganisation, as the indexer's rebuild does (`[]` releases them). */
export async function setSignedBookReplay(orderHashes: readonly string[]): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/signed-offers`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ replay: orderHashes.map((h) => h.toLowerCase()) }),
  });
  if (!res.ok) throw new Error(`stub refused signed-book replay: ${res.status}`);
}

/** RW-77 — set the settings snapshot the stand-in index answers for a chain
 *  (`/config/:chainId`): the whole answer, as the index writes it. Reset
 *  restores "no snapshot" on every chain. */
export async function setConfigSnapshot(body: { chainId: number; available: boolean } & Record<string, unknown>): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/config`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`stub refused config snapshot: ${res.status}`);
}

/** Store what the index answers for `owner`'s vault arrivals (#3435), in the
 *  route's shape, or a refusal status. The suite's reset clears it. */
export async function setArrivals(control: { chainId: number; owner: string; answer: unknown } | { chainId: number; owner: string; status: number }): Promise<void> {
  const res = await fetch(`${STUB_ORIGIN}/__stub/arrivals`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(control) });
  if (!res.ok) throw new Error(`stub refused arrivals: ${res.status} ${await res.text()}`);
}

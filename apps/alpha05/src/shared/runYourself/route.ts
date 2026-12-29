/**
 * #4428 — the swap route a party sends when they run a forced sale
 * themselves (a default past grace, a missed interest period).
 *
 * The builder is shared with the keeper and the connected app
 * (`@vaipakam/lib/routeBuilder`); this module is only alpha05's way of
 * reaching the venues, the same as the connected app's:
 *
 *  - which adapters exist, and at which index, is read from the Diamond
 *    each time;
 *  - 1inch is quoted through the agent's `/quote/1inch` proxy, which holds
 *    the key server-side, and only when the proxy says it holds one; with
 *    no agent configured 1inch is not asked;
 *  - 0x is never asked: this app cannot name the account that originates
 *    the transaction for every wallet it supports (`origin-bound`);
 *  - Uniswap V3 is quoted on chain;
 *  - the testnet mock adapter only where the deployment record declares it.
 *
 * The contract sets its own minimum from the oracle and every adapter
 * enforces it, so a stale quote can only fail its attempt, never sell low.
 */
import type { Address, PublicClient } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import {
  aggregatorRefusal,
  buildCloseOutRoute as buildSharedRoute,
  classifySlots,
  readCloseOutRoster,
  routePosture,
  type AggregatorAnswer,
  type AggregatorSource,
  type ClassifiedSlot,
  type CloseOutRoster,
  type CloseOutRoute,
  type CloseOutSale,
  type RoutePosture,
} from '@vaipakam/lib/routeBuilder';
import { agentOrigin } from '../../chain/endpoints';

const QUOTE_TIMEOUT_MS = 8_000;

/** The agent's origin for quotes, or null when the build has none. */
export function quoteOrigin(): string | null {
  return agentOrigin(import.meta.env);
}

/** The testnet mock adapter the deployment record declares, if any. */
export function testnetMockAdapter(chainId: number): Address | undefined {
  const mocks = getDeployment(chainId)?.testnetMocks as Readonly<Record<string, unknown>> | undefined;
  const a = mocks?.mockSwapAdapter;
  return typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) ? (a as Address) : undefined;
}

/** What the agent's proxy can quote: `'absent'` (no agent in this build),
 *  `'unread'` (its answer could not be read), or whether it holds a 1inch
 *  key. */
export type QuoteProxyReadiness = 'absent' | 'unread' | { oneinch: boolean };

export async function readQuoteProxyReadiness(origin: string | null, fetchImpl: typeof fetch = fetch): Promise<QuoteProxyReadiness> {
  if (origin === null) return 'absent';
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), QUOTE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${origin}/quote/readiness`, { signal: ctrl.signal });
    if (!res.ok) return 'unread';
    const body = (await res.json().catch(() => null)) as { oneinch?: unknown } | null;
    return typeof body?.oneinch === 'boolean' ? { oneinch: body.oneinch } : 'unread';
  } catch {
    return 'unread';
  } finally {
    clearTimeout(timer);
  }
}

/** alpha05's aggregator source: 1inch through the agent, 0x never. */
export function agentAggregatorSource(ready: QuoteProxyReadiness, origin: string | null, fetchImpl: typeof fetch = fetch): AggregatorSource {
  return {
    askability(kind) {
      if (kind === 'zeroex') return 'origin-bound';
      if (ready === 'absent') return 'no-proxy';
      if (ready === 'unread') return 'unread';
      return ready.oneinch ? 'askable' : 'unconfigured';
    },
    quote(kind, req) {
      if (origin === null || kind !== 'oneinch') return Promise.resolve('unconfigured');
      return agentQuote(fetchImpl, origin, {
        chainId: req.chainId,
        sellToken: req.sellToken,
        buyToken: req.buyToken,
        sellAmount: req.sellAmount.toString(),
        taker: req.taker,
        slippageBps: req.slippageBps,
      });
    },
  };
}

async function agentQuote(fetchImpl: typeof fetch, origin: string, body: Record<string, unknown>): Promise<AggregatorAnswer> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), QUOTE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${origin}/quote/1inch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (res.ok) {
      const parsed = await res.json().catch(() => undefined);
      // An upstream body the proxy could not parse comes back as
      // `{ error, status }` with the upstream's 200: no answer, not a decline.
      const envelope = parsed !== null && typeof parsed === 'object' && 'error' in (parsed as object);
      return parsed === undefined || envelope ? 'unanswered' : { body: parsed };
    }
    const said: unknown = await res.json().catch(() => null);
    if (res.status === 503) {
      const err = (said as { error?: unknown } | null)?.error;
      if (typeof err === 'string' && err.endsWith('-not-configured')) return 'unconfigured';
    }
    return aggregatorRefusal('oneinch', res.status, said);
  } catch {
    return 'unanswered';
  } finally {
    clearTimeout(timer);
  }
}

/** The venues, read together: what the build will ask and what it cannot. */
export interface RouteStanding {
  read: CloseOutRoster;
  slots: ClassifiedSlot[];
  posture: RoutePosture;
}

export async function readRouteStanding(deps: {
  client: Pick<PublicClient, 'readContract'>;
  diamond: Address;
  chainId: number;
  origin: string | null;
  fetchImpl?: typeof fetch;
}): Promise<RouteStanding> {
  const read = await readCloseOutRoster(deps.client, deps.diamond, testnetMockAdapter(deps.chainId));
  // The proxy is asked what it can quote only when it would be asked at all.
  const ready: QuoteProxyReadiness = (read.roster.oneinch?.length ?? 0) > 0 ? await readQuoteProxyReadiness(deps.origin, deps.fetchImpl) : 'absent';
  const slots = await classifySlots({ client: deps.client, chainId: deps.chainId, roster: read.roster, aggregators: agentAggregatorSource(ready, null) });
  return { read, slots, posture: routePosture(read, slots) };
}

/** Ask every venue this app can reach for a price on the sale, ranked. */
export function buildRoute(deps: {
  client: Pick<PublicClient, 'readContract' | 'call'>;
  chainId: number;
  diamond: Address;
  standing: RouteStanding;
  sale: CloseOutSale;
  origin: string | null;
  fetchImpl?: typeof fetch;
}): Promise<CloseOutRoute> {
  return buildSharedRoute({
    client: deps.client,
    chainId: deps.chainId,
    diamond: deps.diamond,
    slots: deps.standing.slots,
    sale: deps.sale,
    aggregators: agentAggregatorSource('absent', deps.origin, deps.fetchImpl ?? fetch),
  });
}

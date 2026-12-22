/**
 * #3334 — what the agent answers about sending grace-period sale orders to
 * the order relay: the types, the one rule for "will it be tried again", and
 * the parsers its readers (the keeper, the main app) use.
 *
 * Two kinds of reason stop an order. A STANDING one is how the service is set
 * up for a network, and holds until somebody changes that; a PASSING one
 * belongs to one attempt. A retry is promised only when the retry pass is on
 * and nothing standing stops the order's network.
 */

/** What is recorded for one order. */
export const GRACE_RELAY_STATUSES = ['sent', 'acknowledged', 'failed', 'ended'] as const;
export type GraceRelayStatus = (typeof GRACE_RELAY_STATUSES)[number];

/** The standing reasons, in the order they are stated. */
export const GRACE_STANDING_BLOCKS = [
  'network_not_served', // the relay does not serve this network
  'deployment_missing', // this service's build names no Diamond there
  'rpc_missing', // this service cannot read that network
  'relay_key_missing', // this service holds no relay key
  'limiter_missing', // the budget for relay calls is not bound
] as const;
export type GraceStandingBlock = (typeof GRACE_STANDING_BLOCKS)[number];

/** The reasons that belong to one attempt. */
export type GracePassingError =
  | 'relay_budget' // the shared relay budget refused the call
  | 'chain_unreadable' // the order could not be read from the chain
  | 'order_not_live' // the chain read does not show an order buyers can fill
  | 'relay_unreachable' // no answer, or a server error, from the relay
  | `relay_refused_${number}`; // the relay refused it, by HTTP status

export type GraceRelayError = GraceStandingBlock | GracePassingError;

/** `POST /keeper/intent/posted`, 200. */
export interface GraceHandoff {
  orderHash: string;
  status: GraceRelayStatus;
  /** A {@link GraceRelayError}, or null. */
  lastError: string | null;
  willRetry: boolean;
}

/** `GET /intent/grace/relay-posture`. A network not listed is not served. */
export interface GraceRelayPosture {
  retryPassArmed: boolean;
  chains: { chainId: number; blocks: GraceStandingBlock[] }[];
}

/** What stops `chainId`'s orders for good, by the posture. */
export function graceStandingBlocks(posture: GraceRelayPosture, chainId: number): GraceStandingBlock[] {
  return posture.chains.find((c) => c.chainId === chainId)?.blocks ?? ['network_not_served'];
}

/** Whether an order with this status is sent without anyone asking; `null` is
 *  an open order nothing is recorded for yet, which the pass takes up too. */
export function graceWillRetry(
  status: GraceRelayStatus | null,
  retryPassArmed: boolean,
  blocks: readonly GraceStandingBlock[],
): boolean {
  return retryPassArmed && blocks.length === 0 && (status === null || status === 'sent' || status === 'failed');
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(all: readonly T[], v: unknown): v is T => (all as readonly unknown[]).includes(v);

/** The handoff answer for `orderHash`, or null when the body is not one. */
export function parseGraceHandoff(body: unknown, orderHash: string): GraceHandoff | null {
  if (!isRecord(body)) return null;
  const { orderHash: hash, status, lastError, willRetry } = body;
  if (typeof hash !== 'string' || hash.toLowerCase() !== orderHash.toLowerCase()) return null;
  if (!oneOf(GRACE_RELAY_STATUSES, status)) return null;
  if (lastError !== null && typeof lastError !== 'string') return null;
  if (typeof willRetry !== 'boolean') return null;
  return { orderHash: hash, status, lastError, willRetry };
}

/** The posture, or null when the body is not one. A reason this build does
 *  not know makes the whole answer unread: it must not read as "nothing
 *  stops it". */
export function parseGraceRelayPosture(body: unknown): GraceRelayPosture | null {
  if (!isRecord(body) || typeof body.retryPassArmed !== 'boolean' || !Array.isArray(body.chains)) return null;
  const chains: GraceRelayPosture['chains'] = [];
  for (const c of body.chains as unknown[]) {
    if (!isRecord(c) || !Number.isSafeInteger(c.chainId) || !Array.isArray(c.blocks)) return null;
    const blocks: GraceStandingBlock[] = [];
    for (const b of c.blocks as unknown[]) {
      if (!oneOf(GRACE_STANDING_BLOCKS, b)) return null;
      blocks.push(b);
    }
    chains.push({ chainId: c.chainId as number, blocks });
  }
  return { retryPassArmed: body.retryPassArmed, chains };
}

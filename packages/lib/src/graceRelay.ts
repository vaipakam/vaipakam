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

/** What a public answer says of a standing reason: whether the relay serves
 *  the network at all, or this service is not set up for it. Which part of the
 *  set-up is missing stays in the logs, the record and the keeper's answer. */
export const GRACE_PUBLIC_BLOCKS = ['network_not_served', 'not_set_up_here'] as const;
export type GracePublicBlock = (typeof GRACE_PUBLIC_BLOCKS)[number];

/** The public form of a standing reason. */
export function gracePublicBlock(b: GraceStandingBlock): GracePublicBlock {
  return b === 'network_not_served' ? b : 'not_set_up_here';
}

/** The public form of a recorded error: every public read of the record
 *  states this one, never the recorded code itself. */
export function gracePublicError(recorded: string | null): string | null {
  return oneOf(GRACE_STANDING_BLOCKS, recorded) ? gracePublicBlock(recorded) : recorded;
}

/** The reasons that belong to one attempt. */
export type GracePassingError =
  | 'relay_budget' // the shared relay budget refused the call
  | 'time_ran_out' // no time was left to call the relay, so it was not called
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
  chains: { chainId: number; block: GracePublicBlock | null }[];
}

/** What stops `chainId`'s orders for good, by the posture; null when nothing
 *  does. */
export function gracePostureBlock(posture: GraceRelayPosture, chainId: number): GracePublicBlock | null {
  const c = posture.chains.find((x) => x.chainId === chainId);
  return c ? c.block : 'network_not_served';
}

/** Whether an order with this status is sent without anyone asking; `null` is
 *  an open order nothing is recorded for yet, which the pass takes up too. */
export function graceWillRetry(
  status: GraceRelayStatus | null,
  retryPassArmed: boolean,
  /** A standing reason stops the order's network. */
  stopped: boolean,
): boolean {
  return retryPassArmed && !stopped && (status === null || status === 'sent' || status === 'failed');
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
    if (!isRecord(c) || !Number.isSafeInteger(c.chainId) || (c.block !== null && !oneOf(GRACE_PUBLIC_BLOCKS, c.block))) return null;
    chains.push({ chainId: c.chainId as number, block: c.block });
  }
  return { retryPassArmed: body.retryPassArmed, chains };
}

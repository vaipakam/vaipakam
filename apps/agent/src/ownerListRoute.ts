/**
 * What the routes over a wallet's own lists share (#3769 watched loans,
 * #3771 goals): the parsed signed request, the configured limits, and the
 * answers a refusal gives. One place, so an app meets the same error names on
 * both.
 */
import type { AlertAuthorisation, LinkVerifyResult, SignedLinkRequest } from './linkAuth';
import type { ChainDeployment } from './telegramState/store';
import { reachOf, type OwnerRequest } from './telegramState/ownerLists';

export interface OwnerListDeps {
  /** Verify the signature and claim it once. */
  authorise: (req: SignedLinkRequest, auth: AlertAuthorisation) => Promise<LinkVerifyResult>;
  /** This agent's deployment per network. */
  deployments: () => ChainDeployment[];
  now: () => number;
}

export interface OwnerListAnswer {
  status: number;
  body: Record<string, unknown>;
}

export const refused = (status: number, error: string, extra: Record<string, unknown> = {}): OwnerListAnswer => ({
  status,
  body: { error, ...extra },
});

/** A signature that was not accepted, by the name the other signed alert
 *  routes give it. */
export function verifyRefusal(v: Extract<LinkVerifyResult, { ok: false }>): OwnerListAnswer {
  const error = v.status === 409 ? 'request-already-used' : v.status === 503 ? 'verification-unavailable' : 'verification_failed';
  return refused(v.status, error, { reason: v.reason });
}

/** A request signed before one already applied to the same entry. */
export const superseded = (): OwnerListAnswer =>
  refused(409, 'request-superseded', {
    reason: 'a newer signed request for this change was already applied; nothing was changed — sign again',
  });

/** A positive whole-number limit from a wrangler var, or the default. */
export function limitOf(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : fallback;
}

/** A positive whole-number id. */
export const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;

/** The state object's view of a verified request. */
export function ownerRequest(
  req: SignedLinkRequest,
  via: OwnerRequest['via'],
  dep: ChainDeployment,
  d: OwnerListDeps,
): OwnerRequest {
  return { wallet: req.wallet, dep, deployments: reachOf(via, req.chain_id, d.deployments()), via, issuedAt: req.issuedAt, now: d.now() };
}

/** Whose entries a list answer covers: the wallet's on every network, or the
 *  signed network's alone. The app says which, so a short list is not read
 *  as the whole. */
export const listScope = (via: OwnerRequest['via']): 'wallet' | 'chain' => (via === 'chain' ? 'chain' : 'wallet');

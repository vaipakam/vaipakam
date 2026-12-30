/**
 * This Worker's Push rail configuration, read from its env in ONE place so the
 * sender (`periodicPreNotify`) and the status the app reads (`GET
 * /push/status`, `PUT /thresholds`) can never consult different settings
 * (#2251). The rail itself is the shared `@vaipakam/push` (#2248).
 */
import { isPushOffered, pushRailStatus, type PushRailConfig, type PushRailUnavailableReason } from '@vaipakam/push';
import type { Env } from './env';

/** The settings the rail reads. */
type PushEnv = Pick<Env, 'PUSH_ALERTS_OFFERED' | 'PUSH_CHANNEL_PK' | 'PUSH_CHANNEL_ADDRESS'>;

export function pushRailConfigOf(env: PushEnv): PushRailConfig {
  return { offered: env.PUSH_ALERTS_OFFERED, channelPk: env.PUSH_CHANNEL_PK, channelAddress: env.PUSH_CHANNEL_ADDRESS };
}

/**
 * Whether this deployment means to send Push: Push alerts are offered and the
 * signer or the channel is set. Not offered, or with both unset, Push is off
 * on purpose. With either set, a rail that
 * cannot send is a fault in our own settings, which somebody will fix, and
 * never an answer about the recipient.
 */
export function pushMeant(env: PushEnv): boolean {
  return isPushOffered(pushRailConfigOf(env)) && Boolean(env.PUSH_CHANNEL_PK || env.PUSH_CHANNEL_ADDRESS?.trim());
}

/** The key a sender may use: none while Push alerts are not offered. */
export function pushSignerOf(env: PushEnv): string | undefined {
  return isPushOffered(pushRailConfigOf(env)) ? env.PUSH_CHANNEL_PK || undefined : undefined;
}

/**
 * Whose Push messages the answer speaks for. `agent`: this Worker's own, and
 * the apps then say that warnings about a risky loan may not reach Push,
 * because the keeper still sends those itself. It becomes `service` in the
 * same change that makes the keeper ask for Push through `POST /keeper/alerts`.
 */
export const PUSH_STATUS_SCOPE: 'agent' | 'service' = 'agent';

/**
 * What `GET /push/status` answers, and what a new opt-in is judged against:
 * this Worker's own rail.
 *
 * It speaks for what is sent from here, {@link PUSH_STATUS_SCOPE}; `rail:
 * 'agent'` names the sender that is down. Both fields are in the answer
 * because the apps read them.
 */
export type ServicePushStatus =
  | { usable: true; channel: string }
  | { usable: false; reason: PushRailUnavailableReason };

export function servicePushStatus(env: PushEnv): ServicePushStatus {
  const rail = pushRailStatus(pushRailConfigOf(env));
  return rail.usable ? { usable: true, channel: rail.channel } : { usable: false, reason: rail.reason };
}

/**
 * The chains on which this service charges the paid-Push notification fee
 * (`NotificationFeeFacet.markNotifBilled`) — none (#2723).
 *
 * No sender in this service calls the billing entry point today, so the
 * honest answer is an empty list, written here rather than read from a
 * setting: an operator flag could declare billing that no code performs.
 * The app reads this list before it offers the on-chain consent to be
 * charged, and offers that consent only on a chain listed here; elsewhere it
 * says Push is not billed and offers only the withdrawal. A biller that ships
 * replaces this constant with the chains it actually bills on, from its own
 * state. The contract charges the wallet that holds the position NOW, so the
 * biller asks that holder's consent, never the loan's first party's, and skips
 * a holder whose consent does not cover the fee or whose loan is not active (functional spec, "Notification Billing Consent").
 */
export const PUSH_BILLED_CHAIN_IDS: readonly number[] = [];

/**
 * `GET /push/status` — whether Push can be sent, for the app to read BEFORE
 * it offers the opt-in (#2251), and on which chains it is billed
 * (`billedChainIds`, #2723) — the latter in every answer, whatever the
 * rail's state, because consent can be withdrawn while the rail is down.
 *
 * The app used to offer the Push rail on its own build-time channel address
 * alone, so a deployment whose signer was unset or malformed said "Push
 * delivery is on" and sent nothing. The answer here comes from the rail
 * itself, without the key leaving this Worker: `available` and the channel
 * posted as, or `available: false` and the reason code (`not-offered` when
 * this service does not offer Push alerts, which the app words as a choice and
 * never as a fault); see
 * `servicePushStatus` for what it covers.
 *
 * `available` is "can issue a request", not "Push will accept it": a channel
 * Push does not recognise, or a signer that is not the channel's delegate, is
 * refused per send. Nothing local can answer that, and the copy does not
 * claim it.
 */
export function handlePushStatus(
  env: PushEnv,
  corsOrigin: string,
): Response {
  const status = servicePushStatus(env);
  const billedChainIds = [...PUSH_BILLED_CHAIN_IDS];
  const body = status.usable
    ? { available: true, channel: status.channel, scope: PUSH_STATUS_SCOPE, billedChainIds }
    : { available: false, reason: status.reason, rail: 'agent', scope: PUSH_STATUS_SCOPE, billedChainIds };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
      'Cache-Control': 'no-store',
    },
  });
}

/** What a settings save did with the Push opt-in it carried (#2251):
 *  `stored` — written; `kept` — the rail cannot send now, but an opt-in made
 *  earlier is already stored and stays (it resumes when the rail is back);
 *  `not-requested` — the save carried none. */
export type PushOptInOutcome = 'not-requested' | 'stored' | 'kept';

/** The save is refused as a whole: it asked to switch Push ON and the rail
 *  cannot send. */
export interface PushOptInRefused {
  refused: true;
}

/**
 * Decide what a `PUT /thresholds` write does with Push (#2251).
 *
 * A NEW opt-in is accepted only where the rail can honour it. When it cannot,
 * the WHOLE save is refused with a non-2xx status and nothing is stored, so a
 * client of any age reads it as a failure: an app bundle from before this
 * change treats every 2xx as a stored opt-in and would otherwise report
 * "Push delivery is on" for a rail that sends nothing (Codex #2665 r1). The
 * current app retries the save without the opt-in, so its other settings
 * still land, and says why Push stayed off.
 *
 * An opt-in ALREADY stored is not a new one: a client holding it sends the
 * field on every save, and refusing those would stop it changing anything
 * else during an outage. The field is dropped from the write (the stored
 * value is kept by the upsert's COALESCE) and the outcome says `kept`.
 * `alreadyStored` is read only when it can matter — the caller asks for it
 * when an opt-in arrives while the rail cannot send.
 */
export async function decidePushOptIn<T extends { push_channel?: string | null }>(
  parsed: T,
  rail: { usable: boolean },
  alreadyStored: () => Promise<boolean>,
): Promise<{ write: T; push: PushOptInOutcome } | PushOptInRefused> {
  const requested = parsed.push_channel !== null && parsed.push_channel !== undefined;
  if (!requested) return { write: parsed, push: 'not-requested' };
  if (rail.usable) return { write: parsed, push: 'stored' };
  if (await alreadyStored()) return { write: { ...parsed, push_channel: null }, push: 'kept' };
  return { refused: true };
}

/**
 * #3434 / #4889 — the one Push sender for owner alerts: the agent's own passes
 * (vault outflow, vault code, delegation) and the alerts the keeper reports
 * through `POST /keeper/alerts` both send through it.
 *
 * The title, body and link come from the one Push renderer,
 * `renderPushAlert`, which holds the alert content rules for every rail; this
 * module only decides whether the recipient takes Push, in which language, and
 * hands the rendered notice to the send. Both are read from the recipient's
 * own saved settings on that chain, never from the caller. It is kept apart
 * from `index.ts` so a test drives the real caller: what reaches the Push send
 * is exactly the renderer's result.
 */
import { renderPushAlert, type AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';
import { redactedError } from '@vaipakam/lib/errorDescription';
import type { PushAttempt } from '@vaipakam/push';

/** What a channel did with one alert: `sent`; `retry` (no settled answer, so
 *  another try is worth it, a fault in our own settings included); `refused`
 *  (this service will not send it, now or later); `off` (the recipient does
 *  not take this channel). */
export type AlertChannelResult = 'sent' | 'retry' | 'refused' | 'off';

/** What a Push send receives: the subscriber and the rendered notice. */
export interface OwnerPushNotice {
  subscriber: string;
  title: string;
  body: string;
  /** The view link on the app origin; absent when the origin cannot be
   *  linked, so the notice carries no link rather than a bare path. */
  deepLinkUrl?: string;
}

export interface OwnerAlertPushDeps {
  db: D1Database;
  /** The app origin from configuration, never from event data. */
  appOrigin: string;
  chainName: (chainId: number) => string;
  /** Whether this deployment means to send Push (`pushMeant`). When it does
   *  not, an alert is `refused` and the caller moves on; when it does and the
   *  rail cannot send, the alert is kept for another try. */
  meant: boolean;
  /** Resolves 'accepted' only when the Push service took the notice, and
   *  'not-requested' when this agent's Push rail cannot send at all. */
  send: (notice: OwnerPushNotice) => Promise<PushAttempt>;
}

/** Sends one alert to `recipient` by Push. Never throws: every failure is one
 *  of the answers, so a Push problem never costs another channel its own.
 *  Nothing is sent once `until` (ms, when given) has passed: that is `retry`. */
export type OwnerAlertPush = (recipient: string, m: AddressedAlert, until?: number) => Promise<AlertChannelResult>;

export function makeOwnerAlertPush(d: OwnerAlertPushDeps): OwnerAlertPush {
  return async (recipient, m, until = Infinity) => {
    try {
      const row = await d.db
        .prepare(`SELECT push_channel, locale FROM user_thresholds WHERE wallet = ? AND chain_id = ?`)
        .bind(recipient.toLowerCase(), m.chainId)
        .first<{ push_channel: string | null; locale: string | null }>();
      if (!row?.push_channel) return 'off';
      const push = renderPushAlert(m, { locale: row.locale, chainName: d.chainName(m.chainId), appOrigin: d.appOrigin });
      const notice: OwnerPushNotice = { subscriber: recipient, title: push.title, body: push.body };
      if (push.link !== null) notice.deepLinkUrl = push.link;
      if (Date.now() > until) return 'retry';
      const attempt = await d.send(notice);
      return attempt === 'accepted' ? 'sent' : attempt === 'not-requested' && !d.meant ? 'refused' : 'retry';
    } catch (err) {
      console.warn(`[owner-alert-push] chain=${m.chainId} kind=${m.alert.kind}: not sent: ${redactedError(err, { stack: false }).slice(0, 200)}`);
      return 'retry';
    }
  };
}

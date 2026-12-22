/**
 * #3434 / #4889 — the Push notice for an owner alert (vault outflow, vault
 * code, delegation), to a wallet that opted in to Push on that chain.
 *
 * The title, body and link come from the one Push renderer,
 * `renderPushAlert`, which holds the alert content rules for every rail; this
 * module only decides whether the wallet takes Push and hands the rendered
 * notice to the send. It is kept apart from `index.ts` so a test drives the
 * real caller: what reaches the Push send is exactly the renderer's result.
 */
import { renderPushAlert, type AddressedAlert } from '@vaipakam/lib/telegramAlerts/message';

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
  /** Resolves 'accepted' only when the Push service took the notice. */
  send: (notice: OwnerPushNotice) => Promise<string>;
}

/** The sender for owner alerts' Push notices. Resolves true only when a
 *  notice was sent: a wallet not opted in on that chain is sent nothing. */
export function makeOwnerAlertPush(d: OwnerAlertPushDeps): (wallet: string, m: AddressedAlert) => Promise<boolean> {
  return async (wallet, m) => {
    const row = await d.db
      .prepare(`SELECT push_channel FROM user_thresholds WHERE wallet = ? AND chain_id = ?`)
      .bind(wallet.toLowerCase(), m.chainId)
      .first<{ push_channel: string | null }>();
    // Not opted in: nothing is sent, and the caller must not count it.
    if (!row?.push_channel) return false;
    const push = renderPushAlert(m, { locale: null, chainName: d.chainName(m.chainId), appOrigin: d.appOrigin });
    const notice: OwnerPushNotice = { subscriber: wallet, title: push.title, body: push.body };
    if (push.link !== null) notice.deepLinkUrl = push.link;
    return (await d.send(notice)) === 'accepted';
  };
}

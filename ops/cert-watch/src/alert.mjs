/**
 * Sending to the operators' chat through the ops bot (TG_OPS_BOT_TOKEN, never
 * the user-facing bot). The daily run records a finding as told only once
 * the chat has accepted every part of its message (daily.mjs), so a send
 * that fails is tried again on the next run.
 *
 * Nothing here writes a message to the run's log: the workflow's log is
 * public, and a look-alike domain belongs in the ops chat only.
 */

/** Telegram's limit for one message, in characters. */
export const MESSAGE_LIMIT = 4096;

/**
 * Cut a text into parts of at most `limit` characters, at line ends where it
 * can, so a long alert arrives whole in several messages.
 */
export function splitMessage(text, limit = MESSAGE_LIMIT) {
  const parts = [];
  let rest = String(text);
  while (rest.length > limit) {
    let cut = rest.lastIndexOf('\n', limit);
    if (cut <= 0) cut = limit;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  parts.push(rest);
  return parts;
}

/**
 * The gap kept between two messages. Telegram takes about 20 messages a
 * minute in a group, so one every 3.5 seconds stays under it.
 */
export const SEND_GAP_MS = 3_500;
/** The longest rate-limit wait honoured before a send is given up for this run. */
export const MAX_RETRY_AFTER_MS = 60_000;

/**
 * The chat itself: a function that delivers one text and answers whether
 * the chat accepted all of it. Messages are paced, and a rate-limit answer
 * (HTTP 429) is waited out once, for as long as the chat asks, up to a
 * minute. The daily run sends one message per call (daily.mjs alertBatches)
 * and records each one as told when it is taken, so a send that still fails
 * leaves only what was not yet told for the next run.
 */
export function opsChat({ token, chatId, fetchImpl = fetch, log = console.log, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = Date.now }) {
  if (!token || !chatId) throw new Error('the ops chat needs TG_OPS_BOT_TOKEN and TG_OPS_CHAT_ID');
  let lastSent = -Infinity;
  const post = async (part) => {
    const wait = lastSent + SEND_GAP_MS - clock();
    if (wait > 0) await sleep(wait);
    lastSent = clock();
    return fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: part, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(20_000),
    });
  };
  return async (text) => {
    for (const part of splitMessage(text)) {
      try {
        let res = await post(part);
        if (res.status === 429) {
          let afterS = NaN;
          try {
            afterS = Number((await res.json())?.parameters?.retry_after);
          } catch {
            // no body to read: the wait stays unknown
          }
          const afterMs = Number.isFinite(afterS) && afterS > 0 ? afterS * 1000 : SEND_GAP_MS;
          if (afterMs > MAX_RETRY_AFTER_MS) {
            log('[cert-watch] ops chat send failed: HTTP 429 (asked to wait over a minute)');
            return false;
          }
          await sleep(afterMs);
          res = await post(part);
        }
        // The token is in the URL, so a failure names the status only.
        if (!res.ok) {
          log(`[cert-watch] ops chat send failed: HTTP ${res.status}`);
          return false;
        }
      } catch (e) {
        log(`[cert-watch] ops chat send failed: ${e.name}`);
        return false;
      }
    }
    return true;
  };
}

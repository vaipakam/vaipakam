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
 * The chat itself: a function that delivers one text and answers whether
 * the chat accepted all of it.
 */
export function opsChat({ token, chatId, fetchImpl = fetch, log = console.log }) {
  if (!token || !chatId) throw new Error('the ops chat needs TG_OPS_BOT_TOKEN and TG_OPS_CHAT_ID');
  return async (text) => {
    for (const part of splitMessage(text)) {
      try {
        const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chat_id: chatId, text: part, disable_web_page_preview: true }),
          signal: AbortSignal.timeout(20_000),
        });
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

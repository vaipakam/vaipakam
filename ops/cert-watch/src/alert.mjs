/**
 * Sending to the operators' chat through the ops bot (TG_OPS_BOT_TOKEN, never
 * the user-facing bot). With no token configured every message goes to the
 * journal only, and says so.
 *
 * Every alert goes through the outbox in the watch's record: it is written
 * there first and removed only once the chat has accepted every part of it.
 * A send that fails (the chat refuses it, a timeout, no network) leaves it
 * there, and the next pass tries again, oldest first. So a finding is never
 * counted as told because a send was attempted, and a restart keeps what was
 * not yet told.
 */

/** Telegram's limit for one message, in characters. */
export const MESSAGE_LIMIT = 4096;

/** How many untold alerts the record keeps; past it the oldest are dropped, and that is told. */
export const OUTBOX_LIMIT = 500;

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
  if (!token || !chatId) {
    return async (text) => {
      log(`[cert-watch] (no ops chat configured) ${text}`);
      return true;
    };
  }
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

/**
 * The outbox over `state.outbox`. `send(text)` writes an alert to the journal
 * and the outbox; `flush()` delivers what is there in order and stops at the
 * first failure, so alerts are never told out of order.
 *
 * @param {object} state the watch's record (state.mjs)
 * @param {(text: string) => Promise<boolean>} deliver
 * @param {{log?: (s: string) => void, now?: () => number}} [opts]
 */
export function outbox(state, deliver, { log = console.log, now = Date.now } = {}) {
  state.outbox ??= [];
  return {
    async send(text) {
      log(`[cert-watch] alert: ${text}`);
      state.outbox.push({ text, at: new Date(now()).toISOString() });
      if (state.outbox.length > OUTBOX_LIMIT) {
        // One note at the head counts every alert dropped so far; it takes a
        // place of its own, so the limit holds with it.
        const note = state.outbox[0].dropped ? state.outbox.shift() : null;
        let dropped = note?.dropped ?? 0;
        while (state.outbox.length >= OUTBOX_LIMIT) {
          state.outbox.shift();
          dropped += 1;
        }
        state.outbox.unshift({
          text: `Certificate watch: ${dropped} older alerts could not be sent and were dropped; they are in the journal.`,
          at: new Date(now()).toISOString(),
          dropped,
        });
      }
    },
    async flush() {
      while (state.outbox.length) {
        if (!(await deliver(state.outbox[0].text))) {
          log(`[cert-watch] ${state.outbox.length} alerts not yet sent; trying again next pass`);
          return false;
        }
        state.outbox.shift();
      }
      return true;
    },
  };
}

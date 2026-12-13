/**
 * Sending to the operators' chat through the ops bot (TG_OPS_BOT_TOKEN, never
 * the user-facing bot). With no token configured every message goes to the
 * journal only, and says so.
 */

export function opsChat({ token, chatId, fetchImpl = fetch, log = console.log }) {
  if (!token || !chatId) {
    return async (text) => log(`[cert-watch] (no ops chat configured) ${text}`);
  }
  return async (text) => {
    log(`[cert-watch] ops chat: ${text}`);
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(20_000),
      });
      // The token is in the URL, so a failure names the status only.
      if (!res.ok) log(`[cert-watch] ops chat send failed: HTTP ${res.status}`);
    } catch (e) {
      log(`[cert-watch] ops chat send failed: ${e.name}`);
    }
  };
}

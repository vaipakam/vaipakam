/**
 * Minimal Telegram Bot API helpers — just enough to send a message and
 * handle webhook-pushed updates for the handshake flow.
 */

import { redactedError } from '@vaipakam/lib/errorDescription';

const TELEGRAM_API = 'https://api.telegram.org';

/** How long one send may take, its answer read, before it counts as
 *  unanswered: the Push send's own limit (`PUSH_REQUEST_TIMEOUT_MS`). */
export const TELEGRAM_REQUEST_TIMEOUT_MS = 5_000;

/** Send a plain-text message to a chat. No formatting — keeps the
 *  alert body robust against Telegram Markdown / HTML parser quirks.
 *
 *  Never throws — swallows failures (logs them) so one bad chat id
 *  doesn't halt the whole cron tick; the next tick retries on the next
 *  band change. Returns whether Telegram accepted the send, so the
 *  UX-012 test-alert round-trip can distinguish a real delivery from a
 *  silent failure (the cron callers simply ignore the boolean). */
/**
 * What became of one Telegram send.
 *
 * FOUR ANSWERS, because four different things should happen next (#2213 r24
 * `4015538638`, extended r26 `4015927527`).
 *
 * A boolean first flattened a definitive refusal into a transport failure.
 * Fixing that left `refused` covering a second pair that is just as
 * different: an HTTP 429 or a 5xx is the service saying "not now", where a
 * 400 or a 401 is the service saying "not ever, as configured". Filing a
 * passing rate-limit under the bucket whose stated meaning is "will keep
 * failing until someone repairs it" sends an operator to rotate a credential
 * during an incident that would have cleared itself.
 *
 * - `accepted`  — it went.
 * - `refused`   — answered NO about the request or the caller. Needs a person.
 * - `transient` — answered "not now" (429, 5xx). Needs nobody; it retries.
 * - `unknown`   — nothing answered. May or may not have arrived.
 *
 * All four are distinguishable structurally, from the status or from whether
 * a response came back at all. None requires parsing a message.
 */
export type TelegramOutcome = 'accepted' | 'refused' | 'transient' | 'unknown';

export async function sendMessage(
  token: string,
  chatId: string,
  text: string,
): Promise<TelegramOutcome> {
  let res: Response;
  try {
    res = await fetch(`${TELEGRAM_API}/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(TELEGRAM_REQUEST_TIMEOUT_MS),
    });
  } catch (err) {
    // Network-level failure (DNS, timeout) — same swallow policy. NOTHING
    // came back, so whether the message arrived is genuinely unknown.
    console.error(`Telegram sendMessage threw: chat=${chatId}`, redactedError(err));
    return 'unknown';
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    console.error(
      `Telegram sendMessage failed: chat=${chatId} status=${res.status} body=${body.slice(0, 200)}`,
    );
    // WHICH KIND OF NO (#2213 r26 `4015927527`). 429 is rate limiting and 5xx
    // is the service being unwell — both clear on their own. 4xx otherwise is
    // the request or the credential, which does not.
    if (res.status === 429 || res.status >= 500) return 'transient';
    return 'refused';
  }
  return 'accepted';
}

export interface TelegramUpdate {
  update_id?: number;
  message?: {
    message_id?: number;
    chat?: { id?: number; username?: string; type?: string; title?: string };
    from?: { id?: number; username?: string; first_name?: string; last_name?: string };
    /** When the message was sent, in Unix seconds (Telegram's own field). */
    date?: number;
    text?: string;
  };
}

/**
 * The link code a user sends the bot (#2753). It was a 6-digit
 * `Math.random()` number with a 10-minute life: a million values, from a
 * generator that is not built to be unpredictable, presented to a webhook
 * that anyone could post to. A caller who guessed a live code linked the
 * victim wallet's alerts to their own chat.
 *
 * Now 24 characters from a 32-symbol alphabet, drawn from the Web Crypto
 * generator: 120 bits, which no number of guesses inside ten minutes
 * comes near. The alphabet leaves out 0, 1, I and O so a code read off
 * the screen cannot be mistyped into another, and it fits Telegram's
 * `?start=` deep-link parameter as it is. Each byte maps to a symbol by
 * its low five bits, and 256 is a multiple of 32, so every symbol is
 * equally likely.
 */
export const LINK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const LINK_CODE_LENGTH = 24;

export function newLinkCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(LINK_CODE_LENGTH));
  return [...bytes].map((b) => LINK_CODE_ALPHABET[b & 31]).join('');
}

const LINK_CODE_RE = new RegExp(
  `^(?:/start(?:@\\w+)?\\s+)?([${LINK_CODE_ALPHABET}]{${LINK_CODE_LENGTH}})$`,
  'i',
);

/** Parse the text payload in an incoming Telegram webhook update.
 *  Returns the chat id + the handshake code, otherwise null — we
 *  ignore anything that doesn't look like a handshake attempt so
 *  regular bot chat doesn't spam the log.
 *
 *  Two accepted shapes (#1056 round 6):
 *   - a bare code — the copy-the-code fallback flow;
 *   - `/start <code>` (optionally `/start@BotName <code>`) — what
 *     Telegram actually delivers when the user follows the
 *     `https://t.me/<bot>?start=<code>` deep link and presses
 *     Start. Only matching the bare shape made the advertised
 *     one-tap flow silently never link.
 *
 *  A typed code is read case-blind and stored upper-case. */
export function extractLinkCode(update: TelegramUpdate): {
  chatId: string;
  code: string;
  /** #3346 — whether the chat is a private one. Only a private chat is
   *  shown the owner's alert phrase; a group's other members must never
   *  read it. Anything Telegram does not say is private counts as a group. */
  isPrivate: boolean;
  /** How the owner recognises the chat that sent the code: the account's
   *  `@username`, else its name, for a private chat; the group's title for a
   *  group. Null when Telegram sent none. Shown back only to the wallet's
   *  owner, on their signed status read, so they can see WHICH Telegram
   *  account their alerts go to. */
  label: string | null;
} | null {
  const chatId = update?.message?.chat?.id;
  const text = update?.message?.text?.trim() ?? '';
  if (!chatId) return null;
  const match = text.match(LINK_CODE_RE);
  if (!match) return null;
  const isPrivate = update.message?.chat?.type === 'private';
  return { chatId: String(chatId), code: match[1]!.toUpperCase(), isPrivate, label: chatLabel(update, isPrivate) };
}

/** The longest chat label kept, in characters. */
export const CHAT_LABEL_MAX = 64;

/**
 * The label of the chat an update came from: for a private chat the sender's
 * `@username`, else their first and last name; for a group its title. Control
 * and direction-override characters are removed, runs of white space become
 * one space, and the result is cut to {@link CHAT_LABEL_MAX} characters. Null
 * when nothing is left.
 */
export function chatLabel(update: TelegramUpdate, isPrivate: boolean): string | null {
  const m = update?.message;
  let raw: string | undefined;
  if (isPrivate) {
    const user = m?.from?.username ?? m?.chat?.username;
    raw =
      typeof user === 'string' && user.trim() !== ''
        ? `@${user.trim()}`
        : [m?.from?.first_name, m?.from?.last_name].filter((x): x is string => typeof x === 'string').join(' ');
  } else {
    raw = typeof m?.chat?.title === 'string' ? m.chat.title : undefined;
  }
  if (typeof raw !== 'string') return null;
  const clean = raw
    .replace(/\s+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (clean === '') return null;
  return [...clean].slice(0, CHAT_LABEL_MAX).join('');
}

const LOCK_RE = /^\/?lock(?:@\w+)?$/i;

/**
 * #3088 — the emergency LOCK command for protected account mode: `LOCK`,
 * `/lock` or `/lock@BotName`, read case-blind. Returns the chat, Telegram's
 * id for the update (so a redelivery records nothing new), when the owner
 * SENT it (the message's own `date`, in Unix seconds; null when absent or
 * not a time, so its age cannot be known) and whether the chat is a private
 * one; null for anything else. The send time, not the time it reached the
 * webhook, is what a LOCK's age is measured from: a LOCK delivered late,
 * after an outage, is as old as it was when the owner sent it. A LOCK from a group or
 * channel is still returned, so the caller can answer that it works only in
 * the owner's private chat: a group's other members must not be able to lock
 * an owner's vault.
 */
export function extractLockCommand(update: TelegramUpdate): {
  chatId: string;
  updateId: number;
  sentAt: number | null;
  isPrivate: boolean;
} | null {
  const chatId = update?.message?.chat?.id;
  const updateId = update?.update_id;
  const text = update?.message?.text?.trim() ?? '';
  if (!chatId || typeof updateId !== 'number' || !Number.isSafeInteger(updateId)) return null;
  if (!LOCK_RE.test(text)) return null;
  const date = update.message?.date;
  const sentAt = typeof date === 'number' && Number.isSafeInteger(date) && date > 0 ? date : null;
  return { chatId: String(chatId), updateId, sentAt, isPrivate: update.message?.chat?.type === 'private' };
}

const CANCEL_RE = /^\/?cancel(?:@\w+)?$/i;

/**
 * #3246 — the CANCEL command: `CANCEL`, `/cancel` or `/cancel@BotName`, read
 * case-blind. It stops every pending removal of this chat as an alert chat
 * (an unlink, or a move to another chat, waiting under protected mode).
 * Returns the chat and whether it is a private one; null for anything else.
 * A group's CANCEL is returned so the caller can answer that it works only in
 * the owner's private chat.
 */
export function extractCancelCommand(update: TelegramUpdate): {
  chatId: string;
  isPrivate: boolean;
} | null {
  const chatId = update?.message?.chat?.id;
  const text = update?.message?.text?.trim() ?? '';
  if (!chatId || !CANCEL_RE.test(text)) return null;
  return { chatId: String(chatId), isPrivate: update.message?.chat?.type === 'private' };
}

const STATUS_RE = /^(?:\/?(?:start|help|stop)(?:@\w+)?|\/start(?:@\w+)?\s.*)$/is;

/**
 * A question about this chat: `start`, `help` or `stop`, with or without the
 * slash and the bot's name, read case-blind, or the start command with a payload that
 * is no link code. The owner is told whether the chat is linked and where
 * that is changed; `stop` changes nothing by itself, because removing an
 * alert chat needs the wallet's signature. Only a PRIVATE chat is answered: a
 * group's other members must not read which wallets it is linked to, and a
 * group may use these words for another bot. Read {@link extractLinkCode}
 * first: a start with a code is a link, not a question.
 */
export function extractStatusCommand(update: TelegramUpdate): { chatId: string } | null {
  const chatId = update?.message?.chat?.id;
  const text = update?.message?.text?.trim() ?? '';
  if (!chatId || update.message?.chat?.type !== 'private' || !STATUS_RE.test(text)) return null;
  return { chatId: String(chatId) };
}

/**
 * The secret Telegram sends back on every webhook delivery (#2753).
 *
 * `setWebhook` takes a `secret_token`, and Telegram echoes it in the
 * `X-Telegram-Bot-Api-Secret-Token` header of every update it posts. The
 * webhook used to check nothing, so any caller could post updates as if
 * from Telegram.
 *
 * The secret is DERIVED from the bot token rather than stored beside it:
 * HMAC-SHA256 keyed by the token over a fixed label, in hex. So there is no
 * second secret to provision or to fall out of step with the token, a token
 * rotation changes the secret in the same step (the rotation runbook
 * re-registers the webhook anyway), and the header reveals nothing about
 * the token. `scripts/register-telegram-webhook.mjs` registers the webhook
 * with the same value.
 */
export const WEBHOOK_SECRET_LABEL = 'vaipakam-telegram-webhook-v1';

export async function webhookSecret(botToken: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(botToken),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(WEBHOOK_SECRET_LABEL));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** True only when the request carries the webhook secret. Compared over
 *  every character, so the time taken says nothing about how much of a
 *  guess was right. */
export async function isTelegramDelivery(req: Request, botToken: string): Promise<boolean> {
  const presented = req.headers.get('X-Telegram-Bot-Api-Secret-Token') ?? '';
  const expected = await webhookSecret(botToken);
  if (presented.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= presented.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

// Alert wording lives in the shared renderer (`@vaipakam/lib/telegramAlerts`),
// which holds the content rules every channel follows (#4889). Keep this
// file focused on raw Telegram API helpers.

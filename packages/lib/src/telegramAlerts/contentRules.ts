/**
 * #4889 — the content rules every alert channel follows, written once.
 *
 * The channels are the Telegram chat, the Push channel (whose body is the
 * same rendered text), the in-app notification rows and any channel added
 * later. Most alert phishing copies the look of a real alert and adds a
 * "sign here" link; rules every channel follows, checked by tests, make a
 * message that breaks them easy to spot.
 *
 *  1. No requests for secrets or steps. An alert never asks for a signature,
 *     key, seed or recovery words, and never tells the reader to connect a
 *     wallet, approve or sign anything from the alert.
 *  2. Links. At most one view link, and only to the deployment's own app
 *     origin, taken from configuration and never from event data. No
 *     connect, approve or sign deep links, no short links, no tracking
 *     parameters. Free fields are plain text with links removed
 *     ({@link plainField}).
 *  3. Status words. What the platform knows is that the alert service
 *     accepted a message. Copy says "accepted by the alert service" or
 *     "sent", never "delivered", "reached your chat" or "confirms it works".
 *  4. Nothing unproven: no figure or outcome the platform cannot
 *     substantiate (the standing rule in CLAUDE.md; a reviewer's check, not
 *     a pattern).
 *  5. The alert phrase and its marker appear only in private chats (#3346,
 *     #4888; enforced where the phrase is added, `phraseCopy.mark`).
 *
 * WHERE EACH RULE IS HELD. Every link the renderer writes is built by
 * {@link appLink}, which refuses anything but a path on the configured
 * origin. {@link alertContentProblems} checks finished text against rules 1
 * to 3; the renderer's tests run it over every alert kind and change kind,
 * for chat and Push, and the apps' copy lint runs it over their alert copy.
 *
 * WHAT THE CHECK IS. It checks the platform's OWN copy, so a change that
 * drifts into a request or a second link fails a test. It is not a filter
 * for hostile text: free fields never reach a message unreduced
 * ({@link plainField}), and the keeper's route carries data, never text
 * (`message.ts`). The word rules (1 and 3) read English; the link rule (2)
 * reads every language. Translated copy is checked for links by the same
 * function and for wording by review, which the module states rather than
 * implies.
 */
import { DOMAIN_DOT, PLAIN } from './plainText';

/** `s` reduced to what a free field of a message accepts (`PLAIN`): every
 *  other character dropped, spaces collapsed, at most 96 characters. Null when
 *  nothing is left. The keeper fills a payout's asset description from a
 *  token's own symbol, which any deployer chooses, so it reduces it here
 *  rather than have the agent refuse the whole alert. `PLAIN` has no `/`, `:`
 *  or `@`, so no link survives; a bare domain's dot is made a leader where
 *  the field is shown (`DOMAIN_DOT`). */
export function plainField(s: string): string | null {
  const kept = [...s.replace(/\s+/g, ' ')].filter((ch) => PLAIN.test(ch)).join('').trim();
  const cut = [...kept].slice(0, 96).join('').trim();
  return cut.length > 0 && PLAIN.test(cut) ? cut : null;
}

/** A free field as shown: {@link plainField}, then every dot before a letter
 *  shown as a one-dot leader so Telegram links no bare domain. */
export function shownField(s: string): string | null {
  const plain = plainField(s);
  return plain === null ? null : plain.replace(DOMAIN_DOT, '\u2024');
}

/** A path segment no alert link may carry: a link to a signing, approving
 *  or connecting step is the shape alert phishing takes. */
const STEP_SEGMENT = /(^|[/#_-])(connect|approve|approval|sign|signature|permit|authori[sz]e|claim|verify|wallet-?connect)([/#_-]|$)/i;

/** A path the renderer may link: `/` and segments of letters, digits, `-`
 *  and `_`, then at most a fragment of the same. No query string, so no
 *  tracking parameter. */
const LINK_PATH = /^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?(?:#[A-Za-z0-9_-]+)?$/;

/** The configured origin as a link base, or null when it is not a plain
 *  `https://host` (or `http://localhost` for local runs) with nothing after
 *  the host. */
export function linkOrigin(appOrigin: string): string | null {
  let u: URL;
  try {
    u = new URL(appOrigin.trim());
  } catch {
    return null;
  }
  const local = u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1');
  if (u.protocol !== 'https:' && !local) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== '/' && u.pathname !== '') return null;
  // The origin as configured, without a trailing slash: the renderer adds
  // the path's own.
  return `${u.protocol}//${u.host}`;
}

/**
 * The one way the renderer writes a link: `path` on the configured app
 * origin. `path` is a constant of the renderer plus ids it checked (numbers),
 * never event text. A path that is not a plain page path, or names a signing,
 * approving or connecting step, throws: that is a bug in the renderer, and a
 * test of every alert kind reaches it.
 *
 * An origin that is not a plain https origin (unset, or carrying a path or a
 * query) gives the path alone: a message then names the page without a link,
 * rather than link somewhere the rules do not allow.
 */
export function appLink(appOrigin: string, path: string): string {
  if (!LINK_PATH.test(path)) throw new RangeError(`alert link path is not a plain page path: ${path}`);
  if (STEP_SEGMENT.test(path)) throw new RangeError(`alert link names a signing or connecting step: ${path}`);
  const base = linkOrigin(appOrigin);
  return base === null ? path : `${base}${path === '/' ? '' : path}`;
}

/** Rule 1 (English): a request for a secret, or for a step taken from the
 *  alert. Mentions in the negative ("Vaipakam never asks you to sign") and
 *  the past ("If you did not sign this") are facts, not requests, so the
 *  patterns look for the imperative: a sentence or bullet that opens with
 *  the step, or a link offered "to" take it. */
const REQUEST_PATTERNS: readonly { rule: string; re: RegExp }[] = [
  { rule: 'asks for a seed or recovery phrase', re: /\b(?:enter|type|share|send|give|reply with|provide|confirm)\b[^.\n]{0,40}\b(?:seed|recovery|secret)\s+(?:phrase|words?|key)\b/i },
  { rule: 'asks for a private key', re: /\b(?:enter|type|share|send|give|reply with|provide|import)\b[^.\n]{0,40}\bprivate\s+key\b/i },
  { rule: 'asks the reader to connect a wallet', re: /(?:^|[.!?:\n\u2022]\s*)(?:please\s+)?(?:re-?)?connect\s+(?:your\s+)?wallet\b/im },
  { rule: 'asks the reader to sign or approve', re: /(?:^|[.!?:\n\u2022]\s*)(?:please\s+)?(?:sign|approve|authori[sz]e|verify your wallet)\b/im },
  { rule: 'offers a link to sign, approve or connect', re: /\b(?:click|tap|follow|open|use|visit)\b[^.\n]{0,60}\bto\s+(?:sign|approve|authori[sz]e|connect|verify)\b/i },
];

/** Rule 3 (English): a status the platform cannot know. */
const STATUS_PATTERNS: readonly { rule: string; re: RegExp }[] = [
  { rule: 'says "delivered"', re: /\bdeliver(?:ed|y confirmed)\b/i },
  { rule: 'says it reached the chat', re: /\breached\s+(?:your|the)\s+(?:chat|phone|device|inbox)\b/i },
  { rule: 'says it confirms the channel works', re: /\bconfirm(?:s|ed)?\b[^.\n]{0,50}\b(?:works?|working)\b/i },
  { rule: 'says alerts are working', re: /\balerts?\s+(?:are|is)\s+working\b/i },
];

/** A link anywhere in text: a URL with a scheme, a bare `www.` host, or a
 *  wallet or app deep link. Trailing sentence punctuation is not part of it. */
const URL_RE = /\bhttps?:\/\/[^\s<>"'()]+|\bwww\.[^\s<>"'()]+/gi;
/** A bare domain Telegram and most clients link without a scheme
 *  (`evil.com`, `app.example/loans/3`): labels joined by dots, ending in a
 *  letter-led label of two or more characters, with the rest of the link
 *  kept whole: a port, a path, a query or a fragment. It is
 *  matched only in the text left once the scheme and `www.` links are taken
 *  out, so a link is never counted twice. A dot before a letter is the same
 *  boundary `DOMAIN_DOT` breaks in free fields. */
const BARE_DOMAIN_RE = /(?<![\p{L}\p{N}_.@\/:-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}[\p{L}\p{N}-]*[\p{L}\p{N}](?:[/#?:][^\s<>"'()]*)?/gu;
const DEEP_LINK_RE = /\b(?:wc|metamask|ethereum|trust|rainbow|cbwallet|coinbase|tg|zerion|uniswap|ledgerlive|rabby):[^\s]*/gi;
/** Sentence punctuation that ends a link's sentence, not the link. */
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', '\u3002', '\u060C', '\u0964']);

/** `s` without its trailing sentence punctuation. A walk back from the end,
 *  not an end-anchored regex: `/[…]+$/` retries from every start in a long
 *  run of punctuation, which is quadratic in the length of text the caller
 *  controls (CodeQL js/polynomial-redos). */
function withoutTrailing(s: string): string {
  let end = s.length;
  while (end > 0 && TRAILING.has(s[end - 1] as string)) end--;
  return s.slice(0, end);
}

export interface ContentCheck {
  /** The deployment's own app origin, from configuration. */
  appOrigin: string;
  /** Whether the text is English, so the word rules (1 and 3) apply. The
   *  link rule applies in every language. */
  english: boolean;
}

/** Every link in `text`, trailing punctuation removed: the scheme and `www.`
 *  links first, then the bare domains in what is left. A bare domain on the
 *  configured origin's host is read as that origin plus everything after the
 *  host (port, path, query, fragment), so the origin, query and path rules
 *  apply to it as to a full link; any other bare domain is kept
 *  as written and reads as outside the origin. */
function linksIn(text: string, base: string | null): string[] {
  const out: string[] = [];
  const rest = text.replace(URL_RE, (raw) => {
    out.push(withoutTrailing(raw));
    return ' ';
  });
  const host = base === null ? null : base.replace(/^https?:\/\//, '').toLowerCase();
  for (const raw of rest.match(BARE_DOMAIN_RE) ?? []) {
    const bare = withoutTrailing(raw);
    const cut = bare.search(/[/#?:]/);
    const bareHost = (cut < 0 ? bare : bare.slice(0, cut)).toLowerCase();
    out.push(host !== null && bareHost === host ? `${base}${cut < 0 ? '' : bare.slice(cut)}` : bare);
  }
  return out;
}

/**
 * Whether `url` is on the configured origin `base` (from {@link linkOrigin}).
 * The ONE origin test: the URL's own parsed origin must equal `base` (so a
 * different scheme, host or port is another origin, whatever its length),
 * and its text must start with `base`, so the path the rules read is the
 * text after the origin. Scheme and host compare case-insensitively.
 */
function onOrigin(url: string, base: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.origin !== base) return false;
  if (!url.toLowerCase().startsWith(base)) return false;
  // The origin ends at the host: what follows must start a path, a query
  // or a fragment, never a port or userinfo.
  return url.length === base.length || /^[/?#]/.test(url.slice(base.length));
}

/**
 * The rules 1 to 3 `text` breaks, one line each; empty when it keeps them.
 * Every link must be on the configured origin, with no query and no
 * signing step in its path, and the text may carry at most one distinct
 * link.
 */
export function alertContentProblems(text: string, check: ContentCheck): string[] {
  const problems: string[] = [];
  const base = linkOrigin(check.appOrigin);
  const links = new Set<string>();
  for (const url of linksIn(text, base)) {
    links.add(url);
    if (base === null || !onOrigin(url, base)) {
      problems.push(`links outside the app origin: ${url}`);
      continue;
    }
    const path = url.slice(base.length) || '/';
    if (path.includes('?')) problems.push(`link carries a query: ${url}`);
    else if (!LINK_PATH.test(path)) problems.push(`link is not a plain page path: ${url}`);
    if (STEP_SEGMENT.test(path)) problems.push(`link names a signing or connecting step: ${url}`);
  }
  for (const raw of text.match(DEEP_LINK_RE) ?? []) problems.push(`carries a wallet or app deep link: ${withoutTrailing(raw)}`);
  if (links.size > 1) problems.push(`carries ${links.size} links; at most one view link`);
  if (check.english) {
    for (const p of REQUEST_PATTERNS) if (p.re.test(text)) problems.push(p.rule);
    for (const p of STATUS_PATTERNS) if (p.re.test(text)) problems.push(p.rule);
  }
  return problems;
}

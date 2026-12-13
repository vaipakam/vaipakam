/**
 * #4207 — read-only access links: the signed messages and the shared
 * rules both the agent and alpha05 apply.
 *
 * An owner gives an accountant, a partner or a co-owner a link that opens
 * a read-only view of the owner's address on ONE network. The link page
 * loads no wallet code, so it has nothing to sign with. The owner creates,
 * lists and withdraws links by signing a message (never a transaction).
 *
 * The link's secret is drawn by the owner's browser. The signed text and
 * the request body carry only its hash, so the service never receives the
 * secret when a link is created. It stores the hash, and hashes the secret
 * a viewer presents to find the row. A withdrawn or expired link stops
 * resolving at once.
 *
 * Like the alert family (`alertsMessage.ts`), each message is ONE source
 * for both sides, so the wallet prompt and the agent's reconstruction are
 * the same bytes. Each action has its own headline and body, so a
 * signature for one action never authorises another. Each also ends with
 * the hash of a request key only the requesting browser holds (#3836).
 */

import { keccak256 } from 'viem';

/** A link's scope is the network it was created on. A link never widens:
 *  to cover another network the owner makes a new link. */
export interface ViewLinkScope {
  chainId: number;
}

/** The choices the create screen offers, in days. The agent accepts any
 *  expiry inside `VIEW_LINK_MIN_SECONDS`..`VIEW_LINK_MAX_SECONDS`. */
export const VIEW_LINK_EXPIRY_DAYS = [1, 7, 30, 90, 365] as const;
export const VIEW_LINK_MIN_SECONDS = 60 * 60;
export const VIEW_LINK_MAX_SECONDS = 366 * 24 * 60 * 60;

/** The most links a wallet may hold that have not expired. */
export const VIEW_LINK_MAX_LIVE = 20;

/** The longest label, in characters. A label is the owner's own note
 *  (who the link is for); only the owner's list shows it. */
export const VIEW_LINK_LABEL_MAX = 60;

const SECRET_RE = /^0x[0-9a-f]{64}$/;
const HASH_RE = /^0x[0-9a-f]{64}$/;

/** True for a well-shaped link secret: 32 bytes, lower-case 0x hex. */
export function isViewLinkSecret(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && SECRET_RE.test(value);
}

/** True for a well-shaped link id (the hash of its secret). */
export function isViewLinkId(value: unknown): value is `0x${string}` {
  return typeof value === 'string' && HASH_RE.test(value);
}

/** A fresh link secret, from the platform's secure random source. */
export function newViewLinkSecret(): `0x${string}` {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return `0x${[...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** The link's id: the hash of its secret, which is all the service keeps. */
export function viewLinkId(secret: `0x${string}`): `0x${string}` {
  return keccak256(secret);
}

/** Why a label cannot be used, or null. Control characters and line
 *  breaks are refused, so the signed text keeps its lines. */
export function viewLinkLabelProblem(label: string): string | null {
  if ([...label].length > VIEW_LINK_LABEL_MAX) return `the label may be at most ${VIEW_LINK_LABEL_MAX} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(label)) return 'the label may not contain line breaks or control characters';
  return null;
}

/** Why an expiry cannot be used for a request made at `issuedAt`, or null. */
export function viewLinkExpiryProblem(expiresAt: number, issuedAt: number): string | null {
  if (!Number.isSafeInteger(expiresAt)) return 'expiresAt must be whole unix seconds';
  const span = expiresAt - issuedAt;
  if (span < VIEW_LINK_MIN_SECONDS) return 'a link must last at least an hour';
  if (span > VIEW_LINK_MAX_SECONDS) return 'a link may last at most 366 days';
  return null;
}

function trailer(wallet: string, chainId: number, issuedAt: number, keyHash: string): string[] {
  return [
    `Wallet: ${wallet.toLowerCase()}`,
    `Chain id: ${chainId}`,
    `Issued at (unix): ${issuedAt}`,
    `Request key hash (only the requesting browser holds the key): ${keyHash.toLowerCase()}`,
  ];
}

/** Create: names the link's id, its label, its expiry and its network. */
export function buildViewLinkCreateMessage(
  wallet: string,
  chainId: number,
  link: { id: string; label: string; expiresAt: number },
  issuedAt: number,
  keyHash: string,
): string {
  return [
    'Vaipakam — Create a read-only link',
    '',
    'I create a link that shows the wallet below on the network below,',
    'read-only, to whoever opens it, until it expires or I withdraw it.',
    'It cannot sign or move anything. Signing this message is not a',
    'transaction and costs no gas.',
    '',
    `Link id: ${link.id.toLowerCase()}`,
    `Label: ${link.label}`,
    `Expires at (unix): ${link.expiresAt}`,
    ...trailer(wallet, chainId, issuedAt, keyHash),
  ].join('\n');
}

/** List: shows the owner its links and their labels. */
export function buildViewLinkListMessage(wallet: string, chainId: number, issuedAt: number, keyHash: string): string {
  return [
    'Vaipakam — Show my read-only links',
    '',
    'I ask to see the read-only links made for the wallet below, with',
    'their labels. Signing this message is not a transaction and costs',
    'no gas.',
    '',
    ...trailer(wallet, chainId, issuedAt, keyHash),
  ].join('\n');
}

/** Withdraw: names one link, or every link the signer may withdraw. */
export function buildViewLinkWithdrawMessage(
  wallet: string,
  chainId: number,
  which: { id: string } | 'all',
  issuedAt: number,
  keyHash: string,
): string {
  return [
    'Vaipakam — Withdraw read-only links',
    '',
    'I withdraw the read-only link named below. A withdrawn link stops',
    'opening at once and its record is deleted. Signing this message is',
    'not a transaction and costs no gas.',
    '',
    `Withdraw: ${which === 'all' ? 'every link' : which.id.toLowerCase()}`,
    ...trailer(wallet, chainId, issuedAt, keyHash),
  ].join('\n');
}

/** One of the owner's links, as the list answers it. */
export interface ViewLinkRow {
  id: `0x${string}`;
  chainId: number;
  label: string;
  createdAt: number;
  expiresAt: number;
  /** When it was last opened; null when never. */
  lastOpenedAt: number | null;
}

/** What opening a link answers: the address and network it shows, or
 *  that it is no longer active (withdrawn, expired or never made: the
 *  answer is the same for all three, so it says nothing more). */
export type ViewLinkOpen = { active: true; wallet: `0x${string}`; chainId: number; expiresAt: number } | { active: false };

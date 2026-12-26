/**
 * #3769 — alerts for a loan the wallet does not hold
 * (FeaturesOverExistingPartsDesign.md §9).
 *
 * A wallet may watch any loan by its id: the loan's data is public, so no
 * consent from its holders is needed. The agent then tells the wallet's
 * linked Telegram chat when the loan's health level falls into a worse band,
 * when its final due date approaches, when it is repaid and when it is
 * otherwise closed. Every message says the wallet is watching and holds no
 * position in the loan (§12 test 8).
 *
 * This module is the ONE source of what both sides must agree on byte for
 * byte (the shape `alertsMessage.ts` established, #2014): the messages a
 * wallet signs to watch, stop watching and list, which the app shows in the
 * wallet prompt and the agent rebuilds to recover the signer; the default
 * limits; and the alert wording. Each signed message differs in its headline
 * and body, so a signature for one action can never be replayed as another,
 * and each names the loan, so a signature to watch loan 7 cannot watch loan 8.
 * Each ends with the shared lines of every signed message to the agent, the
 * one-time request key's hash among them, so one signature is used once.
 *
 * The messages are frozen from their first release; `watchedLoans.test.ts`
 * pins them verbatim.
 */

import { trailer } from './alertsMessage';

/** Default limits (§13 item 4, owner's call through the coordinator,
 *  2026-11-19). The agent reads its own configuration first. */
export const WATCH_DEFAULT_MAX_LOANS_PER_WALLET = 10;
export const WATCH_DEFAULT_MAX_CHANGES_PER_DAY = 20;

/** How long before a loan's due date the watching wallet is told. */
export const WATCH_DUE_NOTICE_SECONDS = 3 * 24 * 60 * 60;

/** The health-level bands a watched loan is classified by: the same
 *  defaults the app offers a holder for their own loans. A watcher does not
 *  set bands of their own. */
export const WATCH_BANDS = { warn: 1.5, alert: 1.2, critical: 1.05 } as const;

export type WatchBand = 'healthy' | 'warn' | 'alert' | 'critical';

/** Worse bands rank higher. */
export const WATCH_BAND_RANK: Readonly<Record<WatchBand, number>> = {
  healthy: 0,
  warn: 1,
  alert: 2,
  critical: 3,
};

/** The band a health level (1.0 = 1e18 on chain) falls in. */
export function watchBandOf(hf: number): WatchBand {
  if (hf <= WATCH_BANDS.critical) return 'critical';
  if (hf <= WATCH_BANDS.alert) return 'alert';
  if (hf <= WATCH_BANDS.warn) return 'warn';
  return 'healthy';
}

/** Watch: authorises alerts about one loan the wallet need not hold. */
export function buildWatchLoanMessage(wallet: string, chainId: number, loanId: number, issuedAt: number, keyHash: string): string {
  return [
    'Vaipakam — Watch a loan',
    '',
    'I request alerts about the loan below, sent to the Telegram chat',
    'linked to the wallet below. Watching a loan gives no rights over',
    'it. Signing this message proves ownership of the wallet. It is',
    'not a transaction and costs no gas.',
    '',
    `Loan id: ${loanId}`,
    '',
    ...trailer(wallet, chainId, issuedAt, keyHash),
  ].join('\n');
}

/** Stop watching: the counterpart, worded differently. */
export function buildUnwatchLoanMessage(wallet: string, chainId: number, loanId: number, issuedAt: number, keyHash: string): string {
  return [
    'Vaipakam — Stop watching a loan',
    '',
    'I request that alerts about the loan below stop for the wallet',
    'below. Signing this message proves ownership of the wallet. It is',
    'not a transaction and costs no gas.',
    '',
    `Loan id: ${loanId}`,
    '',
    ...trailer(wallet, chainId, issuedAt, keyHash),
  ].join('\n');
}

/** List: which loans the wallet watches is the wallet's private setting,
 *  so reading it back is signed too. */
export function buildListWatchedLoansMessage(wallet: string, chainId: number, issuedAt: number, keyHash: string): string {
  return [
    'Vaipakam — Show the loans I watch',
    '',
    'I request the list of loans the wallet below watches. Signing this',
    'message proves ownership of the wallet. It is not a transaction and',
    'costs no gas.',
    '',
    ...trailer(wallet, chainId, issuedAt, keyHash),
  ].join('\n');
}

/** How a watched loan ended, other than by repayment: the closed statuses the
 *  index records. */
export const WATCH_CLOSED_STATUSES = ['defaulted', 'liquidated', 'settled', 'internal_matched'] as const;
export type WatchClosedStatus = (typeof WATCH_CLOSED_STATUSES)[number];

/** What an index row's status says about the loan's end, or null while the
 *  loan is open. Only a status named here ends a loan: one in settlement
 *  (`fallback_pending`) can still be repaid, and one this build does not know
 *  is not taken for an end. */
export function watchEndOf(status: string): Extract<WatchEvent, { kind: 'repaid' | 'closed' }> | null {
  if (status === 'repaid') return { kind: 'repaid' };
  return (WATCH_CLOSED_STATUSES as readonly string[]).includes(status)
    ? { kind: 'closed', status: status as WatchClosedStatus }
    : null;
}

/** What happened to a watched loan, as the alert states it. */
export type WatchEvent =
  | { kind: 'band'; band: Exclude<WatchBand, 'healthy'>; hf: number }
  | { kind: 'due'; dueAt: number; graceEnd: number; now: number }
  | { kind: 'repaid' }
  | { kind: 'closed'; status: WatchClosedStatus };

/** The largest time an event may carry (unix seconds). */
const TIME_MAX = 2 ** 40;
const isTime = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= TIME_MAX;

/** Read one event from data; null when any field is out of shape. A band must
 *  be the one its figure falls in, so a message never states the two apart. */
export function parseWatchEvent(raw: unknown): WatchEvent | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const e = raw as Record<string, unknown>;
  switch (e.kind) {
    case 'band':
      if (typeof e.hf !== 'number' || !Number.isFinite(e.hf) || e.hf < 0) return null;
      if (e.band === 'healthy' || e.band !== watchBandOf(e.hf)) return null;
      return { kind: 'band', band: e.band as Exclude<WatchBand, 'healthy'>, hf: e.hf };
    case 'due':
      if (!isTime(e.dueAt) || !isTime(e.graceEnd) || !isTime(e.now) || e.graceEnd < e.dueAt) return null;
      return { kind: 'due', dueAt: e.dueAt, graceEnd: e.graceEnd, now: e.now };
    case 'repaid':
      return { kind: 'repaid' };
    case 'closed':
      if (!(WATCH_CLOSED_STATUSES as readonly unknown[]).includes(e.status)) return null;
      return { kind: 'closed', status: e.status as WatchClosedStatus };
    default:
      return null;
  }
}

/** A plain date and time in UTC, the same on every machine. */
export function utcStamp(unix: number): string {
  return new Date(unix * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
}

/** The health level to two places, rounded down, so the text never shows a
 *  better figure than the one read. */
const shownHealth = (hf: number): string => (Math.floor(hf * 100 + 1e-9) / 100).toFixed(2);

function bandLine(band: Exclude<WatchBand, 'healthy'>, hf: number): string {
  const figure = shownHealth(hf);
  if (hf < 1) return `Its health level is ${figure}. Below 1.00 the loan can be liquidated.`;
  if (band === 'critical') return `Its health level is ${figure}, close to 1.00. Below 1.00 the loan can be liquidated.`;
  return band === 'alert' ? `Its health level is ${figure}, at the alert level.` : `Its health level is ${figure}, at the warning level.`;
}

const CLOSED_LINES: Record<WatchClosedStatus, string> = {
  defaulted: 'It was closed as defaulted.',
  liquidated: 'It was liquidated.',
  settled: 'It was settled and closed.',
  internal_matched: 'It was matched against another loan and closed.',
};

/** Whether the event ends the loan, and so the watch. */
export function watchEventEnds(event: WatchEvent): boolean {
  return event.kind === 'repaid' || event.kind === 'closed';
}

function eventLine(event: WatchEvent): string {
  switch (event.kind) {
    case 'band':
      return bandLine(event.band, event.hf);
    case 'due':
      return event.now < event.dueAt
        ? `Its final payment is due by ${utcStamp(event.dueAt)}.`
        : `Its final payment was due by ${utcStamp(event.dueAt)}. The grace period ${event.now < event.graceEnd ? 'ends' : 'ended'} ${utcStamp(event.graceEnd)}.`;
    case 'repaid':
      return 'It has been repaid.';
    case 'closed':
      return CLOSED_LINES[event.status];
  }
}

/** The title of every watched-loan alert, on every rail. */
export const WATCH_ALERT_TITLE = 'A loan you watch';

/**
 * One alert's text. English in every locale for now, like the periodic
 * interest reminder; the statement that the wallet holds no position is in
 * every message whatever the event. `link` is the ready link to the loan's
 * page (`appLink`): this module builds none of its own.
 */
export function watchAlertText(input: { event: WatchEvent; chainName: string; loanId: number; link: string }): string {
  const { event, chainName, loanId, link } = input;
  return [
    `Vaipakam: watched loan #${loanId} on ${chainName}`,
    eventLine(event),
    'You are watching this loan. Your wallet holds no position in it.',
    watchEventEnds(event) ? 'The loan has ended, so this watch has ended too.' : 'You can stop watching it in the app.',
    link,
  ].join('\n');
}

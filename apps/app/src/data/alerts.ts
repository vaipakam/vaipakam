/**
 * Alert rails (#1033) — typed client for the apps/agent Worker's
 * settings endpoints, framed for the naive user as OUTCOME toggles
 * rather than raw health-factor numbers.
 *
 * Backend reality this module encodes (verified 2026-07-05):
 *  - `PUT /thresholds` upserts HF bands + event opt-ins; the wallet
 *    field is body-trusted (no signature) for plain writes, EXCEPT
 *    that disabling the due-date reminder requires an EIP-191
 *    ownership proof (silencing a warning lane is the suppression
 *    tier — same rule as link/unlink). The field is also sent ONLY
 *    when the user changed that toggle on this device: a fresh
 *    device's defaults must never overwrite a stored opt-out made
 *    elsewhere (the agent preserves the flag when absent).
 *  - `POST /link/telegram` issues a one-time handshake code (+ bot
 *    deep link when the operator configured the bot username). This
 *    one REQUIRES an EIP-191 wallet signature: completing the
 *    handshake points the wallet's whole alert stream at a Telegram
 *    chat, so the agent only issues a code to the wallet's owner.
 *  - `POST /unlink/telegram` clears the stored wallet ↔ chat link
 *    (added alongside this feature — the privacy promise needs it).
 *    Also signature-gated, over a distinct unlink message: silently
 *    stopping someone else's risk alerts would be the mirror attack.
 *  - The HF-band watcher lives in apps/keeper; the agent runs the
 *    periodic-interest pre-notify. There is NO claim-ready detector
 *    yet, so this UI deliberately does not promise one.
 *
 * Fail-closed: when `VITE_AGENT_ORIGIN` is unset the feature is
 * hidden behind an honest "not set up in this build" message and no
 * request is ever fired — a null origin must never silently point a
 * staging build at production (the bug apps/defi's Alerts page
 * documents).
 *
 * The "risky loan" toggle maps to the keeper's HF bands: ON sends
 * the sensible defaults (1.5 / 1.2 / 1.05 — the same bands apps/defi
 * exposes as raw numbers); OFF sends floor bands just above 1.0, so
 * the user still gets one last-moment warning right before
 * liquidation instead of total silence. Raw bands are editable only
 * under the advanced-mode reveal.
 */
import {
  alertPhraseFingerprint,
  alertPhraseProblem,
  isAlertMarkerId,
  buildAlertPhraseClearMessage,
  buildAlertPhraseMessage,
  buildAlertSettingsMessage,
  buildTelegramLinkMessage,
  buildTelegramStatusMessage,
  buildTelegramTestMessage,
  buildTelegramUnlinkMessage,
  requestKeyHash,
} from '@vaipakam/lib/alertsMessage';
import type { AlertSettingsChange } from '@vaipakam/lib/alertsMessage';
import { levelsInForce, readSettingsInForce, readWaitingSettings, type AlertSettingPart, type SettingsInForce, type WaitingSettings } from '@vaipakam/lib/alertSettingsWaiting';
import { copy } from '../content/copy';
import { agentOrigin as configuredAgentOrigin } from '../lib/endpoints';
import { noteReference, serviceFetch } from '../lib/serviceRequest';
import {
  newAlertRequest,
  signAndSendAlertRequest,
  type PendingAlertRequest,
} from './alertRequest';
import { offChainFetch } from '../lib/offChainNetwork';

/* The four signed messages (link, unlink, save settings, test alert) come from `@vaipakam/lib/alertsMessage`
 * (#2014) — ONE builder per action, imported by both this client and
 * the agent Worker, because the Worker reconstructs the exact bytes
 * to recover the signer and a drifted character rejects every
 * request. They used to be hand-copied here alongside the agent's,
 * held identical only by comments saying they must be; the erasure
 * family (`@vaipakam/lib/erasureMessage`) had already established
 * the fix. Deliberately NOT re-exported from here — nothing in the
 * app imports a builder directly, and a pass-through export is one
 * more place a future consumer could bind to instead of the lib. */

const TIMEOUT_MS = 6_000;

function agentOrigin(): string | null {
  return configuredAgentOrigin(import.meta.env);
}

export function alertsConfigured(): boolean {
  return agentOrigin() !== null;
}

/**
 * What this deployment can do on the Push rail, as the agent reports it
 * (#2251).
 *
 * The app used to offer Push on its own build-time channel address alone, so a
 * deployment whose signer was unset or malformed said "Push delivery is on"
 * and sent nothing. The agent answers from the same rail it sends with, and
 * names the channel it posts as, which is also the channel the subscribe link
 * must open — so the link can no longer point at a channel the platform does
 * not post to.
 *
 * - `available` — the rail can issue a request, as `channel`. It does not
 *   promise Push accepts every send; that is only known per send.
 * - `unavailable` — this deployment cannot send Push at all.
 * - `not-offered` — the service does not offer Push alerts. A choice, so the
 *   card says exactly that and never that something is broken.
 * - `unknown` — the agent could not be asked (unreachable, or an agent that
 *   predates the endpoint). Never read as either of the others.
 *
 * `scope` is WHOSE rail the answer covers, kept rather than dropped (Codex
 * #2665 r1). `service` covers every Push message the service sends, which is
 * what a current agent answers. An agent from before that may answer `agent`,
 * for payment reminders alone, and the card then says which alerts the answer
 * covers.
 */
export type PushStatusScope = 'agent' | 'service';

export type PushRailState =
  | { kind: 'available'; channel: `0x${string}`; channelUrl: string; scope: PushStatusScope }
  | { kind: 'unavailable'; scope: PushStatusScope }
  | { kind: 'not-offered' }
  | { kind: 'unknown' };

/**
 * #2723 — on which chains the alert service charges the paid-Push fee, as the
 * service itself states it (`billedChainIds` on `GET /push/status`). Whether
 * Push is billed is the biller's answer, exactly as whether Push can be sent
 * is the sender's: the app never infers it from the fee configured on chain,
 * which is set whether or not anything charges it.
 *
 * - `known` — the list as stated; empty means no chain is billed.
 * - `unknown` — the service could not be asked, or predates the field. Never
 *   read as "not billed": the card says it could not confirm.
 */
export type PushBillingState =
  | { kind: 'known'; chainIds: readonly number[] }
  | { kind: 'unknown' };

/** What one `GET /push/status` answers: the rail, and the billing posture. */
export interface PushStatus {
  rail: PushRailState;
  billing: PushBillingState;
}

const UNKNOWN_PUSH_STATUS: PushStatus = {
  rail: { kind: 'unknown' },
  billing: { kind: 'unknown' },
};

export async function fetchPushStatus(): Promise<PushStatus> {
  const origin = agentOrigin();
  if (!origin) return UNKNOWN_PUSH_STATUS;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await offChainFetch(`${origin}/push/status`, { signal: ctrl.signal });
    if (!res.ok) return UNKNOWN_PUSH_STATUS;
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { rail: parsePushStatus(data), billing: parsePushBilling(data) };
  } catch {
    return UNKNOWN_PUSH_STATUS;
  } finally {
    clearTimeout(t);
  }
}

/** The `billedChainIds` field, read strictly: a list of positive integer
 *  chain ids, or `unknown`. A malformed entry spoils the whole list, since a
 *  partly readable answer cannot say which chains it left out. */
export function parsePushBilling(data: Record<string, unknown> | null): PushBillingState {
  const ids = data?.billedChainIds;
  if (!Array.isArray(ids)) return { kind: 'unknown' };
  if (!ids.every((id) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0)) {
    return { kind: 'unknown' };
  }
  return { kind: 'known', chainIds: ids as number[] };
}

/** The agent's `GET /push/status` body, read strictly: anything that is not
 *  one of the documented shapes is `unknown`, never a guess. */
export function parsePushStatus(data: Record<string, unknown> | null): PushRailState {
  if (!data) return { kind: 'unknown' };
  // An answer that does not say whose rail it covers cannot be scoped, so
  // it is not used at all.
  const scope = data.scope;
  if (scope !== 'agent' && scope !== 'service') return { kind: 'unknown' };
  if (data.available === false && data.reason === 'not-offered') return { kind: 'not-offered' };
  if (data.available === false) return { kind: 'unavailable', scope };
  if (
    data.available === true &&
    typeof data.channel === 'string' &&
    /^0x[a-fA-F0-9]{40}$/.test(data.channel)
  ) {
    const channel = data.channel as `0x${string}`;
    return {
      kind: 'available',
      channel,
      channelUrl: `https://app.push.org/channels/${channel}`,
      scope,
    };
  }
  return { kind: 'unknown' };
}

/** The bands behind the plain-words "risky loan" toggle. */
export const DEFAULT_BANDS = { warnHf: 1.5, alertHf: 1.2, criticalHf: 1.05 };
/** OFF ≠ silence: floor bands keep a final pre-liquidation warning
 *  while muting the earlier, chattier ones. The three values are
 *  PACKED into a 0.002-wide sliver just above 1.0 (the agent
 *  requires strictly decreasing bands, so they cannot be equal): the
 *  watcher alerts per band transition, and a band this narrow is
 *  usually crossed within one poll tick — one transition, one
 *  message. A loan drifting slowly enough to land separate ticks
 *  inside the sliver can still produce up to three closely-spaced
 *  final warnings; the user-facing copy therefore promises "you'll
 *  still be warned", not "exactly one message". */
export const FLOOR_BANDS = { warnHf: 1.012, alertHf: 1.011, criticalHf: 1.01 };

export interface AlertBands {
  warnHf: number;
  alertHf: number;
  criticalHf: number;
}

export interface AlertPrefs extends AlertBands {
  /** "Message me before an interest payment comes due" — the
   *  periodic-interest pre-notify opt-out (honored server-side via
   *  notify_maturity_approaching). */
  repayDue: boolean;
  /** "Message me if my loan gets risky" — HF-band alerts. */
  risky: boolean;
  /** What this browser last learned about the Telegram link: set by a
   *  test alert that reached the chat or by the agent's status read, and
   *  cleared by an unlink or a status read that found none (#3573). The
   *  card never states it as the link's status: that is the agent's
   *  signed read ({@link fetchTelegramLinkStatus}), and this is only the
   *  optimistic state shown right after a handshake, until the read
   *  confirms it. Unlink stays reachable whatever it says. */
  telegramLinked: boolean;
  /** Push rail opt-in. One-way on the backend: `push_channel` is
   *  COALESCE-preserved on later saves, so enabling sticks and there
   *  is no unset path through /thresholds today. */
  pushEnabled: boolean;
  /** What the last save's answer said still waits on this protected account
   *  (`null`: nothing). The other fields keep the values in force meanwhile. */
  waiting?: WaitingSettings | null;
}

export const DEFAULT_PREFS: AlertPrefs = {
  repayDue: true,
  risky: true,
  telegramLinked: false,
  pushEnabled: false,
  ...DEFAULT_BANDS,
};

/**
 * The four fields that are OPT-INS — each one a channel or a lane the
 * user has asked to receive. The HF bands are not among them: they
 * tune an opt-in already made (the advanced form only appears once
 * `risky` is on), so changing one neither enrols nor withdraws.
 */
const OPT_IN_FLAGS = ['repayDue', 'risky', 'telegramLinked', 'pushEnabled'] as const;

/**
 * Does this save ADD an opt-in — i.e. is it enrolment (#1961 review
 * round 9 P1)?
 *
 * The Terms gate holds enrolment and never holds an opt-out, so the
 * question it has to ask about an alerts save is which of the two this
 * one is. Round 8 answered it by asking whether anything was left
 * enabled AFTERWARDS, which is not the same question and got it wrong
 * in the common case: fresh preferences default `repayDue` and `risky`
 * both on, so a held user switching either one off produced a record
 * that still had the other on, was read as enrolment, and was refused.
 * Every user with two lanes enabled was locked out of disabling either
 * — the gate trapping somebody in a subscription, which is precisely
 * the shape it exists to avoid.
 *
 * So the DIRECTION decides, per field, against what is stored now: a
 * flag going false → true is enrolment; a flag going true → false, or
 * a save that flips nothing, is not.
 *
 * The baseline is REQUIRED, and that is the honest signature rather
 * than a convenience (review round 10 P1). An earlier version accepted
 * `null` and failed closed on it, which read as a guard and was not
 * one: `loadAlertPrefs` returns `DEFAULT_PREFS` when storage is empty,
 * so no caller could ever reach that branch. Dead code shaped like
 * protection is worse than no code, because it answers the question
 * "what happens when the baseline is unknown" with something that
 * never runs.
 *
 * On a device with no saved record the baseline IS the defaults, both
 * lanes on, and a held user's first opt-out is judged against them.
 * Making that case fail closed instead would re-create exactly the
 * lock-out this function was written to remove, since the untouched
 * default lane is what would trip it. What USED to remain here — the
 * whole record travelling with every save, so that first opt-out also
 * posted the untouched default lane's bands — was closed on the wire
 * by #2000: bands are sent only on a save that changed the risky lane
 * (see `SaveAlertPrefsOptions.bandsChanged`), and the agent preserves
 * stored values on absence, so a defaults-derived save no longer
 * writes anything the user did not touch.
 */
export function addsAlertOptIn(prev: AlertPrefs, next: AlertPrefs): boolean {
  return OPT_IN_FLAGS.some((flag) => next[flag] && !prev[flag]);
}

/** The agent re-validates warn > alert > critical > 1.00 and rejects
 *  otherwise — mirror it client-side so the advanced form can explain
 *  instead of surfacing a bare 400. */
export function bandsValid(b: AlertBands): boolean {
  return b.warnHf > b.alertHf && b.alertHf > b.criticalHf && b.criticalHf > 1.0;
}

const storageKey = (chainId: number, wallet: string) =>
  `app.alerts.${chainId}.${wallet.toLowerCase()}`;

export function loadAlertPrefs(chainId: number, wallet: string): AlertPrefs {
  try {
    const raw = localStorage.getItem(storageKey(chainId, wallet));
    if (!raw) return DEFAULT_PREFS;
    const kept = JSON.parse(raw) as Partial<AlertPrefs>;
    const waiting = kept.waiting
      ? readWaitingSettings({ fields: kept.waiting.parts, effective_at: kept.waiting.effectiveAt })
      : null;
    return { ...DEFAULT_PREFS, ...kept, waiting };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function storeAlertPrefs(
  chainId: number,
  wallet: string,
  prefs: AlertPrefs,
): void {
  try {
    localStorage.setItem(storageKey(chainId, wallet), JSON.stringify(prefs));
  } catch {
    // storage full/blocked — the server-side copy is authoritative
  }
}

interface PostResult {
  ok: boolean;
  status: number;
  /** Parsed JSON body, or null when absent/malformed — parsed HERE,
   *  under the same abort deadline as the request itself (#2013 r5
   *  P2, the same hazard #2008 fixed in diagErasure): headers can
   *  arrive within the timeout while the body stalls forever, and a
   *  `res.json()` back in a caller would then hang with no timer
   *  left to cut it — the card stuck busy with its controls
   *  disabled. An abort during the read rejects `json()`, which is
   *  caught and reads as a malformed body. */
  data: Record<string, unknown> | null;
  /** #3922 — the request reference the agent returned (or the one sent), so
   *  a failure built from this answer can show it. */
  reference: string | null;
}

async function post(path: string, body: unknown): Promise<PostResult> {
  const origin = agentOrigin();
  if (!origin) throw new Error('alerts backend not configured');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    // A network failure throws `ServiceUnreachableError`, carrying the
    // reference this write sent.
    const { res, reference } = await serviceFetch(`${origin}${path}`, {
      method: path === '/thresholds' ? 'PUT' : 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const data = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    return { ok: res.ok, status: res.status, data, reference };
  } finally {
    clearTimeout(t);
  }
}

/** #3922 — an error for a failed agent answer, carrying its reference. */
function failure(res: PostResult, message: string): Error {
  return noteReference(new Error(message), res.reference);
}

export interface SaveAlertPrefsOptions {
  /** True ONLY when this save is the user changing the due-date
   *  toggle. Otherwise the field is omitted from the body entirely —
   *  the agent preserves the stored value on absence, so a fresh
   *  device's defaults can't silently re-enable (or re-disable) an
   *  opt-out made on another device. */
  dueDateChanged?: boolean;
  /** True ONLY when this save is the user changing the RISKY lane —
   *  the toggle itself, or the advanced band numbers behind it
   *  (#2000). The bands are how that lane's state travels (real
   *  bands = on, floor bands = off), and until #2000 they were sent
   *  on EVERY save — so a fresh device's default lane state rode
   *  along with an unrelated change and overwrote an opt-out made
   *  elsewhere, exactly the failure the due-date flag's omission
   *  rule already prevented for its own field. Same rule now: absent
   *  bands mean "no change" and the agent preserves the stored
   *  values (server defaults only when no record exists at all). */
  bandsChanged?: boolean;
  /** True when this save cancels every change that waits and changes nothing
   *  else. No value rides along: this browser may not know what the service
   *  holds, and its answer says (`AlertSaveResult.inForce`). */
  keepWaiting?: boolean;
  /** Wallet signer — required on EVERY save (#2754): the agent stores
   *  nothing that is not signed over a message naming exactly what the
   *  save changes. */
  signMessage: (message: string) => Promise<string>;
  /** #3836 — finish this browser's pending save instead of starting a new
   *  one (its own body and text, asked of the wallet again). */
  resume?: PendingAlertRequest;
}

/** Persist the outcome toggles as the agent's thresholds row. The
 *  body carries EXACTLY what the agent parses — bands, the
 *  pre-notify opt-out (only when just changed), and (when enabling)
 *  the Push flag. No aspirational fields: sending flags the parser
 *  drops would let the UI imply storage that never happens. */
/** What the agent did with a Push opt-in the save carried (#2251).
 *  `stored` — written, or already stored and kept (`kept` on the wire), and
 *  for an agent that predates the answer, since storing it was what those
 *  agents did; `unavailable` — refused: Push is NOT stored for this wallet,
 *  and the save was repeated without it so the rest of it landed. */
export type PushSaveOutcome = 'not-requested' | 'stored' | 'unavailable';

/** What a save reports (#3922): the Push outcome, and the request reference
 *  of the agent's Push refusal when this call received it (null otherwise,
 *  including a kept save finished later: the reference is never kept). */
export interface AlertSaveResult {
  push: PushSaveOutcome;
  pushRefusalReference: string | null;
  /** The part of this save the service holds back, or null when all of it
   *  was applied. */
  waiting: WaitingSettings | null;
  /** After {@link SaveAlertPrefsOptions.keepWaiting}: the settings the
   *  service holds. Absent when its answer did not say. */
  inForce?: SettingsInForce;
}

/** The settings to show once the service has said what it holds. Levels at
 *  the floor are the "risky loan" switch off, as this app saves it. */
export function prefsInForce(before: AlertPrefs, inForce: SettingsInForce): AlertPrefs {
  const { bands, dueDateReminders, push } = inForce;
  const off = bands.warnHf <= FLOOR_BANDS.warnHf;
  return { ...before, ...(off ? {} : bands), risky: !off, repayDue: dueDateReminders, pushEnabled: push };
}

/** The settings to show after a save: what was asked, with each part that
 *  waits left as it is now, and the wait itself kept beside them. */
export function prefsAfterSave(before: AlertPrefs, asked: AlertPrefs, waiting: WaitingSettings | null): AlertPrefs {
  const waits = (part: AlertSettingPart) => waiting?.parts.includes(part) === true;
  const next: AlertPrefs = { ...asked, waiting };
  if (waits('health-levels')) {
    next.risky = before.risky;
    Object.assign(next, levelsInForce(before, asked.risky ? asked : before));
  }
  if (waits('due-date-reminders')) next.repayDue = before.repayDue;
  return next;
}

export async function saveAlertPrefs(
  wallet: `0x${string}`,
  chainId: number,
  prefs: AlertPrefs,
  opts: SaveAlertPrefsOptions,
): Promise<AlertSaveResult> {
  // Bands travel ONLY when this save is the user changing the risky
  // lane (#2000) — mirroring the due-date field's omission rule. Sent
  // unconditionally, a fresh device's DEFAULT lane state (defaults on,
  // real bands) rode along with an unrelated first save and overwrote
  // a floor-band opt-out made on another device; the client cannot
  // tell defaults from state, but it can tell exactly which saves
  // touched the lane, which is the narrower and sufficient signal.
  const bands: AlertBands | undefined = opts.bandsChanged
    ? prefs.risky
      ? { warnHf: prefs.warnHf, alertHf: prefs.alertHf, criticalHf: prefs.criticalHf }
      : FLOOR_BANDS
    : undefined;
  // One signed request per attempt (#2754, #2753): the wallet signs a
  // message naming exactly what this save changes, built from the same
  // values the body carries, and the agent accepts each signed request
  // once. So a repeat without the Push opt-in is a different change and
  // is signed again.
  const attempt = async (withPush: boolean) => {
    const change: AlertSettingsChange = opts.keepWaiting
      ? { keepWaiting: true }
      : {
          ...(bands ? { bands } : {}),
          ...(opts.dueDateChanged ? { dueDateReminders: prefs.repayDue } : {}),
          // One-way by backend design (COALESCE): only sent when enabling.
          ...(withPush && prefs.pushEnabled ? { pushAlerts: true as const } : {}),
        };
    // #3836 — the request names a key only this browser holds, and is kept
    // here until the service answers, so a wallet that needs several owners'
    // approval can finish it later (the card's pending block).
    const req = newAlertRequest(
      'save-settings',
      wallet,
      chainId,
      '/thresholds',
      {
        wallet,
        chain_id: chainId,
        ...(change.bands
          ? {
              warn_hf: change.bands.warnHf,
              alert_hf: change.bands.alertHf,
              critical_hf: change.bands.criticalHf,
            }
          : {}),
        ...(change.dueDateReminders !== undefined
          ? { notify_maturity_approaching: change.dueDateReminders }
          : {}),
        ...(change.pushAlerts ? { push_channel: 'subscribed' } : {}),
        ...(change.keepWaiting ? { keep_waiting: true } : {}),
      },
      (issuedAt, keyHash) => buildAlertSettingsMessage(wallet, chainId, change, issuedAt, keyHash),
      // `pushRefused` rides with the kept request (#3836): the save sent
      // again without the Push opt-in is one the agent already refused Push
      // for, so finishing it later must report Push as not stored.
      {
        prefs,
        dueDateChanged: !!opts.dueDateChanged,
        bandsChanged: !!opts.bandsChanged,
        keepWaiting: !!opts.keepWaiting,
        pushRefused: !withPush && prefs.pushEnabled,
      },
    );
    return signAndSendAlertRequest(req, opts.signMessage, post);
  };
  let res =
    opts.resume?.kind === 'save-settings'
      ? await signAndSendAlertRequest(opts.resume, opts.signMessage, post, 'resume')
      : await attempt(true);
  // #2251 (Codex #2665 r1) — the agent refuses a NEW Push opt-in it cannot
  // honour by refusing the WHOLE save with a 409, so that an app bundle
  // from before this change reads it as a failure rather than as "Push is
  // on". This client knows the answer: Push is not stored, and the same
  // save is sent again without the opt-in so everything else in it lands.
  let pushRefused =
    opts.resume?.kind === 'save-settings' &&
    (opts.resume.context as { pushRefused?: unknown } | undefined)?.pushRefused === true;
  let pushRefusalReference: string | null = null;
  if (res.status === 409 && res.data?.error === 'push-unavailable') {
    pushRefused = true;
    pushRefusalReference = res.reference;
    res = await attempt(false);
  }
  if (!res.ok) {
    if (res.status === 503 && res.data?.error === 'optout-unavailable') {
      // Rollout window: the agent can't store an opt-out until its
      // storage migration lands. Honest, plain-words failure — the
      // opposite of silently pretending the switch worked.
      throw failure(res, copy.alerts.optoutUnavailable);
    }
    if (res.status === 503 && res.data?.error === 'verification-unavailable') {
      throw failure(res, copy.alerts.signatureCheckUnavailable);
    }
    if (res.status === 409 && res.data?.error === 'request-already-used') {
      throw failure(res, copy.alerts.requestAlreadyUsed);
    }
    if (res.status === 409 && res.data?.error === 'request-superseded') {
      throw failure(res, copy.alerts.requestSuperseded);
    }
    if (res.status === 503 && res.data?.error === 'order-unavailable') {
      throw failure(res, copy.alerts.serviceUpgrading);
    }
    if (res.status === 503 && res.data?.error === 'protection-unknown') {
      throw failure(res, copy.alerts.settingsProtectionUnknown);
    }
    throw failure(res, `saving alert settings failed (${res.status})`);
  }
  const waiting = readWaitingSettings(res.data?.waiting);
  const held = readSettingsInForce(res.data?.in_force);
  const inForce = held ? { inForce: held } : {};
  if (pushRefused) return { push: 'unavailable', pushRefusalReference, waiting, ...inForce };
  if (!prefs.pushEnabled || opts.keepWaiting) return { push: 'not-requested', pushRefusalReference: null, waiting, ...inForce };
  return { push: 'stored', pushRefusalReference: null, waiting, ...inForce };
}

/** #3836 — the plain-words reason for a signed request the alert service
 *  refused for what the request was rather than what it asked: a newer one
 *  already applied, a repeat, or a check it could not run yet. Null for any
 *  other answer. */
function signedRequestRefusal(res: PostResult): string | null {
  const error = res.data?.error;
  if (res.status === 409 && error === 'request-superseded') return copy.alerts.requestSuperseded;
  if (res.status === 409 && error === 'request-already-used') return copy.alerts.requestUsedAgain;
  if (res.status === 503 && error === 'verification-unavailable') return copy.alerts.requestCheckUnavailable;
  return null;
}

export interface TelegramLink {
  code: string;
  botUrl: string | null;
  /** The bot's `@handle`, read from `botUrl`, so the card can say which bot
   *  to send the code to from another Telegram account. Null when the link
   *  names none. */
  botName: string | null;
}

/** The message that links the account sending it: the bot's own `/start`
 *  command with the code, exactly what the deep link sends. A Telegram
 *  command, never translated. */
export function telegramStartMessage(code: string): string {
  return `/start ${code}`;
}

/** The `@handle` a `https://t.me/<handle>?start=…` deep link names, or null
 *  for anything else. Telegram handles are 5 to 32 letters, digits and
 *  underscores. */
export function telegramBotName(botUrl: string | null): string | null {
  if (!botUrl) return null;
  try {
    const u = new URL(botUrl);
    if (u.protocol !== 'https:' || u.hostname !== 't.me') return null;
    const name = u.pathname.replace(/^\//, '');
    return /^[A-Za-z0-9_]{5,32}$/.test(name) ? `@${name}` : null;
  } catch {
    return null;
  }
}

/** Start the Telegram handshake: the wallet signs a free ownership
 *  proof (no gas, no transaction), then the agent issues a one-time
 *  code the user sends to the bot (deep link when configured). */
export async function issueTelegramLink(
  wallet: `0x${string}`,
  chainId: number,
  signMessage: (message: string) => Promise<string>,
  resume?: PendingAlertRequest,
): Promise<TelegramLink> {
  const req =
    resume?.kind === 'link'
      ? resume
      : newAlertRequest('link', wallet, chainId, '/link/telegram', { wallet, chain_id: chainId }, (issuedAt, keyHash) =>
          buildTelegramLinkMessage(wallet, chainId, issuedAt, keyHash),
        );
  const res = await signAndSendAlertRequest(req, signMessage, post, req === resume ? 'resume' : 'start');
  if (!res.ok) throw failure(res, signedRequestRefusal(res) ?? `starting the Telegram link failed (${res.status})`);
  const code = res.data?.code;
  if (typeof code !== 'string' || !code) {
    throw failure(res, 'the alerts backend returned no link code');
  }
  const raw = res.data?.bot_url;
  const botUrl = typeof raw === 'string' ? raw : null;
  return { code, botUrl, botName: telegramBotName(botUrl) };
}

/** Result of a test-alert round-trip (UX-012). `sent` proves delivery
 *  (gate "linked" on it); `not-linked` means the bot handshake never
 *  completed, and carries the reference the agent's refusal returned
 *  (#3922). A transient or backend failure is thrown, also carrying it. */
export type TestAlertResult = { kind: 'sent' } | { kind: 'not-linked'; reference: string | null };

/** Push ONE real test alert to the wallet's linked Telegram chat. Signs
 *  a free ownership proof first, then asks the agent to send. The agent
 *  looks up the stored chat id: a `404 not-linked` means the code was
 *  never delivered to the bot — surfaced so the UI can say so instead of
 *  the old self-attested "I've done it" that hid a fumbled handshake. */
export async function sendTestTelegramAlert(
  wallet: `0x${string}`,
  chainId: number,
  signMessage: (message: string) => Promise<string>,
  resume?: PendingAlertRequest,
): Promise<TestAlertResult> {
  const req =
    resume?.kind === 'test-alert'
      ? resume
      : newAlertRequest('test-alert', wallet, chainId, '/telegram/test', { wallet, chain_id: chainId }, (issuedAt, keyHash) =>
          buildTelegramTestMessage(wallet, chainId, issuedAt, keyHash),
        );
  const res = await signAndSendAlertRequest(req, signMessage, post, req === resume ? 'resume' : 'start');
  if (res.ok) return { kind: 'sent' };
  // Only a body-tagged `not-linked` is the fumbled-handshake case. A
  // bare 404 (e.g. the endpoint not deployed yet) must NOT masquerade
  // as "your chat isn't linked" — fall through to the generic error.
  if (res.status === 404 && res.data?.error === 'not-linked') return { kind: 'not-linked', reference: res.reference };
  // #3922 — any other answer is a service failure: thrown with its
  // reference, so the card shows both.
  throw failure(res, copy.alerts.testAlertError);
}

/** Clear the stored wallet ↔ Telegram link server-side. Signs the
 *  unlink ownership proof first (free, not a transaction). */
export async function unlinkTelegram(
  wallet: `0x${string}`,
  chainId: number,
  signMessage: (message: string) => Promise<string>,
  resume?: PendingAlertRequest,
): Promise<TelegramUnlinkOutcome> {
  const req =
    resume?.kind === 'unlink'
      ? resume
      : newAlertRequest('unlink', wallet, chainId, '/unlink/telegram', { wallet, chain_id: chainId }, (issuedAt, keyHash) =>
          buildTelegramUnlinkMessage(wallet, chainId, issuedAt, keyHash),
        );
  const res = await signAndSendAlertRequest(req, signMessage, post, req === resume ? 'resume' : 'start');
  // #3246 — the service could not check whether the wallet has protected
  // mode on, so it changed nothing (a failed read must never silence a
  // protected account's alerts).
  if (res.status === 503 && res.data?.error === 'protection-unknown') {
    return { scope: 'wallet', pending: [], protectionUnknown: true, reference: res.reference };
  }
  if (!res.ok) throw failure(res, signedRequestRefusal(res) ?? `unlinking Telegram failed (${res.status})`);
  const pending = Array.isArray(res.data?.pending)
    ? (res.data.pending as unknown[]).flatMap((p) => {
        const r = p as { chain_id?: unknown; effective_at?: unknown };
        // `effective_at` is null while the chat being removed has not yet
        // received the notice: the wait has not started, so there is no
        // end time yet.
        return typeof r.chain_id === 'number' &&
          (typeof r.effective_at === 'number' || r.effective_at === null)
          ? [{ chainId: r.chain_id, effectiveAt: r.effective_at }]
          : [];
      })
    : [];
  // The service reports which SCOPE the clear applied to (#2013 r4):
  // 'wallet' for an ordinary key (the universal controller), 'chain'
  // for a smart account whose contract approved on the signed chain
  // only — the confirmation the card shows must match what actually
  // happened. A missing field (an agent from before the scoped
  // response) means the old wallet-wide behaviour.
  return { scope: res.data?.scope === 'chain' ? 'chain' : 'wallet', pending, protectionUnknown: false, reference: null };
}

/** What an unlink did (#3246). `pending` lists the chains whose chat is NOT
 *  removed yet: protected mode is on there, so the removal waits the account's
 *  delay and that chat keeps getting alerts (and may cancel) until
 *  `effectiveAt` (unix seconds). `protectionUnknown` means nothing changed. */
export interface TelegramUnlinkOutcome {
  scope: 'wallet' | 'chain';
  /** Chains whose removal waits under protected mode (#3246).
   *  `effectiveAt` is null until the chat has been told (no end time yet). */
  pending: { chainId: number; effectiveAt: number | null }[];
  protectionUnknown: boolean;
  /** #3922 — the request reference when `protectionUnknown` (a service
   *  refusal the card shows); null otherwise. */
  reference: string | null;
}

// ─── The link status (#3573) ─────────────────────────────────────────────

/** A removal (`unlink`) or chat move (`replace`) waiting under protected
 *  mode. `effectiveAt` (unix seconds) is null while the chat being removed
 *  has not yet received the notice: the wait has not started.
 *  `delaySeconds` is the wait, null when the answer did not say. */
export interface TelegramPendingChange {
  kind: 'unlink' | 'replace';
  effectiveAt: number | null;
  delaySeconds: number | null;
}

/** The Telegram link on one network, as the alert service holds it. */
/** The linked chat as the alert service last saw it at a handshake: a
 *  private chat (one Telegram account) or a group, or `unknown` for a chat
 *  linked before the service kept that record; and its label (the account's
 *  @username or name, or the group's title), null when none was kept. */
export interface TelegramLinkedChat {
  kind: 'private' | 'group' | 'unknown';
  label: string | null;
}

/** The Telegram link on one network, as the alert service holds it. `chat`
 *  is null when the service did not say (an older service, or a status this
 *  browser set itself after a test alert). */
export type TelegramLinkStatus =
  | { kind: 'linked'; linkedAt: number | null; pending: TelegramPendingChange | null; chat: TelegramLinkedChat | null }
  | { kind: 'not-linked' };

const posInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** Read the service's status answer strictly: anything that is not exactly
 *  its shape is `null`, and the card says it could not tell. */
export function parseTelegramLinkStatus(data: Record<string, unknown> | null, chainId: number): TelegramLinkStatus | null {
  if (!data || data.ok !== true || data.chain_id !== chainId || typeof data.linked !== 'boolean') return null;
  if (!data.linked) return data.pending === null || data.pending === undefined ? { kind: 'not-linked' } : null;
  const linkedAt = posInt(data.linked_at) ? data.linked_at : null;
  let pending: TelegramPendingChange | null = null;
  if (data.pending !== null && data.pending !== undefined) {
    const p = data.pending as Record<string, unknown>;
    if (p.kind !== 'unlink' && p.kind !== 'replace') return null;
    if (!(p.effective_at === null || posInt(p.effective_at))) return null;
    pending = {
      kind: p.kind,
      effectiveAt: p.effective_at as number | null,
      delaySeconds: Number.isSafeInteger(p.delay_seconds) && (p.delay_seconds as number) >= 0 ? (p.delay_seconds as number) : null,
    };
  }
  let chat: TelegramLinkedChat | null = null;
  if (data.chat !== null && data.chat !== undefined) {
    const c = data.chat as Record<string, unknown>;
    if (c.kind !== 'private' && c.kind !== 'group' && c.kind !== 'unknown') return null;
    if (!(c.label === null || typeof c.label === 'string')) return null;
    chat = { kind: c.kind, label: typeof c.label === 'string' && c.label.trim() !== '' ? c.label : null };
  }
  return { kind: 'linked', linkedAt, pending, chat };
}

/** Ask the alert service whether Telegram is linked for the wallet on
 *  `chainId`, and whether a removal or chat move is waiting (#3573). A read,
 *  but signed (free, not a transaction): whether a wallet has Telegram
 *  alerts is the owner's to know. Any failure is thrown, with its reference
 *  where the service gave one, so the card says it could not tell rather
 *  than falling back to what this browser remembers. */
export async function fetchTelegramLinkStatus(
  wallet: `0x${string}`,
  chainId: number,
  signMessage: (message: string) => Promise<string>,
  resume?: PendingAlertRequest,
): Promise<TelegramLinkStatus> {
  const req =
    resume?.kind === 'link-status'
      ? resume
      : newAlertRequest('link-status', wallet, chainId, '/telegram/status', { wallet, chain_id: chainId }, (issuedAt, keyHash) =>
          buildTelegramStatusMessage(wallet, chainId, issuedAt, keyHash),
        );
  const res = await signAndSendAlertRequest(req, signMessage, post, req === resume ? 'resume' : 'start');
  if (!res.ok) {
    throw failure(
      res,
      signedRequestRefusal(res) ??
        (res.status === 503 && res.data?.error === 'status-unavailable'
          ? copy.alerts.linkStatusUnavailable
          : `${copy.alerts.linkStatusUnavailable} (${res.status})`),
    );
  }
  const status = parseTelegramLinkStatus(res.data, chainId);
  if (!status) throw failure(res, copy.alerts.linkStatusUnavailable);
  return status;
}

// ─── The alert phrase (#3346) ────────────────────────────────────────────

/** Where a phrase applies: the wallet's on every network (set with the
 *  wallet's own key) or this network's own (set by a contract wallet's
 *  approval, which speaks for the network it is on only). */
export type AlertPhraseScope = 'all' | 'network';

/** Whether the wallet has an alert phrase on `chainId`, since when (unix
 *  seconds) and where it applies. The service never returns the phrase
 *  itself. `unknown` when it could not be asked. */
export type AlertPhraseStatus =
  // #4888 — `markerSet` says whether a recognition marker stands beside the
  // phrase; the service never says which one.
  | { kind: 'set'; setAt: number; scope: AlertPhraseScope | null; markerSet: boolean }
  | { kind: 'none' }
  | { kind: 'unknown' };

function phraseScopeOf(v: unknown): AlertPhraseScope | null {
  return v === 'all' || v === 'network' ? v : null;
}

export async function fetchAlertPhraseStatus(wallet: string, chainId: number): Promise<AlertPhraseStatus> {
  const origin = agentOrigin();
  if (!origin) return { kind: 'unknown' };
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await offChainFetch(`${origin}/telegram/phrase?wallet=${encodeURIComponent(wallet)}&chainId=${chainId}`, {
      signal: ctrl.signal,
    });
    if (!res.ok) return { kind: 'unknown' };
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (data?.set === true && typeof data.setAt === 'number') return { kind: 'set', setAt: data.setAt, scope: phraseScopeOf(data.scope), markerSet: data.markerSet === true };
    if (data?.set === false) return { kind: 'none' };
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  } finally {
    clearTimeout(t);
  }
}

/** What setting the phrase did. `set` says whether a group chat is linked
 *  too (a group is never shown the phrase) and where the phrase applies (the
 *  service decides from how the wallet signed; null from a service that does
 *  not say); `no-private-chat` means a private chat must be linked first
 *  (on this network, for a contract wallet), and nothing changed. */
export type AlertPhraseOutcome =
  | { kind: 'set'; groupLinked: boolean; scope: AlertPhraseScope | null }
  // #3922 — a refusal the agent answered carries its request reference.
  | { kind: 'no-private-chat'; reference: string | null };

/** The rule a typed phrase breaks, or null. The same rule the service
 *  applies: a phrase is never cleaned, only accepted or refused. */
export { alertPhraseProblem };

/**
 * Set the wallet's alert phrase and its recognition marker (#4888; a listed
 * marker id, or {@link ALERT_MARKER_NONE}). The wallet signs a text naming
 * one fingerprint of both, never either, so a contract wallet's approval
 * (which its other owners and the chain may see) shows neither. A request
 * that waits for such an approval is kept in this browser WITHOUT them: to
 * finish it, the owner types the phrase and picks the marker again, and both
 * must match what was signed ({@link pendingPhraseMatches}).
 */
export async function setAlertPhrase(
  wallet: `0x${string}`,
  chainId: number,
  phrase: string,
  marker: number,
  signMessage: (message: string) => Promise<string>,
  resume?: PendingAlertRequest,
): Promise<AlertPhraseOutcome> {
  if (alertPhraseProblem(phrase)) throw new Error(copy.alerts.phraseInvalid);
  if (!isAlertMarkerId(marker)) throw new Error(copy.alerts.phraseInvalid);
  let req: PendingAlertRequest;
  if (resume?.kind === 'set-phrase') {
    if (!pendingPhraseMatches(resume, phrase, marker)) throw new Error(copy.alerts.phraseMismatch);
    req = resume;
  } else {
    req = newAlertRequest('set-phrase', wallet, chainId, '/telegram/phrase', { wallet, chain_id: chainId }, () => '');
    const fingerprint = alertPhraseFingerprint(req.requestKey, phrase, marker);
    req = {
      ...req,
      message: buildAlertPhraseMessage(wallet, chainId, fingerprint, req.issuedAt, requestKeyHash(req.requestKey)),
      context: { fingerprint },
    };
  }
  const res = await signAndSendAlertRequest(req, signMessage, post, req === resume ? 'resume' : 'start', { phrase, marker });
  if (res.status === 409 && res.data?.error === 'no-private-chat') return { kind: 'no-private-chat', reference: res.reference };
  if (!res.ok) throw failure(res, signedRequestRefusal(res) ?? `setting the alert phrase failed (${res.status})`);
  return { kind: 'set', groupLinked: res.data?.groupLinked === true, scope: phraseScopeOf(res.data?.scope) };
}

/** Whether `phrase` and `marker` are the pair a waiting set request signed
 *  for. A marker off the list never matches. */
export function pendingPhraseMatches(pending: PendingAlertRequest, phrase: string, marker: number): boolean {
  const fingerprint = (pending.context as { fingerprint?: unknown } | undefined)?.fingerprint;
  return (
    typeof fingerprint === 'string' && isAlertMarkerId(marker) && alertPhraseFingerprint(pending.requestKey, phrase, marker) === fingerprint
  );
}

/** Remove the wallet's alert phrase (its own signed text). Returns where
 *  the removal applied (null from a service that does not say). */
export async function clearAlertPhrase(
  wallet: `0x${string}`,
  chainId: number,
  signMessage: (message: string) => Promise<string>,
  resume?: PendingAlertRequest,
): Promise<AlertPhraseScope | null> {
  const req =
    resume?.kind === 'clear-phrase'
      ? resume
      : newAlertRequest('clear-phrase', wallet, chainId, '/telegram/phrase/clear', { wallet, chain_id: chainId }, (issuedAt, keyHash) =>
          buildAlertPhraseClearMessage(wallet, chainId, issuedAt, keyHash),
        );
  const res = await signAndSendAlertRequest(req, signMessage, post, req === resume ? 'resume' : 'start');
  if (!res.ok) throw failure(res, signedRequestRefusal(res) ?? `removing the alert phrase failed (${res.status})`);
  return phraseScopeOf(res.data?.scope);
}

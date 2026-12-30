/**
 * What THIS browser has done with a wallet's alerts on one network
 * (#3180 Alerts slice 2, ACC-50; RB-ALERT-CHANNELS). The alert service does
 * not tell the app what it has stored, so the page states this record as
 * what this browser knows, never as what the service holds: a link made on
 * another device, or a setting saved there, may exist.
 *
 * Kept per network and wallet in local storage. A read or write that the
 * browser refuses (a private window, storage switched off) leaves the page
 * working, with nothing remembered.
 */
import { levelsInForce, readWaitingSettings, type AlertSettingPart, type WaitingSettings } from '@vaipakam/lib/alertSettingsWaiting';
import { SUPPORTED_CHAINS } from '../../chain/chains';
import { parsePendingRemoval, type AlertAction, type AlertAnswer, type PendingRemoval } from './alerts';

type Hex = `0x${string}`;

export type KnownTelegram =
  /** A link code was issued; it lasts ten minutes and is used once. */
  | { state: 'code'; at: number; expiresAt: number }
  /** A test alert reached the linked chat: the link is proven. */
  | { state: 'confirmed'; at: number }
  /** The wallet unlinked, from this network or from every network. */
  | { state: 'unlinked'; at: number; scope: 'wallet' | 'chain' };

export interface KnownAlerts {
  telegram?: KnownTelegram;
  /** The networks whose chat protected mode keeps receiving alerts after an
   *  unlink, and when each hold ends, as the service last answered an
   *  unlink. Kept apart from `telegram`: a new link code or a test alert
   *  cancels no hold, so neither may erase it; only a later unlink answer,
   *  which names the holds as they are then, replaces it. */
  held?: { at: number; pending: PendingRemoval[] };
  bands?: { warnHf: number; alertHf: number; criticalHf: number; at: number };
  dueDate?: { on: boolean; at: number };
  /** #3434 — the vault outflow alert choice saved from here: `default` is on
   *  while the wallet's protected mode is on and off otherwise. */
  outflow?: { choice: 'on' | 'off' | 'default'; at: number };
  /** What the last save's answer said still waits on this protected account.
   *  The parts it names keep the choice in force until then. */
  waiting?: WaitingSettings | null;
  /** Push is on: switched on from here, or the service said so; `kept` when the service could not send
   *  push at that moment and kept an opt-in it already held. */
  push?: { at: number; outcome: 'stored' | 'kept' };
  /** An earlier record, or the holds it named, could not be read, and when
   *  that was noticed. While it stands a chat may still be receiving alerts
   *  after an unlink this browser no longer knows of. It is stored with the
   *  record, and goes only when the service answers for this network. */
  earlierUnreadable?: { at: number };
}

/** What the browser's storage gave back: a record, none, or text that is no
 *  record. `dropped` names the fields whose shape was wrong. */
export type StoredKnown =
  | { state: 'ok'; known: KnownAlerts; dropped: (keyof KnownAlerts)[] }
  | { state: 'absent' }
  | { state: 'unreadable' };

const FIELDS = ['telegram', 'held', 'bands', 'dueDate', 'outflow', 'push', 'earlierUnreadable'] as const satisfies readonly (keyof KnownAlerts)[];

const PREFIX = 'alpha05.alerts.v1';

function key(chainId: number, wallet: Hex): string {
  return `${PREFIX}:${chainId}:${wallet.toLowerCase()}`;
}

function isNum(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x);
}

/** Read a stored record strictly: a field whose shape is wrong is dropped
 *  and named, never guessed at. */
export function parseKnown(raw: unknown): StoredKnown {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { state: 'unreadable' };
  const r = raw as Record<string, unknown>;
  const out: KnownAlerts = {};
  const t = r.telegram as Record<string, unknown> | undefined;
  if (t && isNum(t.at)) {
    if (t.state === 'code' && isNum(t.expiresAt)) out.telegram = { state: 'code', at: t.at, expiresAt: t.expiresAt };
    else if (t.state === 'confirmed') out.telegram = { state: 'confirmed', at: t.at };
    else if (t.state === 'unlinked' && (t.scope === 'wallet' || t.scope === 'chain')) out.telegram = { state: 'unlinked', at: t.at, scope: t.scope };
  }
  const h = r.held as Record<string, unknown> | undefined;
  if (h && isNum(h.at) && Array.isArray(h.pending)) {
    const pending = h.pending.map((p) =>
      p && typeof p === 'object' ? parsePendingRemoval({ chain_id: (p as PendingRemoval).chainId, effective_at: (p as PendingRemoval).effectiveAt }) : null,
    );
    if (pending.every((p) => p !== null)) out.held = { at: h.at, pending: pending as PendingRemoval[] };
  }
  const b = r.bands as Record<string, unknown> | undefined;
  if (b && isNum(b.warnHf) && isNum(b.alertHf) && isNum(b.criticalHf) && isNum(b.at)) out.bands = { warnHf: b.warnHf, alertHf: b.alertHf, criticalHf: b.criticalHf, at: b.at };
  const d = r.dueDate as Record<string, unknown> | undefined;
  if (d && typeof d.on === 'boolean' && isNum(d.at)) out.dueDate = { on: d.on, at: d.at };
  const o = r.outflow as Record<string, unknown> | undefined;
  if (o && (o.choice === 'on' || o.choice === 'off' || o.choice === 'default') && isNum(o.at)) out.outflow = { choice: o.choice, at: o.at };
  const w = r.waiting as Record<string, unknown> | undefined | null;
  if (w) out.waiting = readWaitingSettings({ fields: w.parts, effective_at: w.effectiveAt });
  const p = r.push as Record<string, unknown> | undefined;
  if (p && isNum(p.at) && (p.outcome === 'stored' || p.outcome === 'kept')) out.push = { at: p.at, outcome: p.outcome };
  const e = r.earlierUnreadable as Record<string, unknown> | undefined;
  if (e && isNum(e.at)) out.earlierUnreadable = { at: e.at };
  return { state: 'ok', known: out, dropped: FIELDS.filter((f) => r[f] !== undefined && out[f] === undefined) };
}

/** What storage holds under one key. */
function readStored(k: string, storage: Pick<Storage, 'getItem'>): StoredKnown {
  try {
    const raw = storage.getItem(k);
    return raw === null ? { state: 'absent' } : parseKnown(JSON.parse(raw));
  } catch {
    return { state: 'unreadable' };
  }
}

/** Records this page visit could not write to the browser's storage, by
 *  key. While one is held it is the record: storage then holds an older
 *  copy, or none, and reading it back would undo a change just made. A later
 *  write that does reach storage releases it. */
const unsaved = new Map<string, KnownAlerts>();

/** The record for one network. A record that could not be read, or whose
 *  holds (or mark) could not, carries `earlierUnreadable`, and so does
 *  whatever is written over it. */
export function readKnown(chainId: number, wallet: Hex, storage: Pick<Storage, 'getItem'> | null = safeStorage()): KnownAlerts {
  const held = unsaved.get(key(chainId, wallet));
  if (held) return held;
  if (!storage) return {};
  const r = readStored(key(chainId, wallet), storage);
  if (r.state === 'absent') return {};
  const mark = { earlierUnreadable: { at: Math.floor(Date.now() / 1000) } };
  if (r.state === 'unreadable') return mark;
  return r.dropped.includes('held') || r.dropped.includes('earlierUnreadable') ? { ...r.known, ...mark } : r.known;
}

/** Merge `patch` into the record for one network. */
export function writeKnown(chainId: number, wallet: Hex, patch: Partial<KnownAlerts>, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeStorage()): KnownAlerts {
  const k = key(chainId, wallet);
  const next = { ...readKnown(chainId, wallet, storage), ...patch };
  try {
    if (!storage) throw new Error('no storage');
    storage.setItem(k, JSON.stringify(next));
    unsaved.delete(k);
  } catch {
    // Not stored: held for this page visit, so the next change merges into
    // it rather than into what storage still has.
    unsaved.set(k, next);
  }
  snapshots.set(k, next);
  notify();
  return next;
}

/** The record each mounted card shows, by key: kept until a write (from this
 *  tab, or from another tab through the storage event) replaces it, so every
 *  card on every page reads one value and an action that finishes while its
 *  card is unmounted still reaches the card shown next. */
const snapshots = new Map<string, KnownAlerts>();
const listeners = new Set<() => void>();
function notify(): void {
  for (const l of listeners) l();
}

export function subscribeKnown(listener: () => void): () => void {
  if (listeners.size === 0) {
    // Nothing listened for other tabs' writes while no card was mounted, so
    // every cached record may be stale: read storage again. A record this
    // visit could not store is still read first (see readKnown).
    snapshots.clear();
    if (typeof window !== 'undefined') window.addEventListener('storage', onStorage);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== 'undefined') window.removeEventListener('storage', onStorage);
  };
}

function onStorage(e: StorageEvent): void {
  if (e.key === null || e.key.startsWith(PREFIX)) {
    if (e.key === null) snapshots.clear();
    else snapshots.delete(e.key);
    notify();
  }
}

export function knownSnapshot(chainId: number, wallet: Hex): KnownAlerts {
  const k = key(chainId, wallet);
  let v = snapshots.get(k);
  if (!v) {
    v = readKnown(chainId, wallet);
    snapshots.set(k, v);
  }
  return v;
}

/** Record what the service did, for the wallet and network that signed,
 *  whichever page is showing when the answer arrives. */
export function recordAnswer(chainId: number, wallet: Hex, action: AlertAction, answer: AlertAnswer, at: number = Math.floor(Date.now() / 1000)): void {
  if (!answer.ok) return;
  if (answer.action === 'link') writeKnown(chainId, wallet, { telegram: { state: 'code', at, expiresAt: at + CODE_LIFETIME_S } });
  else if (answer.action === 'test-alert') writeKnown(chainId, wallet, { telegram: { state: 'confirmed', at } });
  else if (answer.action === 'unlink') {
    const telegram = { state: 'unlinked' as const, at, scope: answer.scope };
    // A wallet-wide unlink cleared every network's link for this wallet, and
    // its answer names every hold protected mode keeps, including on
    // networks this app does not serve: that list replaces the holds on
    // every record. A one-network unlink speaks for this network only, so it
    // replaces this network's hold and keeps the others.
    const chains = answer.scope === 'wallet' ? SUPPORTED_CHAINS.map((c) => c.chainId) : [chainId];
    for (const id of chains) {
      const before = readKnown(id, wallet).held?.pending ?? [];
      const pending = answer.scope === 'wallet' ? answer.pending : [...before.filter((p) => p.chainId !== chainId), ...answer.pending];
      // The answer says what is held on this network now, so nothing about
      // it is left unread.
      writeKnown(id, wallet, { telegram, held: { at, pending }, earlierUnreadable: undefined });
    }
  } else if (answer.action === 'link-status') {
    // #3573 — the service's own answer for this network replaces what an
    // earlier unlink answer said is held here: a removal still waiting, or
    // none. A chat move is not a removal, so it holds nothing here.
    if (answer.chainId !== chainId) return;
    const before = readKnown(chainId, wallet).held?.pending ?? [];
    const here = answer.linked && answer.pending?.kind === 'unlink' ? [{ chainId, effectiveAt: answer.pending.effectiveAt }] : [];
    writeKnown(chainId, wallet, { held: { at, pending: [...before.filter((p) => p.chainId !== chainId), ...here] }, earlierUnreadable: undefined });
  } else if (answer.action === 'save' && answer.inForce) {
    // The service said what it holds: that is the record now.
    const { bands, dueDateReminders, vaultOutflowAlerts, push } = answer.inForce;
    writeKnown(chainId, wallet, {
      waiting: answer.waiting,
      bands: { ...bands, at },
      dueDate: { on: dueDateReminders, at },
      outflow: { choice: vaultOutflowAlerts, at },
      push: push ? { at, outcome: 'stored' } : undefined,
    });
  } else if (typeof action !== 'string') {
    const { bands, dueDateReminders, pushAlerts, vaultOutflowAlerts } = action.save;
    const waits = (...parts: AlertSettingPart[]) => parts.some((p) => answer.action === 'save' && answer.waiting?.parts.includes(p));
    // A level this save raised is in force although a lowered one waits. With
    // no levels known from before, what the others stand at is not known.
    const known = readKnown(chainId, wallet).bands;
    const levels = bands && waits('health-levels') ? known && levelsInForce(known, bands) : bands;
    writeKnown(chainId, wallet, {
      waiting: answer.waiting,
      ...(levels ? { bands: { ...levels, at } } : {}),
      ...(dueDateReminders !== undefined && !waits('due-date-reminders') ? { dueDate: { on: dueDateReminders, at } } : {}),
      ...(vaultOutflowAlerts !== undefined && !waits('vault-outflow', 'vault-outflow-default') ? { outflow: { choice: vaultOutflowAlerts, at } } : {}),
      ...(pushAlerts && answer.push !== 'not-requested' ? { push: { at, outcome: answer.push } } : {}),
    });
  }
}

/** How long a Telegram link code lasts, as the service issues it. */
export const CODE_LIFETIME_S = 600;

function safeStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * #4811 — one rule for a record this browser keeps on this device and
 * nowhere else (the contacts, the shared lists), so every such record reads,
 * changes and listens the same way:
 *
 * - **Changes start from storage.** `change` reads the stored value again
 *   before applying the step, never the copy a page last showed, so a copy
 *   that went stale while nothing listened (another tab changed the record)
 *   cannot overwrite that tab's change or decide a check on old data.
 * - **The first listener after none reads again.** While no page listened,
 *   another tab's change went unheard, so the shown copy is dropped.
 * - **A refused write is stated.** When the browser will not store the
 *   record, this visit keeps it as the only copy and `stored()` says so; a
 *   page must tell the reader, who loses it on leaving unless they save a
 *   file. Every later change tries to store it again.
 * - **A record that cannot be read is never written over.** Stored text that
 *   is not this record reads as `unreadable`, never as an empty one: a change
 *   does nothing and answers false, and only `startNew`, at the reader's own
 *   request, replaces it. A row this build cannot use is kept as stored
 *   (`aside`) and written back with every change.
 */
/** Stored text read back: the usable rows, and the rest as stored. */
export interface ParsedRecord<T> {
  value: T;
  aside: readonly unknown[];
}

export interface DeviceRecord<T> extends ParsedRecord<T> {
  /** `unreadable`: something is stored that is not this record; `value` is
   *  then empty and says nothing about what is stored. */
  state: 'ok' | 'unreadable';
}

/** Stored text as a list of rows; null when it is not one. */
export function storedRows(raw: string): unknown[] | null {
  try {
    const rows: unknown = JSON.parse(raw);
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

export interface DeviceStore<T> {
  /** The value this tab shows (empty while the record is unreadable). */
  read(): T;
  /** The value with what else is known of the record. */
  record(): DeviceRecord<T>;
  /** Whether the stored record, read again now, can be read and changed. */
  readable(): boolean;
  /** Apply a step to the value as it stands now (read again from storage)
   *  and store what it returns. A step returning `null` changes nothing,
   *  and neither does any step on an unreadable record.
   *  True when the value was changed. */
  change(step: (now: T) => T | null): boolean;
  /** Replace a record that cannot be read with an empty one. Does nothing
   *  when the stored record reads again by now. */
  startNew(): void;
  /** Whether the browser is keeping the value (false: this visit only). */
  stored(): boolean;
  /** For `useSyncExternalStore(store.subscribe, store.read, ...)`. */
  subscribe(listener: () => void): () => void;
  /** Test hook: forget the cached state. */
  reset(): void;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function deviceStore<T>({ key, parse, serialize, empty }: { key: string; parse: (raw: string) => ParsedRecord<T> | null; serialize: (value: T, aside: readonly unknown[]) => string; empty: T }): DeviceStore<T> {
  const listeners = new Set<() => void>();
  let snapshot: DeviceRecord<T> | null = null;
  /** The value as this visit holds it when the browser refused the last
   *  write: then it is the only copy. */
  let visitOnly: DeviceRecord<T> | null = null;

  const load = (): DeviceRecord<T> => {
    let raw: string | null;
    try {
      raw = storage()?.getItem(key) ?? null;
    } catch {
      // The browser refuses its storage: this visit starts empty, and what it
      // holds stays with it (`write` is refused the same way).
      raw = null;
    }
    if (raw === null) return { state: 'ok', value: empty, aside: [] };
    const parsed = parse(raw);
    return parsed === null ? { state: 'unreadable', value: empty, aside: [] } : { state: 'ok', ...parsed };
  };
  const current = (): DeviceRecord<T> => visitOnly ?? load();
  const emit = () => listeners.forEach((l) => l());

  const write = (value: T, aside: readonly unknown[]): void => {
    const next: DeviceRecord<T> = { state: 'ok', value, aside };
    try {
      const s = storage();
      if (s === null) throw new Error('no storage');
      // A storage that refuses reading may hold a record: never write over it.
      s.getItem(key);
      s.setItem(key, serialize(value, aside));
      visitOnly = null;
    } catch {
      visitOnly = next;
    }
    snapshot = next;
    emit();
  };

  const onStorage = (e: StorageEvent): void => {
    if (e.key !== null && e.key !== key) return;
    if (visitOnly !== null) return;
    snapshot = null;
    emit();
  };

  const record = (): DeviceRecord<T> => {
    if (snapshot === null) snapshot = current();
    return snapshot;
  };

  const subscribe = (l: () => void): (() => void) => {
    if (listeners.size === 0) {
      if (visitOnly === null) snapshot = null;
      if (typeof window?.addEventListener === 'function') window.addEventListener('storage', onStorage);
    }
    listeners.add(l);
    return () => {
      listeners.delete(l);
      if (listeners.size === 0 && typeof window?.removeEventListener === 'function') window.removeEventListener('storage', onStorage);
    };
  };

  return {
    read: () => record().value,
    record,
    readable: () => current().state === 'ok',
    change(step) {
      const now = current();
      if (now.state === 'unreadable') {
        // The page may still show the record as it read before.
        snapshot = now;
        emit();
        return false;
      }
      const next = step(now.value);
      if (next === null) return false;
      write(next, now.aside);
      return true;
    },
    startNew() {
      if (current().state === 'unreadable') write(empty, []);
      else {
        snapshot = null;
        emit();
      }
    },
    stored: () => visitOnly === null,
    subscribe,
    reset() {
      snapshot = null;
      visitOnly = null;
    },
  };
}

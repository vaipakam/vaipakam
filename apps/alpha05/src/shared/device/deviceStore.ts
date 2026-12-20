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
 */
export interface DeviceStore<T> {
  /** The value this tab shows. */
  read(): T;
  /** Apply a step to the value as it stands now (read again from storage)
   *  and store what it returns. A step returning `null` changes nothing.
   *  True when the value was changed. */
  change(step: (now: T) => T | null): boolean;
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

export function deviceStore<T>({ key, parse, serialize, empty }: { key: string; parse: (raw: string | null) => T; serialize: (value: T) => string; empty: T }): DeviceStore<T> {
  const listeners = new Set<() => void>();
  let snapshot: T | null = null;
  /** The value as this visit holds it when the browser refused the last
   *  write: then it is the only copy. */
  let visitOnly: T | null = null;

  const load = (): T => {
    try {
      return parse(storage()?.getItem(key) ?? null);
    } catch {
      return empty;
    }
  };
  const current = (): T => visitOnly ?? load();
  const emit = () => listeners.forEach((l) => l());

  const write = (next: T): void => {
    try {
      const s = storage();
      if (s === null) throw new Error('no storage');
      s.setItem(key, serialize(next));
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

  const read = (): T => {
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
    read,
    change(step) {
      const next = step(current());
      if (next === null) return false;
      write(next);
      return true;
    },
    stored: () => visitOnly === null,
    subscribe,
    reset() {
      snapshot = null;
      visitOnly = null;
    },
  };
}

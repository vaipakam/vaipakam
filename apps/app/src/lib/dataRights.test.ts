/**
 * Data-rights coverage (#1960).
 *
 * The failure this file exists to prevent is not a crash — it is an
 * export that comes back empty and an erasure that removes nothing,
 * both reporting success. That is what a verbatim port of the retired
 * `apps/defi` helper would have done here, because it matched the
 * `vaipakam` namespace and this app writes almost everything under
 * `app.`. A data-rights page that lies is worse than no page, so the
 * prefix list is pinned against the keys the app really uses.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  incompleteExportNote,
  isAppStorageKey,
  collectMyData,
  eraseMyData,
  inspectErasableData,
  isErasableStorageKey,
  ERASURE_REPORT_KEY,
  liveLastErrorEntry,
  STORAGE_PREFIXES,
  PREFERENCE_COOKIES,
  THIRD_PARTY_STORAGE_MARKERS,
  ERASABLE_INDEXED_DB_STORES,
  ERASURE_REGISTRY,
  eraseIndexedDbData,
  INDEXED_DB_TIMEOUT_MS,
  eraseMyDataFully,
  DISCONNECT_TIMEOUT_MS,
  erasedItemCount,
  isDisconnectSentinelKey,
  inspectIndexedDbData,
  undoLanguageWrite,
  readStoredLanguage,
  eraseConnectorStorageQuietly,
  disconnectEvery,
  createConnectionGeneration,
  type FullEraseResult,
} from './dataRights';

/**
 * Every storage key literal the app writes, as of #1960.
 *
 * Parameterised keys are listed in their concrete form — the prefix is
 * what the scan matches, so a representative instance proves coverage.
 */
const KNOWN_KEYS: readonly string[] = [
  // localStorage
  'app.mode',
  'vaipakam.settingsShown.v1.',
  'app.theme',
  'app.powerSurfaceNoteDismissed',
  'app.deskHowItWorksSeen',
  'app.notif.lastseen.84532.0xabc',
  'app.alerts.84532.0xabc',
  'app.loanSaleOffer.84532.7',
  'app.offsetOffer.84532.7',
  'app.refinanceOffer.84532.7',
  'app.recoverPending.84532.7',
  'vaipakam-receipt-sync-ping-v1',
  'vaipakam:language',
  // sessionStorage
  'vaipakam.app.lastError',
  'app.chunkReloaded',
  // #2035 — a finished erasure's report, kept only while a wallet that
  // reloads the page is closing, and removed as it is read back.
  'app.dataRights.erasureReport',
];

/**
 * Keys written by a DEPENDENCY on the app's behalf (#1862).
 *
 * The app never writes these; the connectors configured in
 * `chain/wagmi.ts` do. That is what makes them invisible to the
 * `STORAGE_WRITERS` guard below, which scans `src/` for `setItem` — the
 * write happens in `node_modules`, so no amount of hardening that guard
 * reaches them.
 */
const CONNECTOR_KEYS: readonly string[] = [
  'wagmi.store',
  'wagmi.recentConnectorId',
  'wc@2:core:0.3//keychain',
  // Round 3 P1: lower case, and an exact match on the recorded `CBWSDK`
  // marker skipped it entirely.
  'cbwsdk.store',
  'wc@2:client:0.3//session',
  '-CBWSDK:walletUsername',
  '-walletlink:https://www.walletlink.org:session:id',
];

describe('erasure reaches connector storage (#1862)', () => {
  it('erases every connector key', () => {
    // Before this, "Delete my data" reported success and a reload could
    // reconnect the same wallet — wallet-linked state surviving a
    // right-to-erasure control.
    for (const key of CONNECTOR_KEYS) {
      expect(isErasableStorageKey(key), key).toBe(true);
    }
  });

  it('does NOT put connector keys in the export', () => {
    // The two rights want different sets. A portability file the user
    // downloads and may forward should not carry WalletConnect session
    // material; leaving it on the device would defeat the erasure. So the
    // export predicate stays narrow and the erasure one is wider.
    for (const key of CONNECTOR_KEYS) {
      expect(isAppStorageKey(key), key).toBe(false);
    }
  });

  it('still erases everything the app itself writes', () => {
    for (const key of KNOWN_KEYS) {
      // The one exception, asserted on its own below: the erasure's kept
      // report belongs to the erasure, which removes it itself.
      if (key === ERASURE_REPORT_KEY) continue;
      expect(isErasableStorageKey(key), key).toBe(true);
    }
  });

  it("leaves the erasure's own kept report to its owner (#2035)", () => {
    // Under `app.`, so the export shows it; outside the erasure set, so a
    // clean erasure never reports it as an item left behind.
    expect(isAppStorageKey(ERASURE_REPORT_KEY)).toBe(true);
    expect(isErasableStorageKey(ERASURE_REPORT_KEY)).toBe(false);
  });

  it('leaves an unrelated key alone', () => {
    // The wider net is bounded: it matches the recorded markers, not
    // anything that merely looks foreign.
    expect(isErasableStorageKey('some-other-dapp-preference')).toBe(false);
    expect(isErasableStorageKey('')).toBe(false);
    expect(isErasableStorageKey(null)).toBe(false);
  });

  it('the ERASURE actually removes them, and the EXPORT actually omits them', () => {
    // The four cases above test the predicates in isolation, which is not
    // the same as testing the wiring — and initially they did not catch it:
    // swapping which predicate `clearStorage` and `collect` use left all of
    // them green. This one drives the real entry points against a stub
    // storage, so the two predicates cannot be transposed silently.
    const store = new Map<string, string>([
      ['app.mode', 'lend'],
      ['vaipakam-receipt-sync-ping-v1', '1'],
      ['wagmi.store', '{"state":{"connections":{}}}'],
      ['wc@2:client:0.3//session', '[]'],
      ['cbwsdk.store', '{"keys":{}}'],
      ['-walletlink:https://www.walletlink.org:session:id', 'abc'],
      ['some-other-dapp-preference', 'keep me'],
    ]);
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    const priorWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
    try {
      const exported = collectMyData();
      const exportedKeys = Object.keys(exported.localStorage);
      // The export carries the app's own keys and no connector material.
      expect(exportedKeys).toContain('app.mode');
      expect(exportedKeys.some((k) => k.includes('wagmi.'))).toBe(false);
      expect(exportedKeys.some((k) => k.includes('walletlink'))).toBe(false);

      eraseMyData();
      // The erasure removed the connector keys...
      expect(store.has('wagmi.store')).toBe(false);
      expect(store.has('wc@2:client:0.3//session')).toBe(false);
      expect(store.has('cbwsdk.store')).toBe(false);
      expect(store.has('-walletlink:https://www.walletlink.org:session:id')).toBe(false);
      // ...and the app's own...
      expect(store.has('app.mode')).toBe(false);
      // ...and left the unrelated one where it was.
      expect(store.get('some-other-dapp-preference')).toBe('keep me');
    } finally {
      (globalThis as Record<string, unknown>).window = priorWindow;
    }
  });

  it('COUNTS a surviving connector key, so a false success is impossible', () => {
    // Round 1 P1. The post-erasure `remaining` figure came from the export
    // inventory, which cannot see connector keys — so one that refused
    // removal, or that a live connector wrote straight back, left the page
    // reporting a clean success over storage still sitting there. A
    // verification that cannot see what the erasure targets is not one.
    const store = new Map<string, string>([['wagmi.store', '{}']]);
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: () => {
        /* a connector that refuses removal, or rewrites immediately */
      },
      clear: () => store.clear(),
    };
    const priorWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
    try {
      // Two stores share one fake, so the surviving key is counted twice —
      // what matters is that it is NOT zero.
      expect(inspectErasableData().count).toBeGreaterThan(0);
      // The export inventory still cannot see it, which is why the two
      // inventories have to be different functions.
      expect(Object.keys(collectMyData().localStorage)).toHaveLength(0);
    } finally {
      (globalThis as Record<string, unknown>).window = priorWindow;
    }
  });

  it('records how each marker was established', () => {
    // Four markers, and the module comment states the evidence for each
    // because three could not be confirmed from the code that composes
    // them. If a marker is added without that reasoning, this count
    // changes and the comment must be revisited.
    expect(THIRD_PARTY_STORAGE_MARKERS).toHaveLength(4);
    expect(THIRD_PARTY_STORAGE_MARKERS).toContain('wagmi.');
  });
});

describe('isAppStorageKey', () => {
  it('matches every key the app is known to write', () => {
    for (const key of KNOWN_KEYS) {
      expect(isAppStorageKey(key), key).toBe(true);
    }
  });

  it('matches the separators the retired helper missed', () => {
    // The ported rule accepted `vaipakam`, `vaipakam.` and `vaipakam:`
    // only. Both of these are real keys in this app and neither would
    // have been exported or erased.
    expect(isAppStorageKey('app.mode')).toBe(true);
    expect(isAppStorageKey('vaipakam-receipt-sync-ping-v1')).toBe(true);
  });

  it('leaves other origins’ and other tools’ keys alone', () => {
    // An erasure that reaches beyond what this app wrote is its own
    // kind of defect — a wallet connector's session is not ours to
    // delete, and doing so would disconnect the user as a side effect
    // of exercising a data right.
    for (const key of [
      'wagmi.store',
      'wc@2:client:0.3//session',
      'appearance',
      '',
      null,
      undefined,
    ]) {
      expect(isAppStorageKey(key), String(key)).toBe(false);
    }
  });

  it('does not match a prefix used as a bare word', () => {
    // `app` and `vaipakam` alone are not ours: the prefixes carry
    // their separator precisely so an unrelated key named `apparel` or
    // `vaipakamish` cannot be swept up.
    expect(isAppStorageKey('apparel')).toBe(false);
    expect(isAppStorageKey('vaipakamish')).toBe(false);
  });
});

describe('storage-prefix coverage', () => {
  /**
   * Every source file that WRITES browser storage, with the key
   * prefixes it writes under.
   *
   * A file allowlist rather than a literal scan, and that is the whole
   * point. The first version of this guard grepped for `NAME_KEY = '…'`
   * declarations, and `app.alerts` — a live key — evaded it, because
   * `alerts.ts` builds its key in a lowercase arrow function returning
   * a template literal. The hand-list below caught that one; the
   * automated half did not, which is the exact failure this guard is
   * supposed to make impossible.
   *
   * Written this way, a NEW file that touches storage fails the test
   * until somebody registers it and its prefixes. That converts a
   * silent miss into a loud one, and it cannot be evaded by how the key
   * happens to be spelled.
   */
  const STORAGE_WRITERS: Readonly<Record<string, readonly string[]>> = {
    'src/app/ModeContext.tsx': ['app.mode'],
    'src/app/ThemeContext.tsx': ['app.theme'],
    'src/chain/receiptSync.ts': ['vaipakam-receipt-sync-ping-v1'],
    'src/components/PowerSurfaceNote.tsx': ['app.powerSurfaceNoteDismissed'],
    // Naive-user redesign — the Rate Desk's "How this page works" guide
    // remembers it was collapsed, so later visits open it closed.
    'src/pages/Desk.tsx': ['app.deskHowItWorksSeen'],
    'src/data/alerts.ts': ['app.alerts.'],
    'src/contracts/settingsVersion.ts': ['vaipakam.settingsShown.v1.'],
    // #3836 — the request a wallet has not answered yet, until it is.
    'src/data/alertRequest.ts': ['vaipakam.alerts.pendingRequest.'],
    'src/lib/notifSeen.ts': ['app.notif.lastseen.'],
    'src/components/LinkChannelPrompt.tsx': ['app.notif.linkPrompt.'],
    'src/contracts/useTosNotice.ts': ['app.tosNotice.later.'],
    'src/lib/pendingMarker.ts': [
      'app.loanSaleOffer.',
      'app.offsetOffer.',
      'app.refinanceOffer.',
      'app.recoverPending.',
    ],
    'src/main.tsx': ['app.chunkReloaded'],
    // #2035 — through a guarded accessor the scan's pattern does not see,
    // registered anyway so the record is complete.
    'src/lib/erasureRun.ts': ['app.dataRights.erasureReport'],
    // The data-rights page itself reads and clears; it writes nothing.
    'src/lib/dataRights.ts': [],
    // Signal only — no storage of its own.
    'src/lib/eraseEpoch.ts': [],
    // Cleared by the erase flow (its module-level slot as well as the
    // sessionStorage copy), never written by it.
    'src/diagnostics/lastError.ts': ['vaipakam.app.lastError'],
    // Written OUTSIDE this app, by the shared i18n package's detector,
    // so it never appears in the src/ scan below. Registered anyway —
    // the export and the erasure both have to reach it, and the
    // cross-check found it missing the moment this registry existed,
    // which is the argument for having one.
    '(packages/i18n — language detector)': ['vaipakam:language'],
  };

  it('every file that writes storage is registered, and its keys are covered', () => {
    const out = execFileSync(
      'grep',
      [
        '-rlE',
        String.raw`(localStorage|sessionStorage)\.setItem\(`,
        'src',
        '--include=*.ts',
        '--include=*.tsx',
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    );
    const writers = out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((f) => !f.includes('.test.'));

    // External writers are registered with a parenthesised label rather
    // than a path, so they cannot accidentally satisfy the scan below.
    const unregistered = writers.filter((f) => !(f in STORAGE_WRITERS));
    expect(
      unregistered,
      `files writing browser storage without a data-rights registration: ${unregistered.join(', ')}. ` +
        'Add the file and its key prefixes to STORAGE_WRITERS, and make sure the ' +
        'prefixes fall inside STORAGE_PREFIXES so an erasure actually reaches them.',
    ).toEqual([]);

    // ...and every registered prefix must be one the scan reaches.
    // Registering a key the erasure cannot see would be a hand-list
    // that agrees with itself and not with the code.
    for (const [file, prefixes] of Object.entries(STORAGE_WRITERS)) {
      for (const prefix of prefixes) {
        expect(isAppStorageKey(prefix), `${file} → ${prefix}`).toBe(true);
      }
    }
  });

  it('covers every LITERAL key handed to setItem', () => {
    // Review round 1 P2 closed the "new file" hole; this closes the
    // other half. A registered file can still gain a new key, and the
    // registry check passes because the FILE is already listed. So
    // every literal first-argument to setItem is checked directly:
    // `localStorage.setItem('preferences', v)` fails here even in a
    // file that is otherwise registered.
    //
    // Runtime-built keys stay out of static reach — that is what the
    // file registry is for, and the two together are why neither hole
    // is open on its own.
    // grep exits 1 when nothing matches, which `execFileSync` raises —
    // and "no literal keys anywhere" is a legitimate state, not a
    // failure. Every key being built at runtime would look exactly like
    // this, and it must not read as a broken test.
    let out = '';
    try {
      out = execFileSync(
        'grep',
        [
          '-rhoE',
          String.raw`(localStorage|sessionStorage)\.setItem\(\s*['"][^'"]+['"]`,
          'src',
          '--include=*.ts',
          '--include=*.tsx',
          // Tests included would match the illustrative call in this
          // very comment — the check reporting its own example as a
          // defect, which it did on first run.
          '--exclude=*.test.ts',
          '--exclude=*.test.tsx',
        ],
        { cwd: process.cwd(), encoding: 'utf8' },
      );
    } catch {
      out = '';
    }
    const literals = [...out.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
    const uncovered = literals.filter((literal) => !isAppStorageKey(literal));
    expect(
      uncovered,
      `literal storage keys the data-rights scan cannot reach: ${uncovered.join(', ')}`,
    ).toEqual([]);
  });

  it('registers a writer for every known key', () => {
    // The two halves check each other: KNOWN_KEYS is what the export
    // must contain, STORAGE_WRITERS is where each comes from. A key in
    // one and not the other means one of them is stale.
    const registered = Object.values(STORAGE_WRITERS).flat();
    for (const key of KNOWN_KEYS) {
      expect(
        registered.some((prefix) => key.startsWith(prefix)),
        `${key} has no registered writer`,
      ).toBe(true);
    }
  });

  it('names the preference cookies the app shares with the marketing site', () => {
    expect(PREFERENCE_COOKIES).toContain('vaipakam_lang');
    expect(PREFERENCE_COOKIES).toContain('vaipakam_theme');
  });

  it('keeps the prefix list non-empty and separator-terminated', () => {
    // A prefix without its separator would match far more than this
    // app owns — the erasure equivalent of a wildcard.
    expect(STORAGE_PREFIXES.length).toBeGreaterThan(0);
    for (const prefix of STORAGE_PREFIXES) {
      expect(/[.:\-]$/.test(prefix), prefix).toBe(true);
    }
  });
});

describe('erase epoch', () => {
  // Review round 2 P2 found the same defect in two components: state
  // read from storage once and kept, so an erasure changed nothing on
  // screen. The epoch is the shared signal that lets each re-read
  // through the path it already has, rather than a third bespoke fix.
  it('increments so mounted readers can re-read', async () => {
    const { __resetEraseEpoch, bumpEraseEpoch, getEraseEpoch, subscribeEraseEpoch } =
      await import('./eraseEpoch');
    __resetEraseEpoch();
    expect(getEraseEpoch()).toBe(0);

    let notified = 0;
    const unsubscribe = subscribeEraseEpoch(() => {
      notified += 1;
    });
    bumpEraseEpoch();
    expect(getEraseEpoch()).toBe(1);
    expect(notified).toBe(1);

    // A reader that has unmounted must not be notified — a stale
    // listener firing setState after unmount is how this kind of store
    // becomes a warning generator.
    unsubscribe();
    bumpEraseEpoch();
    expect(getEraseEpoch()).toBe(2);
    expect(notified).toBe(1);
    __resetEraseEpoch();
  });
});

describe('decodeStored (via the export payload shape)', () => {
  // Review round 3 P2. A pending marker holds an on-chain identifier as
  // a bare decimal string, and `JSON.parse` rounds anything past
  // MAX_SAFE_INTEGER — so an export could contain a DIFFERENT id than
  // the one stored. A portability file that is quietly wrong is worse
  // than one that is harder to read.
  it('proves the hazard this guards against is real', () => {
    const exact = '9007199254740993';
    expect(String(JSON.parse(exact) as number)).not.toBe(exact);
    expect(JSON.parse(exact)).toBe(9007199254740992);
  });

  it('keeps structured values parseable and scalars exact', async () => {
    // The rule the decoder applies: parse only what starts with `{` or
    // `[`. Pinned as a predicate here because the decoder itself is
    // module-private and exercised through storage, which this
    // node-environment suite has no DOM for.
    const structured = (raw: string) => {
      const t = raw.trimStart();
      return t.startsWith('{') || t.startsWith('[');
    };
    expect(structured('{"a":1}')).toBe(true);
    expect(structured('[1,2]')).toBe(true);
    expect(structured('9007199254740993')).toBe(false);
    expect(structured('light')).toBe(false);
    expect(structured('"quoted"')).toBe(false);
    expect(structured('true')).toBe(false);
  });
});

describe('liveLastErrorEntry', () => {
  // Review round 5 P2. `recordLastError` writes its module slot FIRST
  // and the `sessionStorage.setItem` after it can fail — a larger
  // replacement over quota is enough — so the slot can hold a NEWER
  // record than the key. The old presence check exported the stale one
  // and suppressed exactly the record the Diagnostics drawer was
  // displaying.
  const record = { message: 'boom', path: '/lend', at: 1_700_000_000_000 };

  it('fills the key when storage holds nothing', () => {
    expect(liveLastErrorEntry(undefined, record)).toEqual({
      key: 'vaipakam.app.lastError',
      value: record,
    });
  });

  it('exports BOTH when the live record differs from the stored one', () => {
    const stale = { message: 'earlier crash', path: '/borrow', at: 1 };
    // The stored copy stays under its real key (the caller already has
    // it there); the live one arrives under a parenthesised label so
    // the export never claims sessionStorage contains something it
    // does not.
    expect(liveLastErrorEntry(stale, record)).toEqual({
      key: 'vaipakam.app.lastError (live)',
      value: record,
    });
  });

  it('adds nothing when they agree — a normal browser sees no duplicate', () => {
    // The stored value reaches the caller through JSON.parse of what
    // recordLastError stringified, so agreement is content equality of
    // that round-trip, not object identity.
    expect(liveLastErrorEntry(JSON.parse(JSON.stringify(record)), record)).toBeNull();
  });

  it('adds nothing when no record is held in memory', () => {
    expect(liveLastErrorEntry(undefined, null)).toBeNull();
    const stored = { message: 'stored only', path: '/', at: 2 };
    expect(liveLastErrorEntry(stored, null)).toBeNull();
  });

  it('treats an unparseable stored copy as different', () => {
    // `decodeStored` falls back to raw text when the value does not
    // parse — a corrupt slot and a live record are then genuinely two
    // different holdings, and both belong in the export.
    expect(liveLastErrorEntry('{not json', record)).toEqual({
      key: 'vaipakam.app.lastError (live)',
      value: record,
    });
  });
});

describe('incompleteExportNote', () => {
  // Review round 7 P2. A partial export separated from the page's
  // on-screen refusal warning read as a complete one — the file must
  // carry the warning itself, naming exactly the stores it is missing.
  it('names the missing store and says the data is absent', () => {
    const note = incompleteExportNote(['localStorage']);
    expect(note).toContain('INCOMPLETE');
    expect(note).toContain('localStorage');
    expect(note).toContain('NOT in this file');
  });

  it('lists every refused store when there is more than one', () => {
    const note = incompleteExportNote(['sessionStorage', 'cookies']);
    expect(note).toContain('sessionStorage and cookies');
  });
});

describe('cookie value decoding', () => {
  // Review round 4 P2. A cookie's NAME is what deletion needs, and it
  // stays legible even when the value is malformed — so one bad value
  // must not cost the user the erasure of every preference cookie.
  it('falls back to raw text rather than losing the cookie', () => {
    // The hazard: this throws, and it used to do so inside the loop
    // that collects names for deletion.
    expect(() => decodeURIComponent('%')).toThrow();

    // The rule now applied — decode per cookie, keep the raw value on
    // failure — so the name survives to be expired either way.
    const decodeOrRaw = (raw: string) => {
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    };
    expect(decodeOrRaw('%')).toBe('%');
    expect(decodeOrRaw('en')).toBe('en');
    expect(decodeOrRaw('zh%2DHans')).toBe('zh-Hans');
  });
});

describe('IndexedDB erasure (#1862 Part 2)', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  afterEach(() => {
    (globalThis as Record<string, unknown>).indexedDB = realIdb;
  });

  type DbShape = { stores: string[]; failTx?: boolean } | 'missing' | 'throw';

  /** A fake `indexedDB.open` whose per-database shape the test chooses. */
  function stubIndexedDb(shape: (name: string) => DbShape): {
    opened: string[];
    cleared: string[];
    deleted: string[];
    txOpened: string[];
  } {
    const opened: string[] = [];
    const cleared: string[] = [];
    const deleted: string[] = [];
    const txOpened: string[] = [];
    (globalThis as Record<string, unknown>).indexedDB = {
      deleteDatabase(name: string) {
        deleted.push(name);
        return {};
      },
      open(name: string) {
        opened.push(name);
        const s = shape(name);
        if (s === 'throw') throw new Error('site data blocked');
        const req: Record<string, unknown> = { result: undefined };
        queueMicrotask(() => {
          if (s === 'missing') {
            // A brand-new database: the browser fires upgradeneeded first.
            (req.onupgradeneeded as (() => void) | undefined)?.();
          }
          const stores = s === 'missing' ? [] : s.stores;
          req.result = {
            objectStoreNames: { contains: (n: string) => stores.includes(n) },
            close: () => {},
            transaction: (store: string) => {
              txOpened.push(`${name}/${store}`);
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  count: () => ({ result: 3 }),
                  clear: () => {
                    if (s !== 'missing' && s.failTx) return;
                    cleared.push(`${name}/${store}`);
                  },
                }),
              };
              queueMicrotask(() => {
                const done =
                  s !== 'missing' && s.failTx ? tx.onerror : tx.oncomplete;
                (done as (() => void) | undefined)?.();
              });
              return tx;
            },
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
    return { opened, cleared, deleted, txOpened };
  }

  it('names both stores, and both come from the registry', () => {
    // Wrong names are a silent no-op that still reports success, since an
    // absent store is treated as already-clean. Both pairs are quoted from
    // the installed packages in the registry's own comment.
    expect(ERASABLE_INDEXED_DB_STORES).toEqual([
      { database: 'WALLET_CONNECT_V2_INDEXED_DB', store: 'keyvaluestorage' },
      { database: 'cbwsdk', store: 'keys' },
    ]);
    expect(ERASURE_REGISTRY).toHaveLength(2);
    for (const target of ERASURE_REGISTRY) {
      expect(target.evidence.length).toBeGreaterThan(20);
      expect(target.writtenBy.length).toBeGreaterThan(0);
    }
  });

  it('EMPTIES the stores rather than deleting the databases', async () => {
    // Round 1 P1: a database deletion blocks on every open connection,
    // including this tab's own, which neither wallet library closes. So the
    // deletion could never succeed and the page advised closing other tabs.
    // Clearing runs as an ordinary transaction and is not blockable that way.
    const spy = stubIndexedDb(() => ({
      stores: ['keyvaluestorage', 'keys'],
    }));
    const result = await eraseIndexedDbData();
    expect(spy.cleared).toEqual([
      'WALLET_CONNECT_V2_INDEXED_DB/keyvaluestorage',
      'cbwsdk/keys',
    ]);
    expect(result).toEqual({ cleared: 2, records: 6, refused: [], unavailable: false });
  });

  it('treats a database that does not exist as already clean, and leaves none behind', async () => {
    // `open` CREATES a missing database, so an erasure that opened blindly
    // would invent empty databases while claiming to remove things.
    const spy = stubIndexedDb(() => 'missing');
    const result = await eraseIndexedDbData();
    expect(result.cleared).toBe(2);
    expect(result.refused).toEqual([]);
    expect(spy.deleted).toEqual(['WALLET_CONNECT_V2_INDEXED_DB', 'cbwsdk']);
  });

  it('treats a database without the expected store as already clean, WITHOUT opening a transaction', async () => {
    // The `objectStoreNames.contains` guard is the whole behaviour here, and
    // the outcome alone cannot see it: a stub that happily opens a
    // transaction on a store that does not exist reports success either way.
    // The real API throws NotFoundError, so what must be asserted is that no
    // transaction is attempted at all. (Removing the guard survived a
    // mutation run of the first version of this test.)
    const spy = stubIndexedDb(() => ({ stores: ['something-else'] }));
    const result = await eraseIndexedDbData();
    expect(result.cleared).toBe(2);
    expect(spy.txOpened).toEqual([]);
  });

  it('names a store whose transaction fails, rather than counting it cleared', async () => {
    stubIndexedDb((n) =>
      n === 'cbwsdk'
        ? { stores: ['keys'] }
        : { stores: ['keyvaluestorage'], failTx: true },
    );
    const result = await eraseIndexedDbData();
    expect(result.cleared).toBe(1);
    expect(result.refused).toEqual([
      'WALLET_CONNECT_V2_INDEXED_DB/keyvaluestorage',
    ]);
  });

  it('times out an open that never answers, and calls it refused', async () => {
    vi.useFakeTimers();
    try {
      (globalThis as Record<string, unknown>).indexedDB = {
        open: () => ({}),
        deleteDatabase: () => ({}),
      };
      const pending = eraseIndexedDbData();
      await vi.advanceTimersByTimeAsync(INDEXED_DB_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.cleared).toBe(0);
      expect(result.refused).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when the browser has no IndexedDB at all', async () => {
    delete (globalThis as Record<string, unknown>).indexedDB;
    const result = await eraseIndexedDbData();
    expect(result).toEqual({ cleared: 0, records: 0, refused: [], unavailable: true });
  });

  it('survives an indexedDB accessor that throws', async () => {
    stubIndexedDb(() => 'throw');
    const result = await eraseIndexedDbData();
    expect(result.unavailable).toBe(false);
    expect(result.refused).toHaveLength(2);
  });
});

describe('eraseMyDataFully (#1862 Part 2)', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  const realWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => {
    (globalThis as Record<string, unknown>).indexedDB = realIdb;
    (globalThis as Record<string, unknown>).window = realWindow;
  });

  function fakeWindow(store: Map<string, string>) {
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
  }

  function stubIdb(verdict: 'success' | 'blocked') {
    (globalThis as Record<string, unknown>).indexedDB = {
      deleteDatabase: () => ({}),
      open() {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            close: () => {},
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({ count: () => ({ result: 2 }), clear: () => {} }),
              };
              queueMicrotask(() => {
                const done = verdict === 'success' ? tx.oncomplete : tx.onerror;
                (done as (() => void) | undefined)?.();
              });
              return tx;
            },
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
  }

  it('removes Web Storage AND the databases, and calls that complete', async () => {
    fakeWindow(new Map([['wagmi.store', '{}']]));
    stubIdb('success');
    const result = await eraseMyDataFully();
    expect(result.localStorage).toBeGreaterThan(0);
    expect(result.indexedDb.cleared).toBe(2);
    expect(result.complete).toBe(true);
  });

  it('runs a late teardown\'s database cleanup only once the last teardown is done (Codex #2670 r4)', async () => {
    // A straggler (WalletConnect) lands after the counted clear while the
    // reload-prone teardown (Coinbase) is still closing. The cleanup's fence
    // cannot tell that request connection from a newer one, so run then it
    // declined and the records the straggler wrote back stayed for good.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      fakeWindow(new Map());
      let clears = 0;
      (globalThis as Record<string, unknown>).indexedDB = {
        deleteDatabase: () => ({}),
        open() {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            req.result = {
              objectStoreNames: { contains: () => true },
              close: () => {},
              transaction: () => {
                const tx: Record<string, unknown> = {
                  objectStore: () => ({
                    count: () => ({ result: 1 }),
                    clear: () => {
                      clears += 1;
                    },
                  }),
                };
                queueMicrotask(() => (tx.oncomplete as () => void)?.());
                return tx;
              },
            };
            (req.onsuccess as (() => void) | undefined)?.();
          });
          return req;
        },
      };
      let land: (() => void) | undefined;
      let lastOpen = false;
      let closeLast: (() => void) | undefined;
      const pending = eraseMyDataFully({
        hasLiveSession: () => lastOpen,
        disconnect: () =>
          new Promise<boolean>((resolve) => {
            land = () => resolve(true);
          }),
        disconnectLast: () =>
          new Promise<boolean>((resolve) => {
            lastOpen = true;
            closeLast = () => {
              lastOpen = false;
              resolve(true);
            };
          }),
      });
      // The first teardown is given up on; the counted clear runs.
      await vi.advanceTimersByTimeAsync(DISCONNECT_TIMEOUT_MS + 1);
      const counted = clears;
      expect(counted).toBeGreaterThan(0);
      // The straggler lands while the last teardown is still closing.
      land?.();
      await vi.advanceTimersByTimeAsync(1);
      expect(clears).toBe(counted);
      // Once it is done, nothing of the request's is open: the cleanup runs.
      closeLast?.();
      await pending;
      await vi.advanceTimersByTimeAsync(1);
      expect(clears).toBeGreaterThan(counted);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is INCOMPLETE when a database refuses, however much storage it cleared', async () => {
    // The failure this exists to prevent: Web Storage gives up several keys,
    // the page adds them up and reports success, and the live WalletConnect
    // session is still in a database another tab is holding open.
    fakeWindow(new Map([['wagmi.store', '{}'], ['app.mode', 'basic']]));
    stubIdb('blocked');
    const result = await eraseMyDataFully();
    expect(result.total).toBeGreaterThan(0);
    expect(result.complete).toBe(false);
    expect(result.indexedDb.refused).toHaveLength(2);
  });

  it('disconnects BEFORE sweeping, so the teardown\'s own writes are caught', async () => {
    // Ordering is the mechanism here. wagmi rewrites its keys as it
    // disconnects, so a sweep that ran first would leave them behind.
    const store = new Map<string, string>();
    fakeWindow(store);
    stubIdb('success');
    const order: string[] = [];
    const result = await eraseMyDataFully({
      disconnect: async () => {
        order.push('disconnect');
        // What a connector writing on its way out looks like.
        store.set('wagmi.recentConnectorId', '"injected"');
        return true;
      },
    });
    expect(order).toEqual(['disconnect']);
    expect(store.has('wagmi.recentConnectorId')).toBe(false);
    expect(result.connector).toEqual({
      attempted: true,
      disconnected: true,
      reconnectPending: false,
    });
    expect(result.complete).toBe(true);
  });

  it('is INCOMPLETE when the teardown throws, and does not abort the erasure', async () => {
    // A wallet refusing to disconnect must not stop everything else being
    // removed — but the page must not call the result clean either, because
    // the app is still attached to it.
    fakeWindow(new Map([['app.mode', 'basic']]));
    stubIdb('success');
    const result = await eraseMyDataFully({
      disconnect: async () => {
        throw new Error('user rejected');
      },
    });
    expect(result.connector).toEqual({
      attempted: true,
      disconnected: false,
      reconnectPending: false,
    });
    expect(result.localStorage).toBeGreaterThan(0);
    expect(result.indexedDb.cleared).toBe(2);
    expect(result.complete).toBe(false);
  });

  it('with no teardown supplied, completeness turns only on the databases', async () => {
    fakeWindow(new Map());
    stubIdb('success');
    const result = await eraseMyDataFully();
    expect(result.connector).toEqual({
      attempted: false,
      disconnected: false,
      reconnectPending: false,
    });
    expect(result.complete).toBe(true);
  });

  it('is INCOMPLETE when the browser hides IndexedDB entirely', async () => {
    // Round 1 P2. Neither store was emptied nor observed absent, so a
    // browser that hid the API after a wallet wrote to it leaves that
    // material in place and unverifiable. Reporting success there is the
    // same false assurance as reporting it over a refusal.
    fakeWindow(new Map([['app.mode', 'basic']]));
    delete (globalThis as Record<string, unknown>).indexedDB;
    const result = await eraseMyDataFully();
    expect(result.indexedDb.unavailable).toBe(true);
    expect(result.localStorage).toBeGreaterThan(0);
    expect(result.complete).toBe(false);
  });

  it('bounds a disconnect that never settles, and still erases everything else', async () => {
    // Round 1 P2. Only a REJECTED promise reaches the catch; one that never
    // settles would hang the erasure forever, leaving the page on its
    // working label with nothing removed at all.
    vi.useFakeTimers();
    try {
      fakeWindow(new Map([['wagmi.store', '{}']]));
      stubIdb('success');
      const pending = eraseMyDataFully({
        disconnect: () => new Promise<boolean>(() => {}),
      });
      await vi.advanceTimersByTimeAsync(DISCONNECT_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.connector).toEqual({
        attempted: true,
        disconnected: false,
        reconnectPending: false,
      });
      // The point of the bound: the rest of the erasure still ran.
      expect(result.localStorage).toBeGreaterThan(0);
      expect(result.indexedDb.cleared).toBe(2);
      expect(result.complete).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts records cleared from the wallet stores, so an IndexedDB-only erase is not "nothing"', async () => {
    // Round 2 P2: `total` counts the synchronous sweep only. A browser whose
    // Web Storage was already empty but whose wallet session was not would
    // have been told there was nothing stored — right after deleting that
    // session.
    fakeWindow(new Map());
    stubIdb('success');
    const result = await eraseMyDataFully();
    expect(result.total).toBe(0);
    expect(result.indexedDb.records).toBeGreaterThan(0);
  });

  it('an empty browser erases nothing and is still complete', async () => {
    // `complete` is not `total > 0`. Nothing stored is a clean outcome, and
    // conflating the two is how "nothing was stored" became a failure
    // message in Part 1.
    fakeWindow(new Map());
    stubIdb('success');
    const result = await eraseMyDataFully();
    expect(result.total).toBe(0);
    expect(result.complete).toBe(true);
  });
});

describe('round 3 — the reported count, the sentinel, the wedged transaction', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  const realWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => {
    (globalThis as Record<string, unknown>).indexedDB = realIdb;
    (globalThis as Record<string, unknown>).window = realWindow;
  });

  function fakeWindow(store: Map<string, string>) {
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
  }

  it('counts the database records in the number it shows', () => {
    // Round 3 P2. The condition that decides WHETHER to claim a success
    // learned about `indexedDb.records` in round 2; the sentence that carries
    // the number did not, so an IndexedDB-only erasure said "Erased 0 stored
    // items" and every mixed one under-reported.
    const result = {
      total: 4,
      indexedDb: { cleared: 2, records: 7, refused: [], unavailable: false },
    } as unknown as FullEraseResult;
    expect(erasedItemCount(result)).toBe(11);
  });

  it('never shows a zero over an erasure that removed database records', () => {
    const result = {
      total: 0,
      indexedDb: { cleared: 2, records: 3, refused: [], unavailable: false },
    } as unknown as FullEraseResult;
    expect(erasedItemCount(result)).toBe(3);
  });

  it('recognises wagmi disconnect sentinels and nothing else under `wagmi.`', () => {
    expect(isDisconnectSentinelKey('wagmi.metaMask.disconnected')).toBe(true);
    expect(isDisconnectSentinelKey('wagmi.safe.disconnected')).toBe(true);
    // The keys that MUST still go: the store holding the connection map, and
    // the recent-connector hint.
    expect(isDisconnectSentinelKey('wagmi.store')).toBe(false);
    expect(isDisconnectSentinelKey('wagmi.recentConnectorId')).toBe(false);
    // Not a wagmi key at all, however it is spelled.
    expect(isDisconnectSentinelKey('app.disconnected')).toBe(false);
    expect(isDisconnectSentinelKey('wagmi.disconnected')).toBe(false);
    expect(isDisconnectSentinelKey(null)).toBe(false);
  });

  it('KEEPS the disconnect sentinel through the sweep, and removes the rest', () => {
    // Round 3 P1, and the sharpest failure in the round: the sweep runs after
    // the teardown, the teardown's last act is to write this flag, and a
    // `wagmi.` match deleted it — so the next mount found the wallet still
    // authorized and reconnected. The fix's own cleanup restored the exact
    // "delete my data, reload, still signed in" bug the fix is for.
    expect(isErasableStorageKey('wagmi.metaMask.disconnected')).toBe(false);
    expect(isErasableStorageKey('wagmi.safe.disconnected')).toBe(false);
    expect(isErasableStorageKey('wagmi.store')).toBe(true);
    expect(isErasableStorageKey('wagmi.recentConnectorId')).toBe(true);
  });

  it('leaves the sentinel behind across a full erase, and does not count it', async () => {
    // The predicate above is only half of it: the sweep and the post-erase
    // inspection both have to agree, or the page reports a leftover key it
    // deliberately kept.
    const store = new Map<string, string>();
    fakeWindow(store);
    (globalThis as Record<string, unknown>).indexedDB = undefined;
    delete (globalThis as Record<string, unknown>).indexedDB;
    const result = await eraseMyDataFully({
      disconnect: async () => {
        // What `injected({ shimDisconnect: true })` writes on the way out,
        // alongside the store rewrite.
        store.set('wagmi.store', '{}');
        store.set('wagmi.metaMask.disconnected', 'true');
        return true;
      },
    });
    expect(store.has('wagmi.metaMask.disconnected')).toBe(true);
    expect(store.has('wagmi.store')).toBe(false);
    expect(inspectErasableData().count).toBe(0);
    expect(result.connector.disconnected).toBe(true);
  });

  it('disconnects EVERY live connector, not just the current one', async () => {
    // Round 3 P1. `@wagmi/core`'s no-argument disconnect resolves its
    // connector from `state.current`, then promotes the next connection
    // rather than clearing the map — so a two-wallet tab dropped one,
    // resolved, and was reported signed out.
    const asked: string[] = [];
    const teardown = disconnectEvery(['metaMask', 'walletConnect'], async ({
      connector,
    }) => {
      asked.push(connector);
    });
    await teardown();
    expect(asked).toEqual(['metaMask', 'walletConnect']);
  });

  it('refuses to report a sign-out when handed no connectors at all', async () => {
    // Self-review after round 3, and it is round 2's defect through a new
    // door. That round established that a teardown resolving over nothing
    // must not read as a sign-out. The page decides to disconnect from
    // `isConnected` and takes the list from a separate hook, so a connection
    // dropped between render and click — another tab, a wallet locking —
    // would loop zero times and resolve. `eraseMyDataFully` turns the
    // rejection into `disconnected: false`, which is the honest answer.
    const teardown = disconnectEvery([], async () => {
      throw new Error('must not be called');
    });
    await expect(teardown()).rejects.toThrow(/no connectors/);
  });

  it('reports a failure when ANY connector refuses to let go', async () => {
    const teardown = disconnectEvery(['metaMask', 'walletConnect'], async ({
      connector,
    }) => {
      if (connector === 'walletConnect') throw new Error('user rejected');
    });
    await expect(teardown()).rejects.toThrow(/did not disconnect/);
  });

  it('keeps going after one connector refuses, instead of stranding the rest', async () => {
    // Round 5 P2. A bare `await` in the loop exits on the first rejection, so
    // a wallet that declines left every connector after it still connected
    // and never even asked — live clients, free to write their session back
    // into the storage the sweep is about to clear. "One wallet held on" and
    // "one wallet held on and the rest were never tried" are different states
    // to leave a user in, and only the first is what the report describes.
    const asked: string[] = [];
    const teardown = disconnectEvery(
      ['metaMask', 'walletConnect', 'coinbase'],
      async ({ connector }) => {
        asked.push(connector);
        if (connector === 'metaMask') throw new Error('user rejected');
      },
    );
    await expect(teardown()).rejects.toThrow(/1 of 3/);
    expect(asked).toEqual(['metaMask', 'walletConnect', 'coinbase']);
  });

  it('tears down a wedged transaction when the timeout fires', async () => {
    // Round 3 P2. The timeout exists FOR this case, and resolving as refused
    // while leaving the transaction running and the connection open makes it
    // worse: the next attempt queues behind the abandoned transaction, and
    // the leaked handle is what blocks the browser-level "delete site data"
    // the refusal message sends people to.
    vi.useFakeTimers();
    try {
      const aborted: string[] = [];
      const closed: string[] = [];
      (globalThis as Record<string, unknown>).indexedDB = {
        deleteDatabase: () => ({}),
        open(name: string) {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            req.result = {
              objectStoreNames: { contains: () => true },
              close: () => closed.push(name),
              // A transaction that never fires oncomplete, onerror or
              // onabort — the wedged store.
              transaction: () => ({
                objectStore: () => ({
                  count: () => ({ result: 1 }),
                  clear: () => {},
                }),
                abort: () => aborted.push(name),
              }),
            };
            (req.onsuccess as (() => void) | undefined)?.();
          });
          return req;
        },
      };
      const pending = eraseIndexedDbData();
      await vi.advanceTimersByTimeAsync(INDEXED_DB_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.refused).toHaveLength(2);
      expect(aborted).toEqual(['WALLET_CONNECT_V2_INDEXED_DB', 'cbwsdk']);
      expect(closed).toEqual(['WALLET_CONNECT_V2_INDEXED_DB', 'cbwsdk']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a connection whose open answered only after the timeout', async () => {
    // The other leak on the same path: `open` itself can outlast the wait,
    // and the connection it then hands over would live for the life of the
    // page with nobody left to close it.
    vi.useFakeTimers();
    try {
      const closed: string[] = [];
      let release: (() => void) | undefined;
      (globalThis as Record<string, unknown>).indexedDB = {
        deleteDatabase: () => ({}),
        open(name: string) {
          const req: Record<string, unknown> = {};
          release = () => {
            req.result = {
              objectStoreNames: { contains: () => true },
              close: () => closed.push(name),
              transaction: () => ({
                objectStore: () => ({
                  count: () => ({ result: 1 }),
                  clear: () => {},
                }),
                abort: () => {},
              }),
            };
            (req.onsuccess as (() => void) | undefined)?.();
          };
          return req;
        },
      };
      const pending = eraseIndexedDbData();
      await vi.advanceTimersByTimeAsync(INDEXED_DB_TIMEOUT_MS + 1);
      release?.();
      const result = await pending;
      expect(result.refused).toHaveLength(2);
      expect(closed.length).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the connectors are configured so a disconnect survives a reload', () => {
  // A SOURCE scan, and deliberately so. The two facts below live in
  // `chain/wagmi.ts` as connector options; neither is readable off the built
  // config object, and this vitest project has no browser environment to
  // mount a connector in. A grep is weak evidence of behaviour and strong
  // evidence of intent — which is what is at risk here, because both are
  // one-word settings whose absence is silent and whose effect is the exact
  // bug #1862 Part 2 exists to fix.

  function wagmiSource(): string {
    return execFileSync('cat', ['src/chain/wagmi.ts'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    });
  }

  it('opts the Safe connector into the disconnect shim', () => {
    // Round 3 P1. `@wagmi/connectors` defaults `shimDisconnect` to FALSE for
    // `safe()`, so without this its disconnect only drops wagmi's in-memory
    // connection: `isAuthorized` goes on answering yes while the page is
    // embedded in a Safe, and the next mount reconnects. A user who erased
    // their data was told they had been signed out and was not.
    const src = wagmiSource();
    const safeCall = src.slice(src.indexOf('safe({'));
    expect(safeCall).toContain('shimDisconnect: true');
  });

  it('does not turn the injected connector\'s shim off', () => {
    // `injected()` defaults `shimDisconnect` to TRUE, and the sentinel it
    // writes is the thing `isDisconnectSentinelKey` protects from the sweep.
    // Setting it to false here would leave that protection guarding a key
    // nothing writes any more, which is a silent regression rather than a
    // visible one.
    expect(wagmiSource()).not.toContain('shimDisconnect: false');
  });
});

describe('round 4 — the pre-confirm figure and the late teardown', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  const realWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => {
    (globalThis as Record<string, unknown>).indexedDB = realIdb;
    (globalThis as Record<string, unknown>).window = realWindow;
  });

  function fakeWindow(store: Map<string, string>) {
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
  }

  /** An `indexedDB` whose per-database shape the test chooses. */
  function stubIdb(
    shape: (name: string) => 'missing' | { stores: string[]; count?: number },
  ): { modes: string[]; deleted: string[] } {
    const modes: string[] = [];
    const deleted: string[] = [];
    (globalThis as Record<string, unknown>).indexedDB = {
      deleteDatabase(name: string) {
        deleted.push(name);
        return {};
      },
      open(name: string) {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          const s = shape(name);
          if (s === 'missing') {
            (req.onupgradeneeded as (() => void) | undefined)?.();
          }
          const stores = s === 'missing' ? [] : s.stores;
          req.result = {
            objectStoreNames: { contains: (n: string) => stores.includes(n) },
            close: () => {},
            transaction: (_store: string, mode: string) => {
              modes.push(mode);
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  count: () => ({
                    result: s === 'missing' ? 0 : (s.count ?? 2),
                  }),
                  clear: () => {},
                }),
                abort: () => {},
              };
              queueMicrotask(
                () => (tx.oncomplete as (() => void) | undefined)?.(),
              );
              return tx;
            },
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
    return { modes, deleted };
  }

  it('counts the database records WITHOUT modifying them', async () => {
    // Round 4 P2. The pre-confirm figure came from the synchronous sweep
    // only, so a browser holding a wallet session and one app key was offered
    // "1 item" and then erased four — round 2's "the page contradicts itself
    // across a single click", with the session in the gap.
    const spy = stubIdb(() => ({
      stores: ['keyvaluestorage', 'keys'],
      count: 3,
    }));
    const inventory = await inspectIndexedDbData();
    expect(inventory).toEqual({ records: 6, refused: false });
    // READONLY — an inventory that writes is not one.
    expect(spy.modes).toEqual(['readonly', 'readonly']);
  });

  it('does not invent the databases it is counting', async () => {
    // Same hazard as the erasure's: `open` with no version CREATES. An
    // inventory that left empty databases behind would be reporting on
    // something it had just made.
    const spy = stubIdb(() => 'missing');
    const inventory = await inspectIndexedDbData();
    expect(inventory).toEqual({ records: 0, refused: false });
    expect(spy.deleted).toEqual(['WALLET_CONNECT_V2_INDEXED_DB', 'cbwsdk']);
  });

  it('reports a browser with no IndexedDB as unreadable, not as empty', async () => {
    delete (globalThis as Record<string, unknown>).indexedDB;
    expect(await inspectIndexedDbData()).toEqual({ records: 0, refused: true });
  });

  it('reports a store that will not answer as unreadable', async () => {
    vi.useFakeTimers();
    try {
      (globalThis as Record<string, unknown>).indexedDB = {
        open: () => ({}),
        deleteDatabase: () => ({}),
      };
      const pending = inspectIndexedDbData();
      await vi.advanceTimersByTimeAsync(INDEXED_DB_TIMEOUT_MS + 1);
      expect(await pending).toEqual({ records: 0, refused: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-sweeps when a given-up-on teardown completes and writes anyway', async () => {
    // Round 4 P2. `withTimeout` abandons the WAIT, not the WORK: the wagmi
    // action keeps running and, on completion, rewrites `wagmi.store` through
    // zustand's `persist` — into storage this erasure swept seconds earlier.
    // The device would be left holding a key the page reported removed.
    vi.useFakeTimers();
    try {
      const store = new Map<string, string>([['app.mode', 'basic']]);
      fakeWindow(store);
      stubIdb(() => ({ stores: ['keyvaluestorage', 'keys'] }));
      let finishTeardown: (() => void) | undefined;
      const pending = eraseMyDataFully({
        disconnect: () =>
          new Promise<boolean>((resolve) => {
            finishTeardown = () => {
              // The late write, exactly as wagmi makes it.
              store.set('wagmi.store', '{}');
              resolve(true);
            };
          }),
      });
      await vi.advanceTimersByTimeAsync(DISCONNECT_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.connector).toEqual({
        attempted: true,
        disconnected: false,
        reconnectPending: false,
      });
      expect(result.complete).toBe(false);
      // Now the teardown finally lands, after the result was frozen.
      finishTeardown?.();
      await vi.advanceTimersByTimeAsync(1);
      expect(store.has('wagmi.store')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a teardown that finishes in time needs no late sweep — and why that is not pinned', async () => {
    // HONEST NOTE, because the obvious assertion here does not bind and a
    // test that cannot fail is worse than no test. The `settledLate` guard
    // on the late re-sweep is an EFFICIENCY guard, not a correctness one:
    // removing it survives mutation, and it should. The continuation runs
    // when the teardown resolves, which on the in-time path is BEFORE
    // `eraseMyData` — so an unconditional sweep there would be a redundant
    // pass immediately followed by the real one, invisible from outside.
    // What IS worth pinning is the ordinary path's outcome, so that is what
    // this asserts; the claim "no second sweep happened" is deliberately not
    // made, because nothing here could tell.
    const store = new Map<string, string>();
    fakeWindow(store);
    stubIdb(() => ({ stores: ['keyvaluestorage', 'keys'] }));
    const result = await eraseMyDataFully({
      disconnect: async () => {
        store.set('wagmi.store', '{}');
        return true;
      },
    });
    expect(result.connector).toEqual({
      attempted: true,
      disconnected: true,
      reconnectPending: false,
    });
    expect(store.has('wagmi.store')).toBe(false);
    expect(result.complete).toBe(true);
  });

  it('a teardown that found nothing to close is not reported as a sign-out (Codex #2670 r3)', async () => {
    const store = new Map<string, string>([['app.mode', 'lend']]);
    fakeWindow(store);
    stubIdb(() => ({ stores: ['keyvaluestorage', 'keys'] }));
    const result = await eraseMyDataFully({
      disconnect: async () => false,
      disconnectLast: async () => false,
    });
    // Folded out exactly as if no teardown had been supplied.
    expect(result.connector).toEqual({
      attempted: false,
      disconnected: false,
      reconnectPending: false,
    });
    expect(result.complete).toBe(true);
  });
});

describe('round 6 — what a late, partial, or unresponsive teardown leaves behind', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  const realWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => {
    (globalThis as Record<string, unknown>).indexedDB = realIdb;
    (globalThis as Record<string, unknown>).window = realWindow;
  });

  function fakeWindow(store: Map<string, string>) {
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
  }

  function stubIdbOk() {
    (globalThis as Record<string, unknown>).indexedDB = {
      deleteDatabase: () => ({}),
      open() {
        const req: Record<string, unknown> = {};
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            close: () => {},
            transaction: () => {
              const tx: Record<string, unknown> = {
                objectStore: () => ({
                  count: () => ({ result: 1 }),
                  clear: () => {},
                }),
                abort: () => {},
              };
              queueMicrotask(
                () => (tx.oncomplete as (() => void) | undefined)?.(),
              );
              return tx;
            },
          };
          (req.onsuccess as (() => void) | undefined)?.();
        });
        return req;
      },
    };
  }

  it('moves past a connector that never answers, instead of parking on it', async () => {
    // Round 6 P2. Catching a rejection moves past a wallet that REFUSES and
    // does nothing for one that never answers: a permanently pending promise
    // parked the loop forever, and the outer timeout only lets the CALLER
    // stop waiting — it does not advance the loop. So every later wallet
    // stayed connected without even being attempted, which is the exact
    // defect the aggregation fix was for, through the one failure mode it
    // did not cover.
    vi.useFakeTimers();
    try {
      const asked: string[] = [];
      const teardown = disconnectEvery(
        ['wedged', 'metaMask'],
        async ({ connector }) => {
          asked.push(connector);
          if (connector === 'wedged') return new Promise<void>(() => {});
        },
        50,
      );
      const pending = teardown();
      const settled = pending.then(
        () => 'resolved',
        () => 'rejected',
      );
      await vi.advanceTimersByTimeAsync(200);
      expect(await settled).toBe('rejected');
      // The point of the fix: the second connector WAS asked.
      expect(asked).toEqual(['wedged', 'metaMask']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-sweeps after a late teardown that PARTLY succeeded before failing', async () => {
    // Round 6 P2. The rejection handler used to skip the re-sweep, on the
    // reasoning that a failed teardown wrote nothing. True while one refusal
    // ended the whole attempt; false since the aggregation fix — one
    // connector can let go, persisting `wagmi.store`, before a later one
    // refuses and makes the aggregate reject.
    vi.useFakeTimers();
    try {
      const store = new Map<string, string>([['app.mode', 'basic']]);
      fakeWindow(store);
      stubIdbOk();
      let land: (() => void) | undefined;
      const pending = eraseMyDataFully({
        disconnect: () =>
          new Promise<boolean>((_resolve, reject) => {
            land = () => {
              // One connector let go and wrote; a later one refused.
              store.set('wagmi.store', '{}');
              reject(new Error('1 of 2 connectors did not disconnect'));
            };
          }),
      });
      await vi.advanceTimersByTimeAsync(DISCONNECT_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.connector).toEqual({
        attempted: true,
        disconnected: false,
        reconnectPending: false,
      });
      // Written BEFORE the straggler lands, i.e. by a user still using the
      // page while the teardown drags on. Ordering matters: setting it after
      // the cleanup has run asserts nothing, which is how the first version
      // of this assertion passed against a blanket sweep.
      store.set('app.mode', 'lend');
      land?.();
      await vi.advanceTimersByTimeAsync(1);
      expect(store.has('wagmi.store')).toBe(false);
      // Self-review after round 7: the late cleanup is CONNECTOR-ONLY, so
      // records the user created while waiting survive it. A blanket sweep
      // deletes data made after the erasure was already reported.
      expect(store.get('app.mode')).toBe('lend');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a peer undoes only its own language write, in both stores (#2037)', () => {
    // Round 6 P2 found the cookie half of the write; #2037 narrowed the undo
    // from a blanket sweep of every store to the write itself, so a record
    // the user stored after the erasure survives a late broadcast.
    const store = new Map<string, string>([
      ['vaipakam:language', 'en'],
      ['app.mode', 'lend'],
    ]);
    fakeWindow(store);
    const cleared: string[] = [];
    let jar = 'vaipakam_lang=en; vaipakam_theme=dark';
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get cookie() {
          return jar;
        },
        set cookie(v: string) {
          cleared.push(v);
          if (v.startsWith('vaipakam_lang=;')) jar = 'vaipakam_theme=dark';
        },
      },
    });
    try {
      undoLanguageWrite('en');
      expect(store.has('vaipakam:language')).toBe(false);
      expect(cleared.some((c) => c.startsWith('vaipakam_lang=;'))).toBe(true);
      // Nothing else is touched.
      expect(store.get('app.mode')).toBe('lend');
      expect(cleared.some((c) => c.startsWith('vaipakam_theme='))).toBe(false);
    } finally {
      delete (globalThis as Record<string, unknown>).document;
    }
  });

  it('a peer leaves a language the user chose since in place (#2037)', () => {
    const store = new Map<string, string>([['vaipakam:language', 'ta']]);
    fakeWindow(store);
    const cleared: string[] = [];
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        get cookie() {
          return 'vaipakam_lang=ta';
        },
        set cookie(v: string) {
          cleared.push(v);
        },
      },
    });
    try {
      expect(readStoredLanguage()).toBe('ta');
      undoLanguageWrite('en');
      expect(store.get('vaipakam:language')).toBe('ta');
      expect(cleared).toEqual([]);
    } finally {
      delete (globalThis as Record<string, unknown>).document;
    }
  });

  it('ABORTS the upgrade, and reads the abort as ABSENCE not refusal', async () => {
    // Round 6 P2. `open` with no version starts a version-1 creation. Letting
    // it commit and deleting afterwards leaves a window holding an empty
    // database WITHOUT the wallet library's object store — and if that
    // library opens it in the interval, our deletion is blocked and its next
    // transaction fails with NotFoundError. An erasure must not be able to
    // break the store it is erasing from.
    const aborted: string[] = [];
    (globalThis as Record<string, unknown>).indexedDB = {
      deleteDatabase: () => ({}),
      open(name: string) {
        const req: Record<string, unknown> = {
          transaction: { abort: () => aborted.push(name) },
        };
        queueMicrotask(() => {
          (req.onupgradeneeded as (() => void) | undefined)?.();
          // REAL BEHAVIOUR (round 7 P1): an aborted version-change
          // transaction makes the OPEN REQUEST fail with `AbortError`. It
          // does not then deliver success. The round-6 version of this stub
          // called `onsuccess` here — written from the same wrong model as
          // the code, so it confirmed the assumption instead of testing it,
          // and hid a bug that would have made every absent database report
          // as refused.
          (req.onerror as (() => void) | undefined)?.();
        });
        return req;
      },
    };
    const erased = await eraseIndexedDbData();
    expect(aborted).toEqual(['WALLET_CONNECT_V2_INDEXED_DB', 'cbwsdk']);
    // Absent is the state the erasure wanted, so it is a SUCCESS. Reading the
    // abort as an error made every browser that had never held one of these
    // databases — the ordinary case for an unused wallet — report both stores
    // as refused and the whole erasure as incomplete.
    expect(erased.refused).toEqual([]);
    expect(erased.cleared).toBe(2);

    aborted.length = 0;
    const inventory = await inspectIndexedDbData();
    expect(aborted).toEqual(['WALLET_CONNECT_V2_INDEXED_DB', 'cbwsdk']);
    expect(inventory).toEqual({ records: 0, refused: false });
  });
});

describe('round 7 — stragglers, and a cleanup that must not overreach', () => {
  const realWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => {
    (globalThis as Record<string, unknown>).window = realWindow;
  });

  function fakeWindow(store: Map<string, string>) {
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
  }

  it('waits for a straggler the per-connector bound gave up on', async () => {
    // Round 7 P2. The bound advances the LOOP; it does not stop the wagmi
    // action underneath, which on a late completion rewrites `wagmi.store`.
    // The aggregate had already rejected at the bound, so every cleanup hung
    // off it ran too early and nothing ran after the write.
    vi.useFakeTimers();
    try {
      let settled = false;
      let finish: (() => void) | undefined;
      const teardown = disconnectEvery(
        ['slow'],
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
        { perConnectorTimeoutMs: 50, onStragglerSettled: () => (settled = true) },
      );
      const outcome = teardown().catch(() => 'gave up');
      await vi.advanceTimersByTimeAsync(100);
      expect(await outcome).toBe('gave up');
      // Given up on, but not yet finished — so no cleanup has run.
      expect(settled).toBe(false);
      finish?.();
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not schedule straggler cleanup when nothing was given up on', async () => {
    // Otherwise every ordinary teardown pays for a callback with nothing to
    // clean up after.
    let settled = false;
    const teardown = disconnectEvery(['fast'], async () => undefined, {
      perConnectorTimeoutMs: 50,
      onStragglerSettled: () => (settled = true),
    });
    await teardown();
    await Promise.resolve();
    expect(settled).toBe(false);
  });

  it('still reports a refusal — the retained copy must not swallow it', async () => {
    // Caught by an existing case the moment the retention was written wrong:
    // attaching the swallow to the promise being AWAITED turns every refusal
    // into a silent success and undoes the aggregation two rounds built. The
    // swallow belongs on the retained copy only.
    const teardown = disconnectEvery(
      ['a', 'b'],
      async ({ connector }) => {
        if (connector === 'a') throw new Error('user rejected');
      },
      { perConnectorTimeoutMs: 50 },
    );
    await expect(teardown()).rejects.toThrow(/1 of 2/);
  });

  it('the DELAYED cleanup removes connector keys only', async () => {
    // Round 7 P2. It runs seconds after the broadcast on a slow teardown, and
    // the tab stays usable in between — so a blanket sweep would delete
    // preferences, receipts and notification state the user created AFTER
    // asking to be erased. Nobody requested that and nothing reports it.
    const store = new Map<string, string>([
      ['wagmi.store', '{}'],
      ['wc@2:client:0.3//session', '[]'],
      ['cbwsdk.store', '{}'],
      // Created after the erasure, by a user still using the tab.
      ['app.mode', 'lend'],
      ['app.theme', 'dark'],
      // Must survive, as everywhere else.
      ['wagmi.metaMask.disconnected', 'true'],
    ]);
    fakeWindow(store);
    eraseConnectorStorageQuietly();
    expect(store.has('wagmi.store')).toBe(false);
    expect(store.has('wc@2:client:0.3//session')).toBe(false);
    expect(store.has('cbwsdk.store')).toBe(false);
    expect(store.get('app.mode')).toBe('lend');
    expect(store.get('app.theme')).toBe('dark');
    expect(store.get('wagmi.metaMask.disconnected')).toBe('true');
  });
});

describe('round 8 — a wedged wallet must not suppress the others', () => {
  it('cleans up after EACH straggler, even while another never settles', async () => {
    // Round 8 P2. The first version awaited `Promise.all` over every retained
    // promise — a barrier one permanently pending connector holds open
    // forever, so a DIFFERENT connector completing late, and writing, never
    // triggered any cleanup at all. A wedged wallet suppressed the cleanup
    // owed to every other one.
    vi.useFakeTimers();
    try {
      let cleanups = 0;
      let landSlow: (() => void) | undefined;
      const teardown = disconnectEvery(
        ['wedged', 'slow'],
        ({ connector }) =>
          new Promise<void>((resolve) => {
            // 'wedged' never settles at all.
            if (connector === 'slow') landSlow = resolve;
          }),
        {
          perConnectorTimeoutMs: 50,
          onStragglerSettled: () => {
            cleanups += 1;
          },
        },
      );
      const outcome = teardown().catch(() => 'gave up');
      await vi.advanceTimersByTimeAsync(200);
      expect(await outcome).toBe('gave up');
      expect(cleanups).toBe(0);
      // The second connector finally lands. The first is still wedged — and
      // must not prevent this one's cleanup.
      landSlow?.();
      await vi.advanceTimersByTimeAsync(1);
      expect(cleanups).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prefers the connectors live at CALL time over the captured ones', async () => {
    // Round 8 P1. The captured list is a render-time snapshot, and during
    // wagmi's `reconnecting` state it is still filling — so a connection that
    // did not exist when the page rendered, but does by the time the user
    // confirms, would never be torn down and would survive the erasure.
    const asked: string[] = [];
    const teardown = disconnectEvery(
      ['captured'],
      async ({ connector }) => {
        asked.push(connector);
      },
      { connectorsAtRunTime: () => ['restored-a', 'restored-b'] },
    );
    await teardown();
    expect(asked).toEqual(['restored-a', 'restored-b']);
  });

  it('falls back to the captured list when the live one is momentarily empty', async () => {
    // An empty live read must not turn into the empty-list refusal — that
    // would report a wallet holdout over a transient gap.
    const asked: string[] = [];
    const teardown = disconnectEvery(
      ['captured'],
      async ({ connector }) => {
        asked.push(connector);
      },
      { connectorsAtRunTime: () => [] },
    );
    await teardown();
    expect(asked).toEqual(['captured']);
  });
});

describe('round 11 — a refusal is not a timeout, and a guard that throws', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  afterEach(() => {
    // `defineProperty`, not assignment: one of these tests installs a
    // GETTER-ONLY `indexedDB` (which is the whole point of it), and a plain
    // assignment onto that throws in the teardown — failing the test whose
    // assertions had already passed.
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: realIdb,
    });
  });

  it('does NOT schedule straggler cleanup for a connector that simply refused', async () => {
    // Round 11 P2. A refusal has FINISHED — it will write nothing more, so
    // there is nothing to clean up after. Treating it like a timeout attached
    // the callback to an already-rejected promise, firing the cleanup
    // immediately; and since that cleanup now clears IndexedDB, it raced the
    // counted clear and could report zero records over records removed.
    let cleanups = 0;
    const teardown = disconnectEvery(
      ['refuser'],
      async () => {
        throw new Error('user rejected');
      },
      {
        perConnectorTimeoutMs: 50,
        onStragglerSettled: () => {
          cleanups += 1;
        },
      },
    );
    await expect(teardown()).rejects.toThrow(/1 of 1/);
    await Promise.resolve();
    await Promise.resolve();
    expect(cleanups).toBe(0);
  });

  it('DOES schedule it for one that ran out of time', async () => {
    // The other side of the same distinction, so the fix cannot be "never
    // schedule it".
    vi.useFakeTimers();
    try {
      let cleanups = 0;
      let land: (() => void) | undefined;
      const teardown = disconnectEvery(
        ['slow'],
        () =>
          new Promise<boolean>((resolve) => {
            land = () => resolve(true);
          }),
        {
          perConnectorTimeoutMs: 50,
          onStragglerSettled: () => {
            cleanups += 1;
          },
        },
      );
      const outcome = teardown().catch(() => 'gave up');
      await vi.advanceTimersByTimeAsync(100);
      expect(await outcome).toBe('gave up');
      land?.();
      await vi.advanceTimersByTimeAsync(1);
      expect(cleanups).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports peersNotified FALSE when the broadcast cannot go out', () => {
    // Round 11 P2. The success copy tells the user other tabs were asked to
    // clear and sign out. Where BroadcastChannel is missing or blocked,
    // `announceErase` silently returns and none of them was — so a peer stays
    // connected and keeps its data while the page says the opposite. Best
    // effort has to be reported as ATTEMPTED, not as DELIVERED.
    const store = new Map<string, string>([['app.mode', 'basic']]);
    const fake: Storage = {
      get length() {
        return store.size;
      },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
      clear: () => store.clear(),
    };
    const priorWindow = (globalThis as Record<string, unknown>).window;
    const priorBc = (globalThis as Record<string, unknown>).BroadcastChannel;
    (globalThis as Record<string, unknown>).window = {
      localStorage: fake,
      sessionStorage: fake,
      location: { origin: 'https://app.example' },
      navigator: { userAgent: 'test' },
      dispatchEvent: () => true,
    };
    try {
      delete (globalThis as Record<string, unknown>).BroadcastChannel;
      expect(eraseMyData().peersNotified).toBe(false);

      // And TRUE when it does go out, so the fix is not "always false".
      store.set('app.mode', 'basic');
      const posted: unknown[] = [];
      (globalThis as Record<string, unknown>).BroadcastChannel = class {
        postMessage(m: unknown) {
          posted.push(m);
        }
        close() {}
        addEventListener() {}
        removeEventListener() {}
      };
      expect(eraseMyData().peersNotified).toBe(true);
      expect(posted).toEqual([{ type: 'erase' }]);
    } finally {
      (globalThis as Record<string, unknown>).window = priorWindow;
      (globalThis as Record<string, unknown>).BroadcastChannel = priorBc;
    }
  });

  it('survives an indexedDB GETTER that throws, rather than rejecting', async () => {
    // Round 11 P2. `typeof indexedDB` reads a global PROPERTY, and a
    // locked-down browser can expose it through a getter that throws
    // SecurityError — so the guard meant to detect "no IndexedDB" was itself
    // what threw, before any per-store try could run. The erase then rejected
    // with no result at all and the inventory request was left unanswered:
    // the strictest browser got the worst outcome instead of the honest one.
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    await expect(eraseIndexedDbData()).resolves.toEqual({
      cleared: 0,
      records: 0,
      refused: [],
      unavailable: true,
    });
    await expect(inspectIndexedDbData()).resolves.toEqual({
      records: 0,
      refused: true,
    });
  });
});

describe('round 12 — a late cleanup must never outrun the counted clear', () => {
  const realIdb = (globalThis as Record<string, unknown>).indexedDB;
  const realWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => {
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: realIdb,
    });
    (globalThis as Record<string, unknown>).window = realWindow;
  });

  it('a gated straggler cleanup cannot run while the loop is still going', async () => {
    // THE REACHABLE ORDERING, pinned (round 12 P2). Codex's example is a
    // straggler firing from INSIDE the loop: A times out at four seconds and
    // settles at five while B keeps the sequential loop running to seven. At
    // that moment `eraseMyDataFully` is still parked on the teardown and has
    // NOT reached its counted clear, so an ungated cleanup empties the stores
    // first and the counted call reports zero over records it removed.
    //
    // This is the shape the page uses: the callback waits on a gate the page
    // opens once the erasure has finished. Asserting it here rather than
    // through `eraseMyDataFully` is deliberate — see the note on the case
    // below for why the library's own `settledLate` path is NOT the reachable
    // one and could not be made to fail.
    vi.useFakeTimers();
    try {
      const events: string[] = [];
      let openGate: () => void = () => {};
      const gate = new Promise<void>((resolve) => {
        openGate = resolve;
      });
      let landA: (() => void) | undefined;
      const teardown = disconnectEvery(
        // A never answers; the three behind it each resolve WITHIN the bound,
        // so the loop keeps running rather than timing out its way to the end.
        ['A', 'B', 'C', 'D'],
        ({ connector }) =>
          new Promise<void>((resolve) => {
            if (connector === 'A') landA = resolve;
            else setTimeout(resolve, 800);
          }),
        {
          perConnectorTimeoutMs: 1_000,
          onStragglerSettled: () => {
            void gate.then(() => events.push('cleanup'));
          },
        },
      );
      const done = teardown().catch(() => events.push('loop-done'));
      // A's bound expires at 1000 and the loop moves on; A then settles at
      // 1500, while the loop is still working through B.
      await vi.advanceTimersByTimeAsync(1_500);
      landA?.();
      await vi.advanceTimersByTimeAsync(200);
      // Still mid-loop, and the erasure has not finished: no cleanup.
      expect(events).toEqual([]);
      await vi.advanceTimersByTimeAsync(5_000);
      await done;
      expect(events).toEqual(['loop-done']);
      // Only once the erasure opens the gate.
      openGate();
      await vi.advanceTimersByTimeAsync(1);
      expect(events).toEqual(['loop-done', 'cleanup']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the counted records when a straggler lands around the clear', async () => {
    // Round 12 P2 — and an HONEST NOTE about what this does and does not pin.
    //
    // The fix is a gate: a late cleanup waits on the counted clear before
    // emptying the same stores, so it cannot leave that clear looking at an
    // empty store and reporting zero records over records just removed.
    //
    // WHY THIS ONE IS NOT THE ORDERING TEST — corrected after first claiming
    // the ordering could not be pinned at all.
    //
    // The library's own `settledLate` cleanup hangs off `teardown.finally`,
    // so it can only fire once the teardown settles — and the outer timeout
    // means that is already past the point where `eraseIndexedDbData()` has
    // snapshotted its counts. Mutating that gate away leaves every test
    // green because THAT path is not the reachable one; it is defence in
    // depth. A timer-settled fixture was tried and did not change it, which
    // is the evidence rather than the explanation I first gave.
    //
    // The reachable path is the PAGE's callback firing from inside the loop,
    // pinned by the case above. What this one asserts is the ordinary
    // outcome: a straggler around the clear still reports the real count.
    vi.useFakeTimers();
    try {
      const order: string[] = [];
      const store = new Map<string, string>([['app.mode', 'basic']]);
      const fake: Storage = {
        get length() {
          return store.size;
        },
        key: (i: number) => [...store.keys()][i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
        clear: () => store.clear(),
      };
      (globalThis as Record<string, unknown>).window = {
        localStorage: fake,
        sessionStorage: fake,
        location: { origin: 'https://app.example' },
        navigator: { userAgent: 'test' },
        dispatchEvent: () => true,
      };
      (globalThis as Record<string, unknown>).indexedDB = {
        deleteDatabase: () => ({}),
        open() {
          const req: Record<string, unknown> = {};
          queueMicrotask(() => {
            req.result = {
              objectStoreNames: { contains: () => true },
              close: () => {},
              transaction: () => {
                order.push('clear');
                const tx: Record<string, unknown> = {
                  objectStore: () => ({
                    count: () => ({ result: 2 }),
                    clear: () => {},
                  }),
                  abort: () => {},
                };
                queueMicrotask(
                  () => (tx.oncomplete as (() => void) | undefined)?.(),
                );
                return tx;
              },
            };
            (req.onsuccess as (() => void) | undefined)?.();
          });
          return req;
        },
      };
      let land: (() => void) | undefined;
      const pending = eraseMyDataFully({
        disconnect: () =>
          new Promise<boolean>((resolve) => {
            land = () => resolve(true);
          }),
      });
      // The straggler lands around the counted clear.
      await vi.advanceTimersByTimeAsync(DISCONNECT_TIMEOUT_MS + 1);
      land?.();
      const result = await pending;
      // Two stores, two records each, all seen by the counted clear.
      expect(result.indexedDb.records).toBe(4);
      await vi.advanceTimersByTimeAsync(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('round 15 — the fence cannot ask the witness that was tampered with', () => {
  // The finding, restated as the thing that has to hold: a connection the user
  // made AFTER the erase request must keep the late cleanup away from the
  // stores, EVEN WHEN wagmi's own status says nothing is connected. That
  // caveat is the whole finding — `@wagmi/core@2.22.1`'s `disconnect` captures
  // `config.state.connections` before awaiting the connector while `connect`
  // publishes a replacement Map, so a slow teardown settles against an
  // orphaned map, sees it empty, and writes `status: 'disconnected'` over the
  // newer connection. A fence reading status is reading that write.
  //
  // These drive the generation with plain Maps rather than a wagmi config:
  // what is being pinned is that a connection is counted as an EVENT, and an
  // event cannot be revised away by a later snapshot.
  const conn = (...uids: string[]) => new Map(uids.map((u) => [u, {}]));

  it('counts a connection that a later snapshot no longer shows', () => {
    const gen = createConnectionGeneration();
    const atRequest = gen.current();
    // The user connects again while a given-up-on teardown is still pending.
    gen.observe(conn('wallet-b'), conn());
    // ...and that teardown lands, publishing its stale, empty map.
    gen.observe(conn(), conn('wallet-b'));
    // Status now says `disconnected`. The generation still remembers.
    expect(gen.current()).not.toBe(atRequest);
  });

  it('counts a reconnect of the SAME wallet, not just a new one', () => {
    // Connector uids are stable for the life of the config, so the obvious
    // implementation — a set of uids ever seen — treats MetaMask → disconnect
    // → MetaMask as one connection and misses the second entirely. That second
    // one is a live session the request predates, and the cleanup would have
    // deleted it.
    const gen = createConnectionGeneration();
    gen.observe(conn('metamask'), conn());
    const atRequest = gen.current();
    gen.observe(conn(), conn('metamask'));
    gen.observe(conn('metamask'), conn());
    expect(gen.current()).not.toBe(atRequest);
  });

  it('does not move when the same connections are merely re-published', () => {
    // The mirror of the above: a fence that moved on every store notification
    // would decline every late cleanup, which is the defect this whole class
    // of cleanup exists to fix. Only an APPEARANCE counts.
    const gen = createConnectionGeneration();
    gen.observe(conn('wallet-a'), conn());
    const atRequest = gen.current();
    gen.observe(conn('wallet-a'), conn('wallet-a'));
    gen.observe(conn('wallet-a'), conn('wallet-a'));
    expect(gen.current()).toBe(atRequest);
  });

  it('counts each of several connections that appear at once', () => {
    const gen = createConnectionGeneration();
    const atRequest = gen.current();
    gen.observe(conn('wallet-a', 'wallet-b'), conn());
    expect(gen.current()).toBe(atRequest + 2);
  });

  // THE TEARDOWN MUST ACTUALLY SETTLE, and the first version of these two did
  // not — a `new Promise(() => {})` that never resolves. The late cleanup
  // hangs off `teardown.finally`, so nothing ran with the fence or without it,
  // and removing the fence left the suite green. That is round 12's mistake
  // repeated: a fixture shaped like the case without containing it. The pair
  // below is what makes each of them bind — same fixture, opposite answer from
  // the fence, opposite fate for a key written after the request.
  const wedgedStore = () => {
    const store = new Map<string, string>([['wagmi.recentConnectorId', 'x']]);
    (globalThis as Record<string, unknown>).window = {
      localStorage: {
        get length() {
          return store.size;
        },
        key: (i: number) => [...store.keys()][i] ?? null,
        getItem: (k: string) => store.get(k) ?? null,
        removeItem: (k: string) => void store.delete(k),
      },
      sessionStorage: {
        length: 0,
        key: () => null,
        getItem: () => null,
        removeItem: () => {},
      },
      document: { cookie: '' },
    };
    return store;
  };

  async function runLateCleanup(hasLiveSession: () => boolean) {
    const store = wedgedStore();
    let land: (() => void) | undefined;
    const pending = eraseMyDataFully({
      hasLiveSession,
      disconnect: () =>
        new Promise<boolean>((resolve) => {
          land = () => resolve(true);
        }),
    });
    // The aggregate bound expires: the erasure gives up and reports.
    await vi.advanceTimersByTimeAsync(DISCONNECT_TIMEOUT_MS + 1);
    const result = await pending;
    expect(result.connector.disconnected).toBe(false);
    // The user goes back to using the app and connects again.
    store.set('wagmi.store', 'a session created after the request');
    // ...and only THEN does the abandoned teardown finish, which is what
    // triggers the late cleanup.
    land?.();
    await vi.advanceTimersByTimeAsync(1);
    return store;
  }

  it('the generation is owned by the module and subscribed above React', () => {
    // Round 16 P2, and it is a LIFETIME defect rather than a logic one. The
    // first version of this counter was created inside the Data Rights page —
    // and erasing in a non-English locale resets the language first, which
    // makes `LanguageRemount` remount the page tree, which runs React's
    // cleanup and unsubscribes the counter WHILE the erasure it fences is
    // still running. It then froze at the request's value, agreed with
    // wagmi's stale `disconnected`, and cleared a session made in the
    // replacement tree. A fence whose lifetime is shorter than the operation
    // it fences is not a fence.
    //
    // ASSERTED OVER THE SOURCE, deliberately. The behavioural version of this
    // is unreachable: the page has no rendering harness here, so there is no
    // way to unmount it mid-erasure, and every in-process assertion I could
    // write compares the module's own export to itself and passes whatever
    // the page does. What actually has to hold is a placement rule — the
    // counter is created ONCE at module scope and subscribed outside the
    // component tree — and a source check is the honest way to pin a
    // placement rule. The same shape as the storage-writer check above.
    const callers = execFileSync(
      'grep',
      [
        '-rl',
        'createConnectionGeneration(',
        'src',
        '--include=*.ts',
        '--include=*.tsx',
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    )
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((f) => !f.includes('.test.'));
    // Only the module that owns the singleton may build one. A component that
    // constructs its own gets a counter with that component's lifetime, which
    // is the defect.
    expect(callers).toEqual(['src/lib/dataRights.ts']);

    // And the subscription that feeds it lives with the wagmi config, above
    // the router and every remount — not in a component's effect.
    const subscribers = execFileSync(
      'grep',
      [
        '-rl',
        'connectionGeneration.observe(',
        'src',
        '--include=*.ts',
        '--include=*.tsx',
      ],
      { cwd: process.cwd(), encoding: 'utf8' },
    )
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .filter((f) => !f.includes('.test.'));
    expect(subscribers).toEqual(['src/chain/wagmi.ts']);
  });

  it('a live session stops the aggregate-timeout cleanup', async () => {
    // The library half of the same fence, through the renamed option. Round 14
    // gave this path a fence and round 15 changed what it is allowed to ask;
    // the behaviour it must produce is unchanged, so this pins the behaviour
    // rather than the question.
    vi.useFakeTimers();
    try {
      const store = await runLateCleanup(() => true);
      expect(store.get('wagmi.store')).toBe(
        'a session created after the request',
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('and removes the same key when nothing is live', async () => {
    // Without this the case above is unfalsifiable: a cleanup that never runs,
    // or a key it would never have touched, passes it just as well as a fence
    // that works.
    vi.useFakeTimers();
    try {
      const store = await runLateCleanup(() => false);
      expect(store.has('wagmi.store')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

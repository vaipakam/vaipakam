/**
 * What a run of the auto-pause watcher (#4190) stands on in a test: a network
 * that answers from memory, and in-memory marks, signal rows and vaults.
 */
import type { Address, Hex } from 'viem';
import { AUTO_PAUSE_DEFAULTS, type AutoPauseChain, type AutoPauseSettings, type MarkStore, type PauseStatus, type Reading, type SignalRow, type SignalStore } from '../../src/autoPause';
import type { BuyerMovement } from '../../src/autoPauseBuyers';
import type { CodeCheck, OwnershipChange } from '../../src/autoPauseCode';
import type { VaultSource } from '../../src/autoPauseLedger';

export const DIAMOND = '0x2c300b26bc15359e7948da61a1960303772b0335' as Address;
export const ASSET = '0x1111111111111111111111111111111111111111' as Address;
export const VAULT = '0x2222222222222222222222222222222222222222' as Address;
export const settings = (): AutoPauseSettings => ({ ...AUTO_PAUSE_DEFAULTS, alertOnlyAssets: [], ledgerExtraAssets: [] });

export function memMarks(init: Record<string, string> = {}) {
  const m = new Map<string, string>(Object.entries(init).map(([k, v]) => [`1|${k}`, v]));
  const store: MarkStore & { m: Map<string, string> } = {
    m,
    get: async (c, n) => m.get(`${c}|${n}`) ?? null,
    set: async (c, n, v) => void m.set(`${c}|${n}`, v),
    remove: async (c, n) => void m.delete(`${c}|${n}`),
    clearChain: async (c) => {
      for (const k of [...m.keys()]) if (k.startsWith(`${c}|`)) m.delete(k);
    },
  };
  return store;
}

export function vaultSource(over: Partial<VaultSource> & { all?: Address[] } = {}): VaultSource {
  const all = over.all ?? [];
  return {
    movedVaults: async () => [],
    latestActivityBlock: async () => null,
    vaultCount: async () => all.length,
    vaultsPage: async (_c, o, l) => all.slice(o, o + l),
    vaultAssets: async () => [],
    ...over,
  };
}

export const status = (over: Partial<PauseStatus> = {}): PauseStatus => ({ block: 100n, chainTime: 10_000, paused: false, pausedUntil: 0, availableAt: 0, ...over });

export function memStore() {
  const rows = new Map<string, SignalRow>();
  const sends: unknown[] = [];
  const store: SignalStore & { rows: Map<string, SignalRow>; sends: unknown[]; failSends: boolean } = {
    rows,
    sends,
    failSends: false,
    open: async () => new Map(rows),
    upsert: async (_c, s, sub, row) => void rows.set(`${s}|${sub.toLowerCase()}`, row),
    clear: async (_c, s, sub) => void rows.delete(`${s}|${sub.toLowerCase()}`),
    recordSend: async (r) => {
      if (store.failSends) throw new Error('database unreachable');
      sends.push(r);
    },
    clearChain: async () => rows.clear(),
  };
  return store;
}

export const adoptedHere = async () => DIAMOND.toLowerCase();

export function fakeChain(over: { readings?: Reading[]; code?: CodeCheck; roles?: { watcher: boolean; others: string[] }; st?: PauseStatus; owners?: OwnershipChange[]; buyers?: BuyerMovement[] } = {}) {
  const sent: string[] = [];
  let block = 100n;
  const chain: AutoPauseChain & { sent: string[]; next(): void } = {
    chainId: 1,
    name: 'testnet',
    diamond: DIAMOND,
    watcher: VAULT,
    sent,
    next() {
      block += 1n;
    },
    roles: async () => over.roles ?? { watcher: true, others: [] },
    status: async () => ({ ...(over.st ?? status()), block }),
    observeAssets: async () => over.readings ?? [],
    checkCode: async () => over.code ?? { state: 'match', fingerprint: `0x${'ab'.repeat(32)}` as Hex },
    confirmCode: async () => null,
    codeChanges: async () => [],
    explainChange: async () => ({ kind: 'unexplained', why: 'x' }),
    blockHash: async (b) => `0x${b.toString(16)}`,
    ownershipChanges: async (from, to) => (over.owners ?? []).filter((o) => o.block >= from && o.block <= to),
    unitRoomCrossings: async () => [],
    buyerMovements: async (from, to) => (over.buyers ?? []).filter((o) => o.block >= from && o.block <= to),
    hasPriceView: async (assets) => assets.map(() => true),
    treasuryAssets: async () => [],
    everyVaultAssets: [],
    vaultLedgers: async () => [],
    treasuryLedgers: async () => ({ notApplicable: 'not the treasury' }),
    autoPause: async (reason) => {
      sent.push(reason);
      return { kind: 'sent', hash: '0xabc' as Hex, status: 'success' };
    },
  };
  return chain;
}

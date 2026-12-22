/**
 * Chain-only mode (#4850): the machine's local record of its last good tick.
 *
 * The record is what lets the keeper keep sending while a database is down,
 * and it only PERMITS entry (Security condition 4): it never makes a send
 * happen by itself, and a record that is missing, unreadable, malformed, or
 * names another runner, another build or another Diamond permits nothing.
 *
 * It holds no key material and no secret: the runner's name, the build, each
 * network's configured Diamond and the indexer's settled Diamond as last read,
 * when the lease was last renewed, when the schema was last confirmed, and
 * the private sends made within the private nonce window (chain, account,
 * nonce, when), so a case-B run knows which nonces to wait out. The host
 * writes it atomically with mode 0600 (`host/chainOnlyStore.ts`).
 */

/** The record's format version. A record of any other version permits nothing. */
export const RECORD_VERSION = 1;

/** One network as the last good tick saw it. */
export interface RecordChain {
  chainId: number;
  /** The Diamond this build is configured with, lowercase. */
  diamond: string;
  /** The Diamond the indexer had settled on at the last good fence read,
   *  lowercase. Always equal to `diamond` in a record that was written. */
  indexerDiamond: string;
}

/** A private send not yet seen mined when the record was written. */
export interface RecordPrivateSend {
  chainId: number;
  /** The sending account, lowercase. */
  account: string;
  nonce: number;
  /** Wall-clock ms the private send was made. */
  sentAtMs: number;
}

export interface ChainOnlyRecord {
  version: number;
  runnerId: string;
  build: string;
  /** Wall-clock ms of the tick that wrote the record. */
  writtenAt: number;
  /** Wall-clock ms of the last successful lease claim or renewal. */
  leaseRenewedAt: number;
  /** The lease acquisition that renewal was under. */
  leaseAcquiredAt: number;
  /** Wall-clock ms of the last check that every migration this build needs is applied. */
  schemaOkAt: number;
  chains: RecordChain[];
  privateSends: RecordPrivateSend[];
  /** Networks whose lease takeover (#4320) was not done at the last good
   *  tick: the mode sends nothing on them, as the normal tick would not. */
  takeoverPending: number[];
}

/** What a record must match to permit entry. */
export interface RecordExpectation {
  runnerId: string;
  build: string;
  /** chain id → the Diamond this build is configured with (any case). */
  diamonds: ReadonlyMap<number, string>;
}

export type RecordVerdict = { ok: true; record: ChainOnlyRecord } | { ok: false; reason: string };

const ADDRESS = /^0x[0-9a-f]{40}$/;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isTime = (v: unknown): v is number => isInt(v) && v > 0;

/**
 * Parse and check a record read from disk. Pure. Every field is checked for
 * its type, every address for its shape, and the record must name exactly
 * this runner, this build and, for every configured network, the configured
 * Diamond with the indexer settled on the same one; no extra network either.
 */
export function validateRecord(raw: unknown, want: RecordExpectation): RecordVerdict {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, reason: 'the record is not an object' };
  const r = raw as Record<string, unknown>;
  if (r.version !== RECORD_VERSION) return { ok: false, reason: `the record's version is not ${RECORD_VERSION}` };
  if (typeof r.runnerId !== 'string' || r.runnerId.length === 0) return { ok: false, reason: 'the record names no runner' };
  if (typeof r.build !== 'string' || r.build.length === 0) return { ok: false, reason: 'the record names no build' };
  for (const f of ['writtenAt', 'leaseRenewedAt', 'leaseAcquiredAt', 'schemaOkAt'] as const) {
    if (!isTime(r[f])) return { ok: false, reason: `the record's ${f} is not a time` };
  }
  if (!Array.isArray(r.chains)) return { ok: false, reason: 'the record has no network list' };
  if (!Array.isArray(r.privateSends)) return { ok: false, reason: 'the record has no private send list' };
  if (!Array.isArray(r.takeoverPending) || !(r.takeoverPending as unknown[]).every((id) => isInt(id) && id > 0)) {
    return { ok: false, reason: 'the record has no list of networks awaiting the lease takeover' };
  }

  const chains: RecordChain[] = [];
  for (const c of r.chains as unknown[]) {
    const x = c as Partial<RecordChain> | null;
    if (!x || !isInt(x.chainId) || x.chainId <= 0) return { ok: false, reason: 'a network in the record has no chain id' };
    if (typeof x.diamond !== 'string' || !ADDRESS.test(x.diamond)) return { ok: false, reason: `network ${x.chainId}'s Diamond in the record is not a lowercase address` };
    if (typeof x.indexerDiamond !== 'string' || !ADDRESS.test(x.indexerDiamond)) {
      return { ok: false, reason: `network ${x.chainId}'s settled Diamond in the record is not a lowercase address` };
    }
    chains.push({ chainId: x.chainId, diamond: x.diamond, indexerDiamond: x.indexerDiamond });
  }
  const sends: RecordPrivateSend[] = [];
  for (const p of r.privateSends as unknown[]) {
    const x = p as Partial<RecordPrivateSend> | null;
    if (!x || !isInt(x.chainId) || typeof x.account !== 'string' || !ADDRESS.test(x.account) || !isInt(x.nonce) || x.nonce < 0) {
      return { ok: false, reason: 'a private send in the record is malformed' };
    }
    if (!isTime(x.sentAtMs)) return { ok: false, reason: 'a private send in the record has a malformed time' };
    sends.push({ chainId: x.chainId, account: x.account, nonce: x.nonce, sentAtMs: x.sentAtMs });
  }

  if (r.runnerId !== want.runnerId) return { ok: false, reason: `the record is runner "${r.runnerId}"'s, not this runner's` };
  if (r.build !== want.build) return { ok: false, reason: `the record was written by build ${r.build}, not this build` };
  if (chains.length !== want.diamonds.size || new Set(chains.map((c) => c.chainId)).size !== chains.length) {
    return { ok: false, reason: 'the record does not name exactly the configured networks' };
  }
  for (const c of chains) {
    const diamond = want.diamonds.get(c.chainId)?.toLowerCase();
    if (diamond === undefined) return { ok: false, reason: `the record names network ${c.chainId}, which this build does not serve` };
    if (c.diamond !== diamond) return { ok: false, reason: `the record's Diamond for network ${c.chainId} is not the configured one` };
    if (c.indexerDiamond !== diamond) return { ok: false, reason: `the record's settled Diamond for network ${c.chainId} is not the configured one` };
  }
  return {
    ok: true,
    record: {
      version: RECORD_VERSION,
      runnerId: r.runnerId,
      build: r.build,
      writtenAt: r.writtenAt as number,
      leaseRenewedAt: r.leaseRenewedAt as number,
      leaseAcquiredAt: r.leaseAcquiredAt as number,
      schemaOkAt: r.schemaOkAt as number,
      chains,
      privateSends: sends,
      takeoverPending: [...(r.takeoverPending as number[])],
    },
  };
}

/** The record a good tick writes. Pure; the caller supplies what it confirmed. */
export function buildRecord(x: {
  runnerId: string;
  build: string;
  nowMs: number;
  leaseRenewedAt: number;
  leaseAcquiredAt: number;
  schemaOkAt: number;
  diamonds: ReadonlyMap<number, string>;
  privateSends: readonly RecordPrivateSend[];
  takeoverPending: readonly number[];
}): ChainOnlyRecord {
  const chains = [...x.diamonds]
    .sort(([a], [b]) => a - b)
    .map(([chainId, d]) => ({ chainId, diamond: d.toLowerCase(), indexerDiamond: d.toLowerCase() }));
  return {
    version: RECORD_VERSION,
    runnerId: x.runnerId,
    build: x.build,
    writtenAt: x.nowMs,
    leaseRenewedAt: x.leaseRenewedAt,
    leaseAcquiredAt: x.leaseAcquiredAt,
    schemaOkAt: x.schemaOkAt,
    chains,
    privateSends: x.privateSends.map((p) => ({ ...p, account: p.account.toLowerCase() })),
    takeoverPending: [...x.takeoverPending].sort((a, b) => a - b),
  };
}
